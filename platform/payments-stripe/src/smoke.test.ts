import { afterEach, describe, expect, test, vi } from 'vitest';

import { main } from './smoke.js';

/**
 * FIX-COM-006 Part 2 (plan P2-3 item 5): the sandbox smoke run never runs without the owner's
 * test-mode credentials, never reports a skip as a pass, and refuses a live key before any send.
 */
const parts = (prefix: string, mode: string) => `${prefix}_${mode}_Fixture1234`;

describe('the sandbox smoke run gate', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function capture() {
    const out: string[] = [];
    const err: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      out.push(String(chunk));
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      err.push(String(chunk));
      return true;
    });
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    return { out, err, fetchSpy };
  }

  test('without credentials it prints SKIPPED and exits 0, never PASSED', async () => {
    const { out, fetchSpy } = capture();
    expect(await main([], {})).toBe(0);
    expect(out.join('')).toBe(
      'SKIPPED: no Stripe test-mode credentials (set STRIPE_SMOKE_SECRET_KEY and STRIPE_SMOKE_WEBHOOK_SECRET)\n',
    );
    expect(out.join('')).not.toContain('PASSED');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test('with --require-credentials an absent credential is a failure', async () => {
    const { err } = capture();
    expect(
      await main(['--require-credentials'], { STRIPE_SMOKE_SECRET_KEY: parts('rk', 'test') }),
    ).toBe(1);
    expect(err.join('')).toContain('FAILED');
  });

  test('a live key is refused before anything is sent, and never echoed', async () => {
    const { err, fetchSpy } = capture();
    const live = parts('rk', 'live');
    for (const flags of [[], ['--hold-raises']]) {
      expect(
        await main(['--require-credentials', ...flags], {
          STRIPE_SMOKE_SECRET_KEY: live,
          STRIPE_SMOKE_WEBHOOK_SECRET: 'whsec_Fixture1234',
        }),
      ).toBe(1);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(err.join('')).not.toContain(live);
  });
});
