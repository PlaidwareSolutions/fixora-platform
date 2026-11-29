import { describe, expect, test } from 'vitest';

import {
  CLAIM_STATUSES,
  acceptsEvidence,
  claimAdvance,
  claimWithdrawal,
  isWithdrawable,
  isClaimOutcomeCode,
  newClaim,
  newClaimEvidence,
  nextClaimStatus,
} from './claim.js';

/*
 * FIX-RISK-009 decisions D-1, D-2 and D-5: the pure rules of the Claim aggregate. One chain of
 * section 5 and no other arrow; evidence only before review; the outcome from the decision on; a
 * person only; the outcome code is a token, never text.
 */

const ID = '8A1B2C3D-4E5F-4A6B-8C9D-000000090201';
const USER = { type: 'user', id: '3f2a1b0c-9d8e-4f7a-8b6c-000000090301' };

describe('FIX-RISK-009 the claim state machine', () => {
  test('is the one chain of section 5, CLOSED last with no successor', () => {
    expect(CLAIM_STATUSES).toEqual([
      'OPEN',
      'EVIDENCE_GATHERING',
      'REVIEW',
      'DECISION',
      'REMEDIATION',
      'CLOSED',
    ]);
    expect(CLAIM_STATUSES.map(nextClaimStatus)).toEqual([
      'EVIDENCE_GATHERING',
      'REVIEW',
      'DECISION',
      'REMEDIATION',
      'CLOSED',
      undefined,
    ]);
  });

  // review B-m5: `hasOutcome` (used by tests only) is removed; which statuses carry an outcome is the
  // claims_outcome_check of migrations 0078 and 0099 and its repository tests
  test('evidence only in OPEN and EVIDENCE_GATHERING', () => {
    expect(CLAIM_STATUSES.filter(acceptsEvidence)).toEqual(['OPEN', 'EVIDENCE_GATHERING']);
  });

  test('claimAdvance accepts one step only, and an outcome on the decision only', () => {
    const base = { claimId: ID, expectedVersion: 2, actor: USER, operationId: ID };
    expect(
      claimAdvance({ ...base, from: 'EVIDENCE_GATHERING', to: 'REVIEW', outcome: null }),
    ).toMatchObject({
      claimId: ID.toLowerCase(),
      outcome: null,
    });
    for (const [from, to] of [
      ['OPEN', 'REVIEW'],
      ['REVIEW', 'CLOSED'],
      ['DECISION', 'CLOSED'],
      ['REVIEW', 'EVIDENCE_GATHERING'],
      ['CLOSED', 'OPEN'],
    ] as const) {
      expect(() => claimAdvance({ ...base, from, to, outcome: null }), `${from}->${to}`).toThrow(
        TypeError,
      );
    }
    expect(() => claimAdvance({ ...base, from: 'REVIEW', to: 'DECISION', outcome: null })).toThrow(
      TypeError,
    );
    expect(() =>
      claimAdvance({
        ...base,
        from: 'REVIEW',
        to: 'DECISION',
        outcome: { code: 'repaired for free', policyVersionId: ID },
      }),
    ).toThrow(TypeError);
    expect(() =>
      claimAdvance({
        ...base,
        from: 'DECISION',
        to: 'REMEDIATION',
        outcome: { code: 'TEST_OUTCOME_A', policyVersionId: ID },
      }),
    ).toThrow(TypeError);
    expect(() =>
      claimAdvance({
        ...base,
        from: 'REVIEW',
        to: 'DECISION',
        actor: { type: 'system', id: ID },
        outcome: { code: 'A', policyVersionId: ID },
      }),
    ).toThrow(TypeError);
    expect(() =>
      claimAdvance({
        ...base,
        expectedVersion: 0,
        from: 'OPEN',
        to: 'EVIDENCE_GATHERING',
        outcome: null,
      }),
    ).toThrow(TypeError);
  });
});

describe('FIX-RISK-009 the claim factories', () => {
  test('newClaim lower-cases ids, keeps an optional incident and refuses a system opener', () => {
    expect(
      newClaim({ workOrderId: ID, serviceRequestId: ID, openedBy: USER, operationId: ID }),
    ).toMatchObject({ workOrderId: ID.toLowerCase(), incidentId: null });
    expect(
      newClaim({
        workOrderId: ID,
        serviceRequestId: ID,
        incidentId: ID,
        openedBy: USER,
        operationId: ID,
      }).incidentId,
    ).toBe(ID.toLowerCase());
    expect(() =>
      newClaim({
        workOrderId: ID,
        serviceRequestId: ID,
        openedBy: { type: 'system', id: ID },
        operationId: ID,
      }),
    ).toThrow(TypeError);
    expect(() =>
      newClaim({ workOrderId: 'wo', serviceRequestId: ID, openedBy: USER, operationId: ID }),
    ).toThrow(TypeError);
  });

  test('newClaimEvidence accepts a work order or an incident only (no media until G-RISK-009-1)', () => {
    const base = { claimId: ID, referenceId: ID, recordedBy: USER, operationId: ID };
    expect(newClaimEvidence({ ...base, kind: 'WORK_ORDER' }).kind).toBe('WORK_ORDER');
    expect(newClaimEvidence({ ...base, kind: 'INCIDENT' }).kind).toBe('INCIDENT');
    for (const kind of ['MEDIA', 'PHOTO', 'work_order', undefined]) {
      expect(() => newClaimEvidence({ ...base, kind }), String(kind)).toThrow(TypeError);
    }
  });

  test('an outcome code is an upper-case token, never text', () => {
    expect(isClaimOutcomeCode('TEST_OUTCOME_A')).toBe(true);
    for (const value of ['repaired', 'A B', '1A', 'A'.repeat(65), '', 7]) {
      expect(isClaimOutcomeCode(value), String(value)).toBe(false);
    }
  });
});

describe('FIX-RISK-009 withdrawal: the opened-in-error arrows (founder round 25, OD-RISK-009-04)', () => {
  test('only OPEN and EVIDENCE_GATHERING are withdrawable; the chain is unchanged', () => {
    expect(CLAIM_STATUSES.filter(isWithdrawable)).toEqual(['OPEN', 'EVIDENCE_GATHERING']);
    expect(isWithdrawable('open')).toBe(false);
    expect(isWithdrawable(undefined)).toBe(false);
    expect(nextClaimStatus('OPEN')).toBe('EVIDENCE_GATHERING');
  });

  test('claimWithdrawal takes a withdrawable state, a version and a person only', () => {
    const base = { claimId: ID, expectedVersion: 1, actor: USER, operationId: ID };
    expect(claimWithdrawal({ ...base, from: 'OPEN' })).toEqual({
      claimId: ID.toLowerCase(),
      from: 'OPEN',
      expectedVersion: 1,
      actor: USER,
      operationId: ID.toLowerCase(),
    });
    expect(claimWithdrawal({ ...base, from: 'EVIDENCE_GATHERING' }).from).toBe(
      'EVIDENCE_GATHERING',
    );
    for (const from of ['REVIEW', 'DECISION', 'REMEDIATION', 'CLOSED', 'open']) {
      expect(() => claimWithdrawal({ ...base, from }), from).toThrow(TypeError);
    }
    expect(() => claimWithdrawal({ ...base, from: 'OPEN', expectedVersion: 0 })).toThrow(TypeError);
    expect(() =>
      claimWithdrawal({ ...base, from: 'OPEN', actor: { type: 'system', id: USER.id } }),
    ).toThrow(TypeError);
  });
});
