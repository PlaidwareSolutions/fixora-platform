import { describe, expect, it } from 'vitest';

import { createKeyedServer, createPresses } from './keyed-server.test-support';
import { joinPress, joinRecovery, nextJoinStep, withdrawSequence } from './waitlist-flow';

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

describe('one press of Join when the consent or the entry changes on another device', () => {
  function page(consentOnRecord = false) {
    const consent = createKeyedServer(consentOnRecord ? 'GRANTED' : 'NONE');
    const entry = createKeyedServer('NONE');
    const presses = createPresses();
    const live = { alive: true };
    const granted: boolean[] = [];
    return {
      consent,
      entry,
      live,
      granted,
      join: () => {
        presses.forget('grant', 'join');
        return joinPress({
          grant: consentOnRecord
            ? undefined
            : () => presses.run('grant', 'zip', (intent) => consent.send(intent, 'GRANTED')),
          consentHeld: () => Promise.resolve(consent.state === 'GRANTED'),
          granted: () => {
            granted.push(true);
          },
          join: () => presses.run('join', 'zip', (intent) => entry.send(intent, 'JOINED')),
          entryHeld: () => Promise.resolve(entry.state === 'JOINED'),
          alive: () => live.alive,
        });
      },
    };
  }

  it('joins, and says so once the list holds the entry', async () => {
    const { join, granted } = page();
    expect(await join()).toEqual({ kind: 'joined' });
    expect(granted).toEqual([true]);
  });

  it('left elsewhere between two tries: not said to be joined, and not joined again', async () => {
    const { join, entry } = page(true);
    entry.next.push({ lostThen: 'NONE' });
    expect(await join()).toEqual({ kind: 'unconfirmed', step: 'join' });
    expect(entry.done).toEqual(['JOINED']);
    // a new press of the person really joins
    expect(await join()).toEqual({ kind: 'joined' });
    expect(entry.done).toEqual(['JOINED', 'JOINED']);
  });

  it('left elsewhere between two presses: the next press really joins', async () => {
    const { join, entry } = page(true);
    entry.next.push({ lostThen: 'NONE' }, 'down', 'down');
    expect(await join()).toMatchObject({ kind: 'failed', step: 'join' });
    expect(await join()).toEqual({ kind: 'joined' });
    expect(entry.state).toBe('JOINED');
  });

  it('consent withdrawn elsewhere between two tries: not given again, and nothing is joined', async () => {
    const { join, consent, entry, granted } = page();
    consent.next.push({ lostThen: 'WITHDRAWN' });
    expect(await join()).toEqual({ kind: 'unconfirmed', step: 'grant' });
    expect([consent.state, consent.done, entry.keys, granted]).toEqual([
      'WITHDRAWN',
      ['GRANTED'],
      [],
      [],
    ]);
  });

  it('no answer at all, but the list holds the entry: joined', async () => {
    const { join, entry, consent } = page();
    consent.next.push('lost', 'down', 'down');
    entry.next.push('lost', 'down', 'down');
    expect(await join()).toEqual({ kind: 'joined' });
  });

  it('a clear refusal keeps its recovery, and nothing is sent once the screen is gone', async () => {
    const refused = page(true);
    refused.entry.next.push('refused');
    expect(await refused.join()).toMatchObject({ kind: 'failed', recovery: 'fail' });
    const gone = page();
    gone.live.alive = false;
    expect(await gone.join()).toBeUndefined();
    expect(gone.entry.keys).toEqual([]);
  });
});
