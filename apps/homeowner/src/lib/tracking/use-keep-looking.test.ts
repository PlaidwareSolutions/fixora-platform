import type { ApiFailure } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { answeredAs } from './use-keep-looking';

const api = (code: string, status: number): ApiFailure =>
  ({ kind: 'api', code, status, message: 'm', correlationId: 'c', details: {} }) as ApiFailure;
const intent = { idempotencyKey: 'k', correlationId: 'c' };
const failed = (failure: ApiFailure, state: string, unclear?: true) =>
  answeredAs({
    ok: false,
    state,
    failure,
    intent,
    ...(unclear === undefined ? {} : { unclear }),
  } as never);

describe('what came of "yes, keep looking" (G-ID-009-4)', () => {
  it('an accepted answer is accepted, and says nothing more', () => {
    expect(answeredAs({ ok: true, data: {}, intent } as never)).toBe('accepted');
  });
  it.each([
    ['FULFILLMENT_PRECONDITION_NOT_MET', 409],
    ['FULFILLMENT_INVALID_STATE_TRANSITION', 409],
    ['AUTH_FORBIDDEN', 403],
  ])('%s: nobody needs it any more', (code, status) => {
    expect(failed(api(code, status), 'error')).toBe('not_needed');
  });
  it('without a connection it was not sent, unless an earlier try may have arrived', () => {
    const offline: ApiFailure = { kind: 'aborted', correlationId: 'c', notSent: true };
    expect(failed(offline, 'aborted')).toBe('not_sent');
    expect(failed(offline, 'aborted', true)).toBe('unclear');
    expect(failed({ kind: 'network', correlationId: 'c' }, 'offline')).toBe('unclear');
  });
  it('after a try without an answer only a refusal of Fulfillment itself settles it', () => {
    expect(failed(api('AUTH_FORBIDDEN', 403), 'forbidden', true)).toBe('unclear');
    expect(failed(api('FULFILLMENT_PRECONDITION_NOT_MET', 409), 'error', true)).toBe('not_needed');
  });
  it.each([
    ['DATABASE_UNAVAILABLE', 503],
    ['IDEMPOTENCY_REQUEST_IN_PROGRESS', 409],
    ['RATE_LIMITED', 429],
  ])('%s: it is not known if it arrived', (code, status) => {
    expect(failed(api(code, status), 'error')).toBe('unclear');
  });
});
