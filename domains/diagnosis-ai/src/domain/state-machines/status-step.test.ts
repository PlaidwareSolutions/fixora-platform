import { describe, expect, test } from 'vitest';

import { STATUS_STEPS } from '../value-objects/status-wording.js';
import { CASE_STATUSES, type CaseStatus } from '../value-objects/vocabulary.js';
import { type StatusFacts, isStopRecorded, isStuck, statusStep } from './status-step.js';

/**
 * FIX-HO-006, amendment A-32: the step a household sees. The table is total over the case statuses
 * (AC-01), a stop comes only from stored facts, and a case is "stuck" only in an automatic step and
 * only when the governed age is set.
 */
const facts = (status: CaseStatus, over: Partial<StatusFacts> = {}): StatusFacts => ({
  status,
  hasRecommendation: false,
  returnedForEvidence: false,
  stopRecorded: false,
  ...over,
});

describe('statusStep: one step for every case status (AC-01)', () => {
  const expected: Readonly<Record<CaseStatus, string>> = {
    DRAFT: 'NOT_SENT',
    SUBMITTED: 'RECEIVED',
    MEDIA_PROCESSING: 'PROCESSING',
    ANALYZING: 'ANALYSING',
    REVIEW_REQUIRED: 'WAITING_FOR_PERSON',
    REVIEWING: 'WITH_A_PERSON',
    PRELIMINARY_RESULT_READY: 'PREPARING_RESULT',
    CUSTOMER_DECISION: 'READY',
    CLOSED: 'STOPPED',
    CANCELLED: 'CANCELLED',
  };

  test('the table holds every status and nothing else', () => {
    expect(Object.keys(expected).sort()).toEqual([...CASE_STATUSES].sort());
  });

  test.each(CASE_STATUSES)('%s maps to one known step', (status) => {
    const step = statusStep(facts(status));
    expect(step).toBe(expected[status]);
    expect(STATUS_STEPS).toContain(step);
  });

  test('a closed case with a recommendation is a ready result, never a stop', () => {
    expect(statusStep(facts('CLOSED', { hasRecommendation: true }))).toBe('READY');
  });

  test('a result is ready only when the result read would answer (PRELIMINARY_RESULT_READY is not ready)', () => {
    expect(statusStep(facts('PRELIMINARY_RESULT_READY', { hasRecommendation: true }))).toBe(
      'PREPARING_RESULT',
    );
  });

  test('a close with no recommendation is the safety stop, fail-safe: a later non-safety close needs its own step', () => {
    expect(statusStep(facts('CLOSED'))).toBe('STOPPED');
    // today a close either carries a recommendation (a result) or is the safety close; nothing else
    // closes a case, so no third reading exists to fall into
    expect(CASE_STATUSES.filter((s) => statusStep(facts(s)) === 'STOPPED')).toEqual(['CLOSED']);
  });

  test('a draft is "more evidence" only when it was returned', () => {
    expect(statusStep(facts('DRAFT'))).toBe('NOT_SENT');
    expect(statusStep(facts('DRAFT', { returnedForEvidence: true }))).toBe('MORE_EVIDENCE');
  });

  test('a recorded stop replaces every step except a cancelled case', () => {
    for (const status of CASE_STATUSES) {
      const step = statusStep(facts(status, { stopRecorded: true }));
      expect(step).toBe(status === 'CANCELLED' ? 'CANCELLED' : 'STOPPED');
    }
  });

  test('every step is reachable from some status', () => {
    const seen = new Set<string>();
    for (const status of CASE_STATUSES) {
      for (const hasRecommendation of [false, true]) {
        for (const returnedForEvidence of [false, true]) {
          for (const stopRecorded of [false, true]) {
            seen.add(statusStep({ status, hasRecommendation, returnedForEvidence, stopRecorded }));
          }
        }
      }
    }
    expect([...seen].sort()).toEqual([...STATUS_STEPS].sort());
  });
});

describe('isStuck: a waiting case is stuck only past the governed age', () => {
  const HOUR_MS = 3_600_000;

  test('never, while the age is open (null)', () => {
    expect(isStuck('RECEIVED', 1000 * HOUR_MS, null)).toBe(false);
  });

  test('past the age in an automatic step', () => {
    for (const step of ['RECEIVED', 'PROCESSING', 'ANALYSING', 'PREPARING_RESULT'] as const) {
      expect(isStuck(step, 61_000, 60)).toBe(true);
      expect(isStuck(step, 59_000, 60)).toBe(false);
    }
  });

  test('not while a person has the case, and not in an idle or final step', () => {
    for (const step of [
      'WAITING_FOR_PERSON',
      'WITH_A_PERSON',
      'NOT_SENT',
      'MORE_EVIDENCE',
      'READY',
      'STOPPED',
      'CANCELLED',
    ] as const) {
      expect(isStuck(step, 1000 * HOUR_MS, 60)).toBe(false);
    }
  });
});

describe('isStopRecorded (FIX-HO-007, A-46: the one rule both reads use)', () => {
  test('a stored deny, an escalated analysis and an escalated review are a stop', () => {
    expect(isStopRecorded('deny', [])).toBe(true);
    expect(isStopRecorded('allow', ['SAFETY_ESCALATION'])).toBe(true);
    expect(isStopRecorded(undefined, [null, 'SAFETY_ESCALATION'])).toBe(true);
  });

  test('review, allow, no check and ordinary outcomes are not a stop', () => {
    expect(isStopRecorded('review', ['RESULT_READY', 'UNSUPPORTED', null])).toBe(false);
    expect(isStopRecorded('allow', ['MORE_EVIDENCE_REQUIRED'])).toBe(false);
    expect(isStopRecorded(undefined, [])).toBe(false);
  });
});
