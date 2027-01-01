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

  it('the shared refusals name no case and no list on a claim, a complaint or an incident', () => {
    for (const id of ['conflict', 'state_changed', 'not_found', 'refused'] as const) {
      const { title, body } = claimCopy(id);
      expect(`${title} ${body}`, id).not.toMatch(/\bcase\b|\blist\b/i);
    }
  });

  it('each complaint and incident code has its own id, effect and text (Part 2 D-17)', () => {
    const cases: [string, string, string][] = [
      ['COMPLAINT_NOT_FOUND', 'complaint_not_found', 'refetch'],
      ['COMPLAINT_TRANSITION_INVALID', 'complaint_changed', 'refetch'],
      ['COMPLAINT_CATEGORIES_NOT_APPROVED', 'categories_not_approved', 'keep'],
      ['COMPLAINT_CATEGORY_NOT_LISTED', 'category_not_listed', 'keep'],
      ['INCIDENT_NOT_FOUND', 'incident_not_found', 'refetch'],
      ['INCIDENT_REASONS_NOT_APPROVED', 'reasons_not_approved', 'keep'],
      ['INCIDENT_REASON_NOT_LISTED', 'reason_not_listed', 'keep'],
      ['INCIDENT_OCCURRED_AT_INVALID', 'occurred_at_invalid', 'keep'],
    ];
    const titles = new Set<string>();
    for (const [code, id, effect] of cases) {
      const refusal = claimRefusalOf(api(code));
      expect(refusal, code).toEqual({ id, effect, reference: 'corr-1' });
      titles.add(claimCopy(refusal.id).title);
    }
    expect(titles.size).toBe(cases.length);
    // the three work order refusals read the same neutral text
    for (const code of [
      'CLAIM_WORK_ORDER_UNKNOWN',
      'COMPLAINT_WORK_ORDER_UNKNOWN',
      'INCIDENT_WORK_ORDER_UNKNOWN',
    ]) {
      expect(claimRefusalOf(api(code)).id, code).toBe('work_order_unknown');
    }
    expect(claimCopy('work_order_unknown').body).not.toContain('claim');
  });

  it('an unknown code is refused with the reference (deny by default)', () => {
    expect(claimRefusalOf(api('SOMETHING_NEW'))).toMatchObject({
      id: 'refused',
      reference: 'corr-1',
    });
  });
});
