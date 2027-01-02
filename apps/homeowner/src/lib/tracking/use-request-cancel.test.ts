import type { ApiFailure } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { cancelRefusalAfter, cancelRefusalOf } from './use-request-cancel';

const api = (code: string, status: number, details: Record<string, unknown> = {}): ApiFailure =>
  ({ kind: 'api', code, status, message: 'm', correlationId: 'c', details }) as ApiFailure;

describe('why a whole request was not cancelled (G-FUL-002-1 step 1b)', () => {
  it.each([
    [
      'the technician has set out',
      api('FULFILLMENT_PRECONDITION_NOT_MET', 409, { precondition: 'VISIT_UNDER_WAY' }),
      'under_way',
    ],
    [
      'work was started',
      api('FULFILLMENT_PRECONDITION_NOT_MET', 409, { precondition: 'WORK_STARTED' }),
      'work_started',
    ],
    [
      'work is done',
      api('FULFILLMENT_PRECONDITION_NOT_MET', 409, { precondition: 'WORK_COMPLETED' }),
      'work_started',
    ],
    ['the work cannot be read', api('FULFILLMENT_PORT_UNAVAILABLE', 503), 'unclear'],
    [
      'another precondition',
      api('FULFILLMENT_PRECONDITION_NOT_MET', 409, { precondition: 'X' }),
      'changed',
    ],
    ['closed already', api('FULFILLMENT_INVALID_STATE_TRANSITION', 409), 'changed'],
    ['a server error', api('DATABASE_UNAVAILABLE', 503), 'unclear'],
    ['the same send still runs', api('IDEMPOTENCY_REQUEST_IN_PROGRESS', 409), 'unclear'],
    ['too many calls', api('RATE_LIMITED', 429), 'unclear'],
  ] as const)('%s', (_name, failure, kind) => {
    expect(cancelRefusalOf(failure)).toBe(kind);
  });

  it("no permission after a lost answer proves nothing; Fulfillment's own refusal does", () => {
    const after = (failure: ApiFailure, unclear?: true) =>
      cancelRefusalAfter({
        ok: false,
        state: 'forbidden',
        failure,
        intent: { idempotencyKey: 'k', correlationId: 'c' },
        ...(unclear === undefined ? {} : { unclear }),
      });
    expect(after(api('AUTH_FORBIDDEN', 403))).toBe('changed');
    expect(after(api('AUTH_FORBIDDEN', 403), true)).toBe('unclear');
    expect(after(api('FULFILLMENT_INVALID_STATE_TRANSITION', 409), true)).toBe('changed');
  });
});
