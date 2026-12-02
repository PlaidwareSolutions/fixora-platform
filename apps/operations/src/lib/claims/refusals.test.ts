import type { ApiFailure } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { claimCopy, claimRefusalOf } from './refusals';

const api = (code: string): ApiFailure =>
  ({
    kind: 'api',
    status: 409,
    code,
    retryable: false,
    details: {},
    correlationId: 'corr-1',
    message: 'SERVER PROSE',
  }) as unknown as ApiFailure;

describe('claim refusals (D-8)', () => {
  it('each claim code has its own id, effect and text; the reference is kept', () => {
    const cases: [string, string, string][] = [
      ['CLAIM_NOT_FOUND', 'claim_not_found', 'refetch'],
      ['CLAIM_TRANSITION_INVALID', 'claim_changed', 'refetch'],
      ['CLAIM_EVIDENCE_ALREADY_RECORDED', 'evidence_already_recorded', 'refetch'],
      ['CLAIM_EVIDENCE_REFERENCE_UNKNOWN', 'evidence_reference_unknown', 'keep'],
      ['CLAIM_INCIDENT_UNKNOWN', 'incident_unknown', 'keep'],
      ['CLAIM_INCIDENT_MISMATCH', 'incident_mismatch', 'keep'],
      ['CLAIM_WORK_ORDER_UNKNOWN', 'work_order_unknown', 'keep'],
      ['CLAIM_OUTCOMES_NOT_APPROVED', 'outcomes_not_approved', 'keep'],
      ['CLAIM_OUTCOME_NOT_LISTED', 'outcome_not_listed', 'keep'],
      ['CLAIM_DECISION_SEPARATION_REQUIRED', 'decision_separation', 'keep'],
      ['CLAIM_WITHDRAWAL_SEPARATION_REQUIRED', 'withdrawal_separation', 'keep'],
      ['AUTH_RECENT_SIGN_IN_REQUIRED', 'recent_sign_in', 'step_up'],
      ['VERSION_CONFLICT', 'conflict', 'refetch'],
    ];
    const titles = new Set<string>();
    for (const [code, id, effect] of cases) {
      const refusal = claimRefusalOf(api(code));
      expect(refusal, code).toEqual({ id, effect, reference: 'corr-1' });
      const copy = claimCopy(refusal.id);
      expect(copy.title).not.toContain('SERVER PROSE');
      titles.add(copy.title);
    }
    expect(titles.size).toBe(cases.length);
  });

  it('an unknown code is refused with the reference (deny by default)', () => {
    expect(claimRefusalOf(api('SOMETHING_NEW'))).toMatchObject({
      id: 'refused',
      reference: 'corr-1',
    });
  });
});
