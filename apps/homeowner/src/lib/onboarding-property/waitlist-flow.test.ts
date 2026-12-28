import { describe, expect, it } from 'vitest';

import { joinRecovery, nextJoinStep, withdrawSequence } from './waitlist-flow';

describe('the join order (AC-03)', () => {
  it('sends nothing without consent', () => {
    expect(nextJoinStep({ consentChecked: false, consentGranted: false })).toBe('blocked');
  });
  it('grants first, then joins', () => {
    expect(nextJoinStep({ consentChecked: true, consentGranted: false })).toBe('grant');
    expect(nextJoinStep({ consentChecked: true, consentGranted: true })).toBe('join');
  });
  it('retries only the join once consent is granted, even if the box is cleared', () => {
    expect(nextJoinStep({ consentChecked: false, consentGranted: true })).toBe('join');
  });
});

describe('join recovery by code', () => {
  it.each([
    ['HOME_WAITLIST_AREA_SERVED', 'recheck_zone'],
    ['HOME_WAITLIST_CONSENT_REQUIRED', 'ask_consent'],
    ['HOME_WAITLIST_CONSENT_UNAVAILABLE', 'retry'],
    ['SOMETHING_ELSE', 'fail'],
    [undefined, 'fail'],
  ] as const)('%s -> %s', (code, expected) => {
    expect(joinRecovery(code)).toBe(expected);
  });
});

describe('Withdraw leaves each entry first, then withdraws, stopping on the first failure (AC-04)', () => {
  function run(failOn?: string) {
    const calls: string[] = [];
    const result = withdrawSequence(['a', 'b'], {
      leave: (id) => {
        calls.push(`leave:${id}`);
        return Promise.resolve(failOn !== `leave:${id}`);
      },
      withdraw: () => {
        calls.push('withdraw');
        return Promise.resolve(failOn !== 'withdraw');
      },
    });
    return { calls, result };
  }

  it('runs leave per entry then withdraw', async () => {
    const { calls, result } = run();
    expect(await result).toEqual({ done: true });
    expect(calls).toEqual(['leave:a', 'leave:b', 'withdraw']);
  });

  it('stops before the withdraw when a leave fails', async () => {
    const { calls, result } = run('leave:b');
    expect(await result).toEqual({ done: false, failed: { step: 'leave', entryId: 'b' } });
    expect(calls).toEqual(['leave:a', 'leave:b']);
  });

  it('reports a failed withdraw as the step to retry', async () => {
    const { result } = run('withdraw');
    expect(await result).toEqual({ done: false, failed: { step: 'withdraw' } });
  });

  it('withdraws at once when there are no entries', async () => {
    const calls: string[] = [];
    await withdrawSequence([], {
      leave: () => Promise.resolve(true),
      withdraw: () => {
        calls.push('withdraw');
        return Promise.resolve(true);
      },
    });
    expect(calls).toEqual(['withdraw']);
  });
});
