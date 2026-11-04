import { describe, expect, it } from 'vitest';

import { type ClientReport, createReporter } from './reporting';

describe('the client reporter (AC-16)', () => {
  it('passes a report of the allowed fields', () => {
    const seen: ClientReport[] = [];
    createReporter((report) => seen.push(report)).report({
      kind: 'error',
      name: 'load_failed',
      route: '/home',
      state: 'unexpected',
      correlationId: '22222222-2222-4222-8222-222222222222',
    });
    expect(seen).toHaveLength(1);
  });

  it.each([
    { token: 'x' },
    { authorization: 'Bearer x' },
    { email: 'person@example.test' },
    { subject: 'provider-subject' },
    { sessionId: 'x' },
    { idempotencyKey: 'x' },
    { password: 'x' },
    { route: 'person@example.test' },
    { name: 'a b c' },
  ])('drops a report carrying %j', (extra) => {
    const seen: ClientReport[] = [];
    createReporter((report) => seen.push(report)).report({
      kind: 'funnel',
      name: 'sign_in_started',
      route: '/sign-in',
      ...extra,
    });
    expect(seen).toEqual([]);
  });
});
