import { randomUUID } from 'node:crypto';

import { AppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import type { MediaAsset } from '../aggregates/model.js';
import { CASE_STATUSES, type CaseStatus } from '../value-objects/vocabulary.js';
import { cancelCase } from './case-operations.js';
import {
  REVIEWER,
  SAFETY_GUIDANCE,
  SETTINGS_RETURNS_2,
  SETTINGS_WITH_GUIDANCE,
  T0,
  analysisFor,
  caseAt,
  reviewFor,
} from './fixtures.test-support.js';
import { completeHumanReview } from './review-operations.js';
import {
  closeWithSafetyGuidance,
  mediaFailed,
  routeHeldCaseToReview,
  safetyCheckRefused,
  stickySafety,
} from './safety-operations.js';
import { isApprovedSafetyGuidance, placeholderSafetyGuidance } from './settings.js';

/**
 * FIX-DIAG-005 (amendments A-12 to A-15): the pure safety operations. Each claim of the title is a
 * check that fails if the rule is removed; the PostgreSQL tests in
 * `application/commands/safety-close.integration.test.ts` prove the same rules through the commands.
 */
function refusal(work: () => unknown): AppError {
  try {
    work();
  } catch (error) {
    if (error instanceof AppError) return error;
    throw new Error('expected an AppError', { cause: error });
  }
  throw new Error('expected a refusal');
}

const ALLOW = { allowsResult: true, policyName: 'safety.routing' };
const DENY = { allowsResult: false, policyName: 'safety.routing' };
const NO_POLICY = { allowsResult: false, policyName: null };

function asset(over: Partial<MediaAsset> = {}): MediaAsset {
  return Object.freeze({
    id: randomUUID(),
    ownerDomain: 'diagnosis-ai',
    ownerEntityType: 'DiagnosticCase',
    ownerEntityId: randomUUID(),
    bucket: 'b',
    objectKey: 'k',
    contentType: 'video/mp4',
    sizeBytes: 1,
    checksum: null,
    classification: 'RESTRICTED',
    retentionPolicy: 'DIAGNOSTIC_RAW_MEDIA',
    deletionStatus: 'ACTIVE',
    uploadedBy: randomUUID(),
    uploadedAt: T0,
    verifiedAt: T0,
    processingStatus: 'PROCESSED',
    sourceAssetId: null,
    processingFailureCode: null,
    ...over,
  });
}

describe('safetyCheckRefused (the single definition of a refused case)', () => {
  test('only an explicit allow is not refused; absent, deny and review are', () => {
    expect(safetyCheckRefused(ALLOW)).toBe(false);
    expect(safetyCheckRefused(DENY)).toBe(true);
    expect(safetyCheckRefused(NO_POLICY)).toBe(true);
    expect(safetyCheckRefused(undefined)).toBe(true);
  });
});

describe('mediaFailed', () => {
  test('a FAILED asset and a REJECTED asset with a code are failures; abandoned, processed and derived are not', () => {
    expect(mediaFailed([])).toBe(false);
    expect(mediaFailed([asset({ processingStatus: 'FAILED', processingFailureCode: 'X' })])).toBe(
      true,
    );
    expect(mediaFailed([asset({ processingStatus: 'FAILED' })])).toBe(true);
    expect(
      mediaFailed([
        asset({ processingStatus: 'REJECTED', processingFailureCode: 'MEDIA_CORRUPT' }),
      ]),
    ).toBe(true);
    // an abandoned upload is REJECTED with no code
    expect(mediaFailed([asset({ processingStatus: 'REJECTED' })])).toBe(false);
    expect(mediaFailed([asset({ processingStatus: 'PROCESSED' })])).toBe(false);
    expect(mediaFailed([asset({ processingStatus: 'PROCESSING' })])).toBe(false);
    // a derived frame that failed is not the uploaded evidence
    expect(mediaFailed([asset({ processingStatus: 'FAILED', sourceAssetId: randomUUID() })])).toBe(
      false,
    );
  });
});

describe('routeHeldCaseToReview (A-13)', () => {
  test('moves a refused case from MEDIA_PROCESSING to REVIEW_REQUIRED, asks for a review, changes no check', () => {
    for (const [check, reason] of [
      [DENY, 'SAFETY_POLICY_BLOCKS_RESULT'],
      [NO_POLICY, 'NO_ACTIVE_SAFETY_POLICY'],
      [undefined, 'NO_ACTIVE_SAFETY_POLICY'],
    ] as const) {
      const out = routeHeldCaseToReview(caseAt('MEDIA_PROCESSING'), { check, assets: [] });
      expect(out.transition).toMatchObject({
        operation: 'routeHeldCaseToReview',
        from: 'MEDIA_PROCESSING',
        to: 'REVIEW_REQUIRED',
        reviewRequested: true,
        fallbackReasons: [reason],
        routeBases: ['SAFETY_CHECK_NOT_ALLOWED'],
        analysisId: null,
      });
      expect(out.state.case.status).toBe('REVIEW_REQUIRED');
    }
  });

  test('a media failure alone routes with no fallback reason; both reasons list both bases', () => {
    const failed = [asset({ processingStatus: 'FAILED' })];
    const alone = routeHeldCaseToReview(caseAt('MEDIA_PROCESSING'), {
      check: ALLOW,
      assets: failed,
    });
    expect(alone.transition).toMatchObject({ routeBases: ['MEDIA_FAILED'], fallbackReasons: [] });
    const both = routeHeldCaseToReview(caseAt('MEDIA_PROCESSING'), { check: DENY, assets: failed });
    expect(both.transition.routeBases).toEqual(['SAFETY_CHECK_NOT_ALLOWED', 'MEDIA_FAILED']);
  });

  test('a case that is neither refused nor media-failed is not held', () => {
    expect(
      refusal(() =>
        routeHeldCaseToReview(caseAt('MEDIA_PROCESSING'), { check: ALLOW, assets: [asset()] }),
      ).code,
    ).toBe('DIAGNOSIS_CASE_NOT_HELD');
  });

  test('it is legal only in MEDIA_PROCESSING', () => {
    for (const status of CASE_STATUSES) {
      if (status === 'MEDIA_PROCESSING') continue;
      expect(
        refusal(() => routeHeldCaseToReview(caseAt(status), { check: DENY, assets: [] })).code,
        status,
      ).toBe('DIAGNOSIS_INVALID_STATE_TRANSITION');
    }
  });
});

describe('closeWithSafetyGuidance (A-12)', () => {
  const c = caseAt('REVIEWING');
  const review = reviewFor(c, 'IN_PROGRESS');
  const input = (extra = {}) => ({
    actorUserId: REVIEWER,
    guidance: SAFETY_GUIDANCE,
    completedAt: new Date('2026-11-05T10:00:00Z'),
    analyses: [analysisFor(c, 'SAFETY_ESCALATION')],
    checkRefused: false,
    settings: SETTINGS_WITH_GUIDANCE,
    ...extra,
  });

  test('closes an escalated case: CLOSED, the review COMPLETED with SAFETY_ESCALATION and the reference; never a result', () => {
    const out = closeWithSafetyGuidance(c, review, input());
    expect(out.state.case.status).toBe('CLOSED');
    expect(out.transition).toMatchObject({
      to: 'CLOSED',
      closureBasis: 'SAFETY_ESCALATION_RECORDED',
      guidance: SAFETY_GUIDANCE,
      reviewRequested: false,
    });
    expect(out.review).toMatchObject({
      status: 'COMPLETED',
      outcome: 'SAFETY_ESCALATION',
      reviewerUserId: REVIEWER,
      safetyGuidance: SAFETY_GUIDANCE,
    });
    expect(['PRELIMINARY_RESULT_READY', 'CUSTOMER_DECISION']).not.toContain(out.state.case.status);
  });

  test('closes a refused case, with the refusal as the basis', () => {
    const out = closeWithSafetyGuidance(c, review, input({ analyses: [], checkRefused: true }));
    expect(out.transition.closureBasis).toBe('SAFETY_CHECK_NOT_ALLOWED');
    // both: the escalation is the first basis
    expect(
      closeWithSafetyGuidance(c, review, input({ checkRefused: true })).transition.closureBasis,
    ).toBe('SAFETY_ESCALATION_RECORDED');
  });

  test('the reviewer must be the user the review names: a system id, another user, a malformed id and an unnamed review are refused', () => {
    const impostors = [randomUUID(), 'not-a-uuid', '', 'system', undefined];
    for (const [index, actorUserId] of impostors.entries()) {
      expect(
        refusal(() => closeWithSafetyGuidance(c, review, input({ actorUserId }))).code,
        'impostor ' + index.toString(),
      ).toBe('DIAGNOSIS_ACTOR_NOT_PERMITTED');
    }
    // a review nobody started names no reviewer, so nobody is the named reviewer
    const unstarted = { ...review, reviewerUserId: null };
    expect(refusal(() => closeWithSafetyGuidance(c, unstarted, input())).code).toBe(
      'DIAGNOSIS_ACTOR_NOT_PERMITTED',
    );
    expect(
      refusal(() => closeWithSafetyGuidance(c, unstarted, input({ actorUserId: null as never })))
        .code,
    ).toBe('DIAGNOSIS_ACTOR_NOT_PERMITTED');
  });

  test('a case that is neither escalated nor refused is not a safety case', () => {
    expect(
      refusal(() =>
        closeWithSafetyGuidance(c, review, input({ analyses: [], checkRefused: false })),
      ).code,
    ).toBe('DIAGNOSIS_NOT_SAFETY_CASE');
    // another outcome of an analysis is not an escalation
    expect(
      refusal(() =>
        closeWithSafetyGuidance(
          c,
          review,
          input({ analyses: [analysisFor(c, 'HUMAN_REVIEW_REQUIRED')] }),
        ),
      ).code,
    ).toBe('DIAGNOSIS_NOT_SAFETY_CASE');
  });

  test('the guidance must be approved: absent list, other id, other version, the placeholder where it is not listed', () => {
    for (const settings of [
      SETTINGS_RETURNS_2,
      { ...SETTINGS_WITH_GUIDANCE, approvedSafetyGuidance: [] },
    ]) {
      expect(refusal(() => closeWithSafetyGuidance(c, review, input({ settings }))).code).toBe(
        'DIAGNOSIS_SAFETY_GUIDANCE_NOT_APPROVED',
      );
    }
    for (const guidance of [
      { id: 'OTHER', version: 1 },
      { id: SAFETY_GUIDANCE.id, version: 2 },
      placeholderSafetyGuidance(),
    ]) {
      expect(refusal(() => closeWithSafetyGuidance(c, review, input({ guidance }))).code).toBe(
        'DIAGNOSIS_SAFETY_GUIDANCE_NOT_APPROVED',
      );
    }
    expect(isApprovedSafetyGuidance(SETTINGS_WITH_GUIDANCE, SAFETY_GUIDANCE)).toBe(true);
    expect(isApprovedSafetyGuidance(SETTINGS_WITH_GUIDANCE, { id: 'x', version: 1 })).toBe(false);
  });

  test('it is legal only in REVIEWING, and not for a completed or unstarted review', () => {
    for (const status of CASE_STATUSES) {
      if (status === 'REVIEWING') continue;
      const other = caseAt(status);
      expect(
        refusal(() => closeWithSafetyGuidance(other, reviewFor(other, 'IN_PROGRESS'), input()))
          .code,
        status,
      ).toBe('DIAGNOSIS_INVALID_STATE_TRANSITION');
    }
    expect(refusal(() => closeWithSafetyGuidance(c, reviewFor(c, 'COMPLETED'), input())).code).toBe(
      'DIAGNOSIS_REVIEW_COMPLETED',
    );
    expect(
      refusal(() =>
        closeWithSafetyGuidance(
          c,
          { ...reviewFor(c, 'REQUESTED'), reviewerUserId: REVIEWER },
          input(),
        ),
      ).code,
    ).toBe('DIAGNOSIS_INVALID_STATE_TRANSITION');
    // a review of another case
    expect(
      refusal(() =>
        closeWithSafetyGuidance(c, reviewFor(caseAt('REVIEWING'), 'IN_PROGRESS'), input()),
      ).code,
    ).toBe('DIAGNOSIS_RECORD_MISMATCH');
  });

  test('no status reachable from the close is a result: CLOSED is terminal', () => {
    const out = closeWithSafetyGuidance(c, review, input());
    expect(out.state.case.status).toBe('CLOSED' satisfies CaseStatus);
  });
});

describe('the review of a refused or escalated case cannot clear it (A-13, A-15)', () => {
  const c = caseAt('REVIEWING');
  const review = reviewFor(c, 'IN_PROGRESS');
  const base = {
    notes: null,
    completedAt: new Date('2026-11-05T10:00:00Z'),
    settings: SETTINGS_WITH_GUIDANCE,
  };

  test('a refused case: RESULT_READY and MORE_EVIDENCE_REQUIRED are refused, other outcomes stay unroutable', () => {
    for (const outcome of ['RESULT_READY', 'MORE_EVIDENCE_REQUIRED'] as const) {
      expect(
        refusal(() =>
          completeHumanReview(c, review, {
            ...base,
            outcome,
            history: { analyses: [], reviews: [] },
            checkRefused: true,
          }),
        ).code,
        outcome,
      ).toBe('DIAGNOSIS_CASE_HELD');
    }
    for (const outcome of ['SAFETY_ESCALATION', 'HUMAN_REVIEW_REQUIRED', 'UNSUPPORTED'] as const) {
      expect(
        refusal(() =>
          completeHumanReview(c, review, {
            ...base,
            outcome,
            history: { analyses: [], reviews: [] },
            checkRefused: true,
          }),
        ).code,
        outcome,
      ).toBe('DIAGNOSIS_REVIEW_OUTCOME_UNROUTABLE');
    }
  });

  test('an escalated case: RESULT_READY and MORE_EVIDENCE_REQUIRED are both refused, even when the check allowed', () => {
    for (const outcome of ['RESULT_READY', 'MORE_EVIDENCE_REQUIRED'] as const) {
      expect(
        refusal(() =>
          completeHumanReview(c, review, {
            ...base,
            outcome,
            history: { analyses: [analysisFor(c, 'SAFETY_ESCALATION')], reviews: [] },
            checkRefused: false,
          }),
        ).code,
        outcome,
      ).toBe('DIAGNOSIS_SAFETY_ESCALATION_ACTIVE');
    }
  });

  test('a case that is neither is unchanged: RESULT_READY still gives a preliminary result', () => {
    const out = completeHumanReview(c, review, {
      ...base,
      outcome: 'RESULT_READY',
      history: { analyses: [], reviews: [] },
      checkRefused: false,
    });
    expect(out.state.case.status).toBe('PRELIMINARY_RESULT_READY');
  });
});

describe('cancel does not end a safety-sticky case (A-15)', () => {
  test('stickySafety: an escalation always; a refused check only once the case is submitted', () => {
    const esc = [analysisFor(caseAt('REVIEW_REQUIRED'), 'SAFETY_ESCALATION')];
    expect(stickySafety(caseAt('REVIEW_REQUIRED'), esc, ALLOW)).toBe('ESCALATION');
    expect(stickySafety(caseAt('DRAFT'), esc, ALLOW)).toBe('ESCALATION');
    for (const status of [
      'SUBMITTED',
      'MEDIA_PROCESSING',
      'REVIEW_REQUIRED',
      'REVIEWING',
    ] as const) {
      expect(stickySafety(caseAt(status), [], DENY), status).toBe('REFUSED');
      expect(stickySafety(caseAt(status), [], undefined), status).toBe('REFUSED');
      expect(stickySafety(caseAt(status), [], ALLOW), status).toBeNull();
    }
    // a draft has no submit-time check yet: nothing to be sticky about
    expect(stickySafety(caseAt('DRAFT'), [], undefined)).toBeNull();
  });

  test('cancelCase refuses a sticky case with the matching code and cancels any other', () => {
    const c = caseAt('REVIEW_REQUIRED');
    expect(refusal(() => cancelCase(c, undefined, 'ESCALATION')).code).toBe(
      'DIAGNOSIS_SAFETY_ESCALATION_ACTIVE',
    );
    expect(refusal(() => cancelCase(c, undefined, 'REFUSED')).code).toBe('DIAGNOSIS_CASE_HELD');
    expect(cancelCase(c, undefined, null).state.case.status).toBe('CANCELLED');
    expect(cancelCase(c).state.case.status).toBe('CANCELLED');
  });
});

describe('decision 3: no do-it-yourself outcome exists in Wave 2 (A-14)', () => {
  test('DIY_RESOLVED is no status, no row of any transition table, no outcome and no operation', async () => {
    const { CASE_OPERATIONS, CASE_TRANSITIONS } = await import('./transitions.js');
    const { ANALYSIS_OUTCOMES } = await import('../value-objects/vocabulary.js');
    const diy = /diy|do.?it.?yourself/i;
    expect(CASE_STATUSES.filter((s) => diy.test(s))).toEqual([]);
    expect(ANALYSIS_OUTCOMES.filter((o) => diy.test(o))).toEqual([]);
    expect(CASE_OPERATIONS.filter((o) => diy.test(o))).toEqual([]);
    expect(
      CASE_TRANSITIONS.filter((t) => diy.test(t.from) || diy.test(t.to) || diy.test(t.operation)),
    ).toEqual([]);
    // the close and the route cannot reach it either: their only targets are CLOSED and REVIEW_REQUIRED
    const targets = new Set(
      CASE_TRANSITIONS.filter(
        (t) => t.operation === 'closeWithSafetyGuidance' || t.operation === 'routeHeldCaseToReview',
      ).map((t) => t.to),
    );
    expect([...targets].sort()).toEqual(['CLOSED', 'REVIEW_REQUIRED']);
  });

  test('no table row leaves a safety-sticky path toward a result or analysis', async () => {
    const { CASE_TRANSITIONS } = await import('./transitions.js');
    // from REVIEW_REQUIRED and REVIEWING the only exits are review start, review completion, the
    // close and cancel; none of them is ANALYZING, and the review completion guards (above) refuse a
    // result for a sticky case
    const exits = (from: CaseStatus) =>
      CASE_TRANSITIONS.filter((t) => t.from === from)
        .map((t) => `${t.operation}>${t.to}`)
        .sort();
    expect(exits('REVIEW_REQUIRED')).toEqual([
      'cancelCase>CANCELLED',
      'startHumanReview>REVIEWING',
    ]);
    expect(exits('REVIEWING')).toEqual([
      'cancelCase>CANCELLED',
      'closeWithSafetyGuidance>CLOSED',
      'completeHumanReview>DRAFT',
      'completeHumanReview>PRELIMINARY_RESULT_READY',
    ]);
    expect(exits('MEDIA_PROCESSING')).toEqual([
      'cancelCase>CANCELLED',
      'routeHeldCaseToReview>REVIEW_REQUIRED',
      'startAnalysis>ANALYZING',
    ]);
  });
});
