import { AppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import { ANALYSIS_OUTCOMES, CASE_STATUSES, type CaseStatus } from '../value-objects/vocabulary.js';
import {
  type CaseOperationResult,
  applyAnalysisFailure,
  applyAnalysisResult,
  cancelCase,
  closeCase,
  evidenceReturns,
  presentResult,
  startAnalysis,
  startMediaProcessing,
  submitCase,
} from './case-operations.js';
import {
  POLICY,
  REVIEWER,
  SAFETY_GUIDANCE,
  SETTINGS_RETURNS_2,
  SETTINGS_WITH_GUIDANCE,
  analysisFor,
  caseAt,
  reviewFor,
  processedAsset,
} from './fixtures.test-support.js';
import {
  closeWithSafetyGuidance,
  concludeHeldCaseWithResult,
  routeHeldCaseToReview,
} from './safety-operations.js';
import { GOVERNED_SETTINGS_PLACEHOLDER } from './settings.js';
import {
  CASE_OPERATIONS,
  CASE_TRANSITIONS,
  type CaseOperation,
  isLegalCaseTransition,
  legalOperations,
} from './transitions.js';
import { completeHumanReview, startHumanReview, takeOverHumanReview } from './review-operations.js';

function refusal(work: () => unknown): AppError {
  try {
    work();
  } catch (error) {
    if (error instanceof AppError) return error;
    throw new Error('expected an AppError', { cause: error });
  }
  throw new Error('expected a refusal');
}

const HISTORY = { analyses: [], reviews: [] };
const only = (a: ReturnType<typeof analysisFor>) => ({ analyses: [a], reviews: [] });

/** Calls `operation` with inputs that are valid for the state the table allows it in. */
function call(operation: CaseOperation, status: CaseStatus): CaseOperationResult {
  const c = caseAt(status);
  switch (operation) {
    case 'submitCase':
      return submitCase(c);
    case 'startMediaProcessing':
      return startMediaProcessing(c);
    case 'startAnalysis':
      return startAnalysis(c);
    case 'presentResult':
      return presentResult(c);
    case 'closeCase':
      return closeCase(c);
    case 'cancelCase':
      return cancelCase(c);
    case 'applyAnalysisFailure':
      return applyAnalysisFailure(c, 'TIMEOUT');
    case 'applyAnalysisResult': {
      const current = analysisFor(c, 'RESULT_READY');
      return applyAnalysisResult(c, {
        analysis: current,
        history: only(current),
        safetyPolicy: POLICY,
        settings: SETTINGS_RETURNS_2,
      });
    }
    case 'startHumanReview':
      return startHumanReview(c, reviewFor(c, 'REQUESTED'), REVIEWER);
    case 'takeOverHumanReview':
      return takeOverHumanReview(
        c,
        { ...reviewFor(c, 'IN_PROGRESS'), reviewerUserId: c.userId },
        { reviewerUserId: REVIEWER, replacedUserId: c.userId },
      );
    case 'completeHumanReview':
      return completeHumanReview(c, reviewFor(c, 'IN_PROGRESS'), {
        outcome: 'RESULT_READY',
        notes: null,
        completedAt: new Date('2026-11-04T11:00:00Z'),
        history: HISTORY,
        settings: SETTINGS_RETURNS_2,
        hold: 'NONE',
      });
    case 'routeHeldCaseToReview':
      return routeHeldCaseToReview(c, { check: undefined, assets: [] });
    case 'closeWithSafetyGuidance':
      return closeWithSafetyGuidance(
        c,
        { ...reviewFor(c, 'IN_PROGRESS'), reviewerUserId: REVIEWER },
        {
          actorUserId: REVIEWER,
          guidance: SAFETY_GUIDANCE,
          completedAt: new Date('2026-11-04T11:00:00Z'),
          analyses: [],
          checkRefused: true,
          settings: SETTINGS_WITH_GUIDANCE,
        },
      );
    case 'concludeHeldCaseWithResult':
      return concludeHeldCaseWithResult(
        c,
        { ...reviewFor(c, 'IN_PROGRESS'), reviewerUserId: REVIEWER },
        {
          actorUserId: REVIEWER,
          notes: null,
          completedAt: new Date('2026-11-04T11:00:00Z'),
          analyses: [],
          check: { allowsResult: false, policyName: null },
          assets: [processedAsset()],
        },
      );
  }
}

describe('every (state, operation) pair is allowed or refused, never undefined (AC-2, step 5)', () => {
  for (const status of CASE_STATUSES) {
    for (const operation of CASE_OPERATIONS) {
      const legal = legalOperations(status).includes(operation);
      test(`${status} x ${operation}: ${legal ? 'allowed' : 'refused'}`, () => {
        if (legal) {
          const out = call(operation, status);
          expect(out.transition.from).toBe(status);
          expect(isLegalCaseTransition(status, operation, out.transition.to)).toBe(true);
          expect(out.state.case).toEqual({
            id: out.transition.caseId,
            status: out.transition.to,
            version: 3,
          });
        } else {
          const error = refusal(() => call(operation, status));
          expect(error.code).toBe('DIAGNOSIS_INVALID_STATE_TRANSITION');
          expect(error.details).toEqual({ from: status, operation });
        }
      });
    }
  }

  test('the pairs the table allows are exactly the rows of the table', () => {
    let allowed = 0;
    for (const status of CASE_STATUSES) allowed += legalOperations(status).length;
    expect(allowed).toBe(new Set(CASE_TRANSITIONS.map((t) => `${t.from}|${t.operation}`)).size);
  });
});

describe('the simple operations walk the happy path', () => {
  test('DRAFT to CLOSED through the states of specification section 5', () => {
    const steps: [CaseOperation, CaseStatus][] = [
      ['submitCase', 'SUBMITTED'],
      ['startMediaProcessing', 'MEDIA_PROCESSING'],
      ['startAnalysis', 'ANALYZING'],
    ];
    let status: CaseStatus = 'DRAFT';
    for (const [operation, to] of steps) {
      const out = call(operation, status);
      expect(out.transition.to).toBe(to);
      status = out.transition.to;
    }
    expect(presentResult(caseAt('PRELIMINARY_RESULT_READY')).transition.to).toBe(
      'CUSTOMER_DECISION',
    );
    expect(closeCase(caseAt('CUSTOMER_DECISION')).transition.to).toBe('CLOSED');
  });
});

describe('applyAnalysisResult: each outcome leads to one next state (step 2)', () => {
  const c = caseAt('ANALYZING');
  const run = (
    analysis = analysisFor(c, 'RESULT_READY'),
    options: Partial<Parameters<typeof applyAnalysisResult>[1]> = {},
  ): CaseOperationResult =>
    applyAnalysisResult(c, {
      analysis,
      history: only(analysis),
      safetyPolicy: POLICY,
      settings: SETTINGS_RETURNS_2,
      ...options,
    });

  test('RESULT_READY with a policy and no finding is a preliminary result', () => {
    const out = run();
    expect(out.transition.to).toBe('PRELIMINARY_RESULT_READY');
    expect(out.transition.fallbackReasons).toEqual([]);
    expect(out.transition.reviewRequested).toBe(false);
    expect(out.transition.safetyPolicy).toEqual(POLICY);
  });

  test.each(['HUMAN_REVIEW_REQUIRED', 'SAFETY_ESCALATION', 'UNSUPPORTED'] as const)(
    '%s goes to REVIEW_REQUIRED and asks for a review (D-6)',
    (outcome) => {
      const out = run(analysisFor(c, outcome));
      expect(out.transition.to).toBe('REVIEW_REQUIRED');
      expect(out.transition.reviewRequested).toBe(true);
    },
  );

  test('SAFETY_ESCALATION never reaches ESCALATED: that status is not in the set (D-6, D-7)', () => {
    expect(run(analysisFor(c, 'SAFETY_ESCALATION')).transition.to).not.toBe('ESCALATED');
  });

  test('no active safety policy fails closed to review (G-4)', () => {
    const out = run(analysisFor(c, 'RESULT_READY'), { safetyPolicy: null });
    expect(out.transition.to).toBe('REVIEW_REQUIRED');
    expect(out.transition.fallbackReasons).toEqual(['NO_ACTIVE_SAFETY_POLICY']);
  });

  test('a safety finding on a result sends it to review (G-2)', () => {
    const out = run(analysisFor(c, 'RESULT_READY', { findings: 1 }));
    expect(out.transition.to).toBe('REVIEW_REQUIRED');
    expect(out.transition.fallbackReasons).toEqual(['SAFETY_FINDING_PRESENT']);
  });

  test('a safety escalation cannot be reversed by a model result (invariant 3, G-3)', () => {
    const earlier = analysisFor(c, 'SAFETY_ESCALATION');
    const later = analysisFor(c, 'RESULT_READY');
    const out = run(later, { history: { analyses: [earlier, later], reviews: [] } });
    expect(out.transition.to).toBe('REVIEW_REQUIRED');
    expect(out.transition.fallbackReasons).toEqual(['SAFETY_ESCALATION_RECORDED']);
    // whatever the model's confidence, policy or findings
    for (const safetyPolicy of [POLICY, null, { ...POLICY, allowsResult: false }]) {
      const again = run(later, {
        safetyPolicy,
        history: { analyses: [earlier, later], reviews: [] },
      });
      expect(again.transition.to).not.toBe('PRELIMINARY_RESULT_READY');
    }
  });

  test('MORE_EVIDENCE_REQUIRED returns to capture (DRAFT) while a configured limit allows (G-5)', () => {
    const out = run(analysisFor(c, 'MORE_EVIDENCE_REQUIRED'));
    expect(out.transition.to).toBe('DRAFT');
  });

  test('the placeholder setting allows no return, so review (OD-DIAG-003-01)', () => {
    const out = run(analysisFor(c, 'MORE_EVIDENCE_REQUIRED'), {
      settings: GOVERNED_SETTINGS_PLACEHOLDER,
    });
    expect(out.transition.to).toBe('REVIEW_REQUIRED');
    expect(out.transition.fallbackReasons).toEqual(['EVIDENCE_RETURN_NOT_ALLOWED']);
  });

  test('returns are counted from earlier analyses and completed reviews, not the current one', () => {
    const current = analysisFor(c, 'MORE_EVIDENCE_REQUIRED');
    const earlier = analysisFor(c, 'MORE_EVIDENCE_REQUIRED');
    const review = reviewFor(c, 'COMPLETED', { outcome: 'MORE_EVIDENCE_REQUIRED' });
    expect(evidenceReturns([earlier], [review])).toBe(2);
    const one = run(current, { history: { analyses: [earlier, current], reviews: [] } });
    expect(one.transition.to).toBe('DRAFT');
    const two = run(current, { history: { analyses: [earlier, current], reviews: [review] } });
    expect(two.transition.to).toBe('REVIEW_REQUIRED');
  });

  test('a policy that does not allow a result sends RESULT_READY to review (invariant 3)', () => {
    const out = run(analysisFor(c, 'RESULT_READY'), {
      safetyPolicy: { ...POLICY, allowsResult: false },
    });
    expect(out.transition.to).toBe('REVIEW_REQUIRED');
    expect(out.transition.fallbackReasons).toEqual(['SAFETY_POLICY_BLOCKS_RESULT']);
  });

  test('a policy that does not allow a result keeps MORE_EVIDENCE with a person too (G-HO-004-1)', () => {
    const out = run(analysisFor(c, 'MORE_EVIDENCE_REQUIRED'), {
      safetyPolicy: { ...POLICY, allowsResult: false },
    });
    expect(out.transition.to).toBe('REVIEW_REQUIRED');
    expect(out.transition.fallbackReasons).toEqual(['SAFETY_POLICY_BLOCKS_RESULT']);
  });

  test('an escalated case does not return to capture on a stale MORE_EVIDENCE analysis', () => {
    const escalated = analysisFor(c, 'SAFETY_ESCALATION');
    const more = analysisFor(c, 'MORE_EVIDENCE_REQUIRED');
    const out = run(more, { history: { analyses: [escalated, more], reviews: [] } });
    expect(out.transition.to).toBe('REVIEW_REQUIRED');
    expect(out.transition.fallbackReasons).toEqual(['SAFETY_ESCALATION_RECORDED']);
  });

  test('only the newest analysis of the case can be applied (stale evidence is refused)', () => {
    const older = analysisFor(c, 'RESULT_READY');
    const newer = analysisFor(c, 'HUMAN_REVIEW_REQUIRED');
    const history = { analyses: [older, newer], reviews: [] };
    expect(refusal(() => run(older, { history })).code).toBe('DIAGNOSIS_ANALYSIS_STALE');
    expect(run(newer, { history }).transition.to).toBe('REVIEW_REQUIRED');
    // an analysis missing from the history is not the current run either
    expect(refusal(() => run(older, { history: HISTORY })).code).toBe('DIAGNOSIS_ANALYSIS_STALE');
  });

  test('an analysis recorded before the case entered ANALYZING is stale (an earlier run)', () => {
    const entered = { ...caseAt('ANALYZING'), statusChangedAt: new Date('2026-11-04T10:30:00Z') };
    const old = analysisFor(entered, 'RESULT_READY');
    expect(
      refusal(() =>
        applyAnalysisResult(entered, {
          analysis: old,
          history: only(old),
          safetyPolicy: POLICY,
          settings: SETTINGS_RETURNS_2,
        }),
      ).code,
    ).toBe('DIAGNOSIS_ANALYSIS_STALE');
  });

  test('an analysis of another case, or a malformed setting, is refused', () => {
    const other = analysisFor(caseAt('ANALYZING'), 'RESULT_READY');
    expect(refusal(() => run(other)).code).toBe('DIAGNOSIS_RECORD_MISMATCH');
    expect(() =>
      run(undefined, { settings: { maxEvidenceReturns: -1, maxWaitSeconds: null } }),
    ).toThrow(TypeError);
  });

  test('from any other state the operation is refused (no analysis changes a settled case)', () => {
    for (const status of CASE_STATUSES.filter((s) => s !== 'ANALYZING')) {
      const settled = caseAt(status);
      const settledAnalysis = analysisFor(settled, 'RESULT_READY');
      const error = refusal(() =>
        applyAnalysisResult(settled, {
          analysis: settledAnalysis,
          history: only(settledAnalysis),
          safetyPolicy: POLICY,
          settings: SETTINGS_RETURNS_2,
        }),
      );
      expect(error.code, status).toBe('DIAGNOSIS_INVALID_STATE_TRANSITION');
    }
  });
});

describe('the default fails closed to human review', () => {
  test('with the placeholder setting and no safety policy no outcome yields a result', () => {
    const c = caseAt('ANALYZING');
    for (const outcome of ANALYSIS_OUTCOMES) {
      const analysis = analysisFor(c, outcome);
      const out = applyAnalysisResult(c, {
        analysis,
        history: only(analysis),
        safetyPolicy: null,
        settings: GOVERNED_SETTINGS_PLACEHOLDER,
      });
      expect(out.transition.to, outcome).toBe('REVIEW_REQUIRED');
    }
  });
});

describe('applyAnalysisFailure: a provider failure is never a diagnosis (AC-3, D-2)', () => {
  test.each(['TIMEOUT', 'PROVIDER_ERROR', 'MALFORMED_OUTPUT'] as const)(
    '%s routes to review',
    (reason) => {
      const out = applyAnalysisFailure(caseAt('ANALYZING'), reason);
      expect(out.transition.to).toBe('REVIEW_REQUIRED');
      expect(out.transition.reviewRequested).toBe(true);
      expect(out.transition.analysisId).toBeNull();
      expect(out.transition.failureReason).toBe(reason);
    },
  );

  test('an unknown reason is a TypeError', () => {
    expect(() => applyAnalysisFailure(caseAt('ANALYZING'), 'SLOW' as never)).toThrow(TypeError);
  });
});

describe('cancelCase', () => {
  test('names an open review and ignores a completed one (D-8)', () => {
    const c = caseAt('REVIEWING');
    const open = reviewFor(c, 'IN_PROGRESS');
    expect(cancelCase(c, open).transition.openReviewId).toBe(open.id);
    expect(cancelCase(c, reviewFor(c, 'COMPLETED')).transition.openReviewId).toBeNull();
    expect(cancelCase(c).transition.openReviewId).toBeNull();
  });

  test('a terminal case cannot be cancelled again', () => {
    expect(refusal(() => cancelCase(caseAt('CANCELLED'))).code).toBe(
      'DIAGNOSIS_INVALID_STATE_TRANSITION',
    );
    expect(refusal(() => cancelCase(caseAt('CLOSED'))).code).toBe(
      'DIAGNOSIS_INVALID_STATE_TRANSITION',
    );
  });
});

describe('operations are pure', () => {
  test('the same input gives an equal result and the input case is not changed', () => {
    const c = caseAt('MEDIA_PROCESSING');
    const before = JSON.stringify(c);
    expect(startAnalysis(c)).toEqual(startAnalysis(c));
    expect(JSON.stringify(c)).toBe(before);
  });
});
