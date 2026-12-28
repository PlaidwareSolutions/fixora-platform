import { classifyFailure } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { isReadRefusal } from './refusal';

const refusal = (status: number, code: string) =>
  isReadRefusal(
    classifyFailure({
      kind: 'api',
      status,
      code,
      message: '',
      retryable: false,
      details: {},
      correlationId: 'c',
    }),
  );

describe('isReadRefusal', () => {
  it.each([
    [403, 'FULFILLMENT_ACTOR_NOT_PERMITTED'],
    [403, 'API_ACTOR_NOT_REGISTERED'],
    [403, 'IDENTITY_ACCOUNT_RESTRICTED'],
  ])('%s %s takes the earlier answer away', (status, code) => {
    expect(refusal(status, code)).toBe(true);
  });
  it.each([
    [503, 'DATABASE_UNAVAILABLE'],
    [401, 'AUTH_SESSION_EXPIRED'],
    [429, 'API_RATE_LIMITED'],
  ])('%s %s keeps it', (status, code) => {
    expect(refusal(status, code)).toBe(false);
  });
});
