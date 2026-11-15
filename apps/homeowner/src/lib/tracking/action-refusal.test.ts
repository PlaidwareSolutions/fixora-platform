import type { ApiFailure } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { actionRefusalOf } from './action-refusal';

const api = (code: string, status = 422): ApiFailure =>
  ({ kind: 'api', code, status, message: 'MESSAGE SAYS limit', correlationId: 'c' }) as ApiFailure;

describe('action refusals by stable code (FIX-HO-009 D6)', () => {
  it.each([
    ['FULFILLMENT_RESCHEDULE_LIMIT', 'limit'],
    ['FULFILLMENT_APPOINTMENT_OVERLAP', 'time'],
    ['FULFILLMENT_APPOINTMENT_WINDOW_INVALID', 'time'],
    ['FULFILLMENT_INVALID_STATE_TRANSITION', 'state'],
    ['FULFILLMENT_PRECONDITION_NOT_MET', 'state'],
    ['FULFILLMENT_BOOKING_POLICY_UNAVAILABLE', 'unavailable'],
    ['FULFILLMENT_POLICY_UNAVAILABLE', 'unavailable'],
  ])('%s is %s', (code, kind) => {
    expect(actionRefusalOf(api(code))).toBe(kind);
  });
  it('reads the code, never the message, and never an inherited name', () => {
    expect(actionRefusalOf(api('SOMETHING_ELSE'))).toBeUndefined();
    for (const code of ['toString', '__proto__', 'constructor', ''])
      expect(actionRefusalOf(api(code))).toBeUndefined();
  });
  it('a non-API failure has none', () => {
    expect(actionRefusalOf({ kind: 'network' } as unknown as ApiFailure)).toBeUndefined();
  });
});
