import { describe, expect, it } from 'vitest';

import { type ClientReport, createReporter } from './reporting';

const CORRELATION = '33333333-3333-4333-8333-333333333333';

function capture() {
  const seen: ClientReport[] = [];
  return { seen, reporter: createReporter((report) => seen.push(report)) };
}

describe('createReporter (AC-10)', () => {
  it('passes a report of closed fields through the real reporter', () => {
    const { seen, reporter } = capture();
    reporter.report({
      kind: 'error',
      name: 'access_denied',
      route: '/manage',
      state: 'forbidden',
      correlationId: CORRELATION,
    });
    expect(seen).toEqual([
      {
        kind: 'error',
        name: 'access_denied',
        route: '/manage',
        state: 'forbidden',
        correlationId: CORRELATION,
      },
    ]);
  });

  it.each([
    ['token', 'abc'],
    ['credential', 'abc'],
    ['authorization', 'Bearer abc'],
    ['sessionJwt', 'abc'],
    ['email', 'a@b.test'],
    ['subject', 'u-1'],
    ['apiKey', 'abc'],
    ['permissions', 'policy-version.read'],
  ])('drops a report that carries a field named %s', (field, value) => {
    const { seen, reporter } = capture();
    reporter.report({ kind: 'error', name: 'access_denied', route: '/manage', [field]: value });
    expect(seen).toEqual([]);
  });

  it('drops a report with an unsafe value or a non-string value', () => {
    const { seen, reporter } = capture();
    reporter.report({ kind: 'error', name: 'x', route: '/manage?token=abc' });
    reporter.report({ kind: 'error', name: 'x', route: '/manage', state: { nested: true } });
    reporter.report({ kind: 'error', name: 'x y', route: '/manage' });
    expect(seen).toEqual([]);
  });

  it('never lets a sink failure reach the screen', () => {
    const reporter = createReporter(() => {
      throw new Error('sink down');
    });
    expect(() => {
      reporter.report({ kind: 'error', name: 'x', route: '/manage' });
    }).not.toThrow();
  });
});
