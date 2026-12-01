import type { ApiFailure } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { credentialCopy, credentialRefusalOf } from './refusals';

const api = (code: string, status = 422, details: Record<string, unknown> = {}): ApiFailure =>
  ({
    kind: 'api',
    status,
    code,
    message: 'SERVER PROSE THAT MUST NOT BE SHOWN',
    retryable: false,
    details,
    correlationId: 'corr-1',
  }) as unknown as ApiFailure;

describe('the refusals of the credential review routes (FIX-OPSW-007 D-8)', () => {
  it('AC-2: each independence refusal has its own id and text, and is kept on screen', () => {
    for (const [code, id] of [
      ['SUPPLY_SELF_APPROVAL_REFUSED', 'self_approval'],
      ['SUPPLY_DECIDER_SCOPE_UNKNOWN', 'decider_unknown'],
      ['OVERRIDE_CONTRACTOR_PERSON_REFUSED', 'override_company_person'],
      ['OVERRIDE_SCOPE_UNKNOWN', 'override_scope_unknown'],
    ] as const) {
      const refusal = credentialRefusalOf(api(code, 403));
      expect(refusal, code).toEqual({ id, effect: 'keep', reference: 'corr-1' });
      expect(credentialCopy(id).title).not.toBe(credentialCopy('refused').title);
    }
    expect(credentialCopy('self_approval').body).toContain('independent of the company');
  });

  it('the power action asks for a fresh sign-in (D-10), not "sign in again" of an expired session', () => {
    expect(credentialRefusalOf(api('AUTH_RECENT_SIGN_IN_REQUIRED', 401))).toEqual({
      id: 'recent_sign_in',
      effect: 'step_up',
      reference: 'corr-1',
    });
  });

  it('a state or version change reads again', () => {
    for (const code of [
      'SUPPLY_INVALID_STATE_TRANSITION',
      'SUPPLY_CREDENTIAL_NOT_UNDER_REVIEW',
      'ELIGIBILITY_BLOCK_TRANSITION_INVALID',
      'SUPPLY_NOT_ELIGIBLE',
      'VERSION_CONFLICT',
    ]) {
      expect(credentialRefusalOf(api(code, 409)).effect, code).toBe('refetch');
    }
  });

  it('the policy refusals carry the closed reason codes the server named, and nothing else', () => {
    const refusal = credentialRefusalOf(
      api('SUPPLY_STEP_GATE_NOT_SATISFIED', 422, {
        reason_codes: ['FIXTURE_CODE', 'not a code', 7],
      }),
    );
    expect(refusal).toEqual({
      id: 'step_gate_not_met',
      effect: 'keep',
      reference: 'corr-1',
      reasonCodes: ['FIXTURE_CODE'],
    });
    expect(
      credentialRefusalOf(api('SUPPLY_SELF_APPROVAL_REFUSED', 403, { reason_codes: ['X'] })),
    ).not.toHaveProperty('reasonCodes');
  });

  it('the generic codes keep the review screens’ mapping; an unknown code is refused (deny by default)', () => {
    expect(credentialRefusalOf(api('AUTH_MULTI_FACTOR_REQUIRED', 401)).effect).toBe(
      'second_factor',
    );
    expect(credentialRefusalOf(api('IDEMPOTENCY_KEY_REUSED', 409)).id).toBe('key_reused');
    expect(credentialRefusalOf(api('SOMETHING_NEW', 451))).toEqual({
      id: 'refused',
      effect: 'keep',
      reference: 'corr-1',
    });
  });

  it('never shows the server message', () => {
    for (const code of ['SUPPLY_SELF_APPROVAL_REFUSED', 'SOMETHING_NEW']) {
      const copy = credentialCopy(credentialRefusalOf(api(code)).id);
      expect(`${copy.title} ${copy.body}`).not.toContain('SERVER PROSE');
    }
  });
});
