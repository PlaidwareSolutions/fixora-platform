import { classifyFailure } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { accountRefusalOf, createRounds, isAccountRefusal, isReadRefusal } from './refusal';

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

describe('a refusal of the account', () => {
  const answered = (status: number, code: string) =>
    accountRefusalOf({
      ok: false,
      failure: {
        kind: 'api',
        status,
        code,
        message: '',
        retryable: false,
        details: {},
        correlationId: 'ref',
      },
    });

  it('is told apart from a refusal of one thing, and keeps the support reference', () => {
    expect(isAccountRefusal('forbidden')).toBe(false);
    expect(answered(403, 'FULFILLMENT_ACTOR_NOT_PERMITTED')).toBeUndefined();
    expect(answered(503, 'DATABASE_UNAVAILABLE')).toBeUndefined();
    expect(answered(403, 'IDENTITY_ACCOUNT_RESTRICTED')).toEqual({
      state: 'account_restricted',
      reference: 'ref',
    });
    expect(answered(403, 'API_ACTOR_NOT_REGISTERED')).toEqual({
      state: 'not_registered',
      reference: 'ref',
    });
  });

  it('ends every round asked so far; only a later one can be shown', () => {
    const rounds = createRounds();
    const first = rounds.begin();
    const second = rounds.begin();
    expect(rounds.isRefused(first)).toBe(false);
    rounds.refuse();
    expect([first, second].map((r) => rounds.isRefused(r))).toEqual([true, true]);
    expect(rounds.isRefused(rounds.begin())).toBe(false);
  });
});
