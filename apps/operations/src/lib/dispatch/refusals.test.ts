import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { ApiFailure } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { dispatchCopy, dispatchRefusalOf } from './refusals';

const api = (code: string, status = 409, details: Record<string, unknown> = {}): ApiFailure =>
  ({
    kind: 'api',
    status,
    code,
    message: 'SERVER PROSE THAT MUST NOT BE SHOWN',
    retryable: false,
    details,
    correlationId: 'corr-1',
  }) as unknown as ApiFailure;

const CONTRACT = readFileSync(
  join(import.meta.dirname, '..', '..', '..', '..', '..', 'contracts', 'api', 'openapi.yaml'),
  'utf8',
);

/** The `x-fixora-error-codes` the contract lists for one operation. */
function errorCodes(operationId: string): string[] {
  const start = CONTRACT.indexOf(`operationId: ${operationId}\n`);
  expect(start, operationId).toBeGreaterThan(-1);
  const rest = CONTRACT.slice(start);
  const list = rest.slice(rest.indexOf('x-fixora-error-codes:'));
  const end = list.search(/\n {2}\/api\//);
  return [...list.slice(0, end).matchAll(/^\s+- ([A-Z_]+)$/gm)].map((m) => m[1] ?? '');
}

const DISPATCH_OPERATIONS = [
  'listOpenDispatchExceptions',
  'getDispatchRequest',
  'startMatching',
  'generateMatchCandidates',
  'getMatchCandidates',
  'listTechniciansForRequest',
  'offerJob',
  'assignTechnician',
  'escalateManualDispatch',
  'takeOverServiceRequest',
  'listWorkOrdersForServiceRequestAsStaff',
] as const;

describe('the refusals of the dispatch routes (FIX-OPSW-006 D-7)', () => {
  it('every Fulfillment code the ten routes declare has its own id and text (deny-by-default only for the unknown)', () => {
    const codes = new Set(
      DISPATCH_OPERATIONS.flatMap(errorCodes).filter((code) => code.startsWith('FULFILLMENT_')),
    );
    expect(codes.size).toBeGreaterThan(10);
    for (const code of codes) {
      const refusal = dispatchRefusalOf(api(code));
      expect(refusal.id, code).not.toBe('refused');
      expect(dispatchCopy(refusal.id).title, code).not.toBe(dispatchCopy('refused').title);
    }
    expect(dispatchRefusalOf(api('FULFILLMENT_SOMETHING_NEW')).id).toBe('refused');
  });

  it('AC-2: the takeover’s fresh sign-in is a step-up with its own text, not "sign in again" of an expired session', () => {
    expect(dispatchRefusalOf(api('AUTH_RECENT_SIGN_IN_REQUIRED', 401))).toEqual({
      id: 'recent_sign_in',
      effect: 'step_up',
      reference: 'corr-1',
    });
    expect(dispatchCopy('recent_sign_in').body).toContain('15 minutes');
    expect(errorCodes('takeOverServiceRequest')).toContain('AUTH_RECENT_SIGN_IN_REQUIRED');
  });

  it('AC-3: a version conflict and every state change read again and are never resent', () => {
    for (const code of [
      'VERSION_CONFLICT',
      'FULFILLMENT_INVALID_STATE_TRANSITION',
      'FULFILLMENT_OPEN_OFFER_EXISTS',
      'FULFILLMENT_WRITE_CONFLICT',
      'FULFILLMENT_SERVICE_REQUEST_NOT_FOUND',
    ]) {
      expect(dispatchRefusalOf(api(code)).effect, code).toBe('refetch');
    }
    expect(dispatchRefusalOf(api('VERSION_CONFLICT')).id).toBe('conflict');
  });

  it('a visit under way is named and changes nothing; another precondition reads again', () => {
    expect(
      dispatchRefusalOf(
        api('FULFILLMENT_PRECONDITION_NOT_MET', 409, { precondition: 'VISIT_UNDER_WAY' }),
      ),
    ).toEqual({ id: 'visit_under_way', effect: 'keep', reference: 'corr-1' });
    expect(dispatchCopy('visit_under_way').body).toContain('nothing changed');
    // the way out is named (G-FUL-002-1)
    expect(dispatchCopy('visit_under_way').body).toContain('Another staff step ends such a visit');
    expect(
      dispatchRefusalOf(
        api('FULFILLMENT_PRECONDITION_NOT_MET', 409, { precondition: 'REQUEST_NOT_OFFERING' }),
      ),
    ).toEqual({ id: 'precondition_not_met', effect: 'refetch', reference: 'corr-1' });
  });

  it('eligibility is never waived: the refusal names the server’s closed reasons, and drops anything that is not a code', () => {
    expect(
      dispatchRefusalOf(
        api('FULFILLMENT_NOT_ELIGIBLE', 422, { reason_codes: ['CREDENTIAL_EXPIRED', 'free text'] }),
      ),
    ).toEqual({
      id: 'not_eligible',
      effect: 'keep',
      reference: 'corr-1',
      reasonCodes: ['CREDENTIAL_EXPIRED'],
    });
  });

  it('assigning yourself is refused with its own text', () => {
    const refusal = dispatchRefusalOf(api('FULFILLMENT_ACTOR_NOT_PERMITTED', 403));
    expect(refusal.id).toBe('actor_not_permitted');
    expect(dispatchCopy(refusal.id).body).toContain(
      'assign yourself or somebody of your own company',
    );
  });

  it('never shows the server’s prose', () => {
    for (const code of ['FULFILLMENT_NOT_ELIGIBLE', 'NOT_A_KNOWN_CODE', 'VERSION_CONFLICT']) {
      const copy = dispatchCopy(dispatchRefusalOf(api(code)).id);
      expect(`${copy.title} ${copy.body}`).not.toContain('SERVER PROSE');
    }
  });
});
