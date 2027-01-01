import { describe, expect, it } from 'vitest';

import { resultText, toldText } from '../components/sync-center';
import {
  type CurrentState,
  createLatestReads,
  readRecords,
  restartRecords,
  reviewOf,
  roundOfSendNow,
  sentOutcome,
} from './sync-center';

/**
 * FIX-TECH-017 final review, fixed on the FIX-TECH-015 stack: what "Send now" reports when a round
 * stops part-way (MINOR-2), and the record reads under Check again and a return (MINOR-3).
 */

describe('sentOutcome (final review MINOR-2)', () => {
  it('one definite answer, then a try with no answer while work still waits: some_done, never "finished" (T-SC-1)', () => {
    const outcome = sentOutcome([{ replay: 'CONFLICT' }, { replay: 'RETRYABLE_FAILURE' }], 1);
    expect(outcome).toBe('some_done');
    expect(resultText(outcome)).toBe(
      'Fixora answered part of what was waiting. The rest is still kept on this device and is shown below.',
    );
    expect(toldText(outcome)).toBe(resultText(outcome));
    expect(resultText(outcome)).not.toContain('Sending finished');
  });

  it('keeps the other outcomes', () => {
    expect(sentOutcome([{ replay: 'COMMITTED' }], 0)).toBe('done');
    expect(sentOutcome([{ replay: 'COMMITTED' }, { replay: 'CONFLICT' }], 0)).toBe('done');
    // the round stopped on a retryable try but nothing waits any more (another tab sent it)
    expect(sentOutcome([{ replay: 'COMMITTED' }, { replay: 'RETRYABLE_FAILURE' }], 0)).toBe('done');
    // narrow review 2: a round that stopped after a definite answer for any other reason (the
    // sign-in changed, the build was replaced, more was queued) while work still waits
    expect(sentOutcome([{ replay: 'COMMITTED' }], 1)).toBe('some_done');
    expect(sentOutcome([{ replay: 'CONFLICT' }], 2)).toBe('some_done');
    expect(sentOutcome([{ replay: 'RETRYABLE_FAILURE' }], 1)).toBe('no_answer');
    expect(sentOutcome([], 0)).toBe('nothing_left');
    expect(sentOutcome([], 2)).toBe('not_sent');
  });
});

describe('roundOfSendNow (narrow review 4)', () => {
  it('counts what still waits for the person signed in AT THE TAP, not when the answer lands (T-SC-4)', async () => {
    let owner = 'A';
    const asked: string[] = [];
    const outcome = await roundOfSendNow({
      ownerNow: () => owner,
      run: () => {
        // the sign-in changes while the round runs
        owner = 'B';
        return Promise.resolve([{ replay: 'COMMITTED' }]);
      },
      waitingFor: (ownerId) => {
        asked.push(ownerId);
        return ownerId === 'B' ? 3 : 0;
      },
      canRead: () => true,
      wentOut: () => false,
    });
    expect(asked).toEqual(['A']);
    expect(outcome).toBe('done');
  });

  it('no owner known at the tap counts nothing waiting', async () => {
    const outcome = await roundOfSendNow({
      ownerNow: () => undefined,
      run: () => Promise.resolve([]),
      waitingFor: () => 9,
      canRead: () => true,
      wentOut: () => false,
    });
    expect(outcome).toBe('nothing_left');
  });

  it('a device that cannot be read: nothing was sent, and it is not said that nothing waits', async () => {
    const outcome = await roundOfSendNow({
      ownerNow: () => 'A',
      run: () => Promise.resolve([]),
      waitingFor: () => 0,
      canRead: () => false,
      wentOut: () => false,
    });
    expect(outcome).toBe('unchecked');
    expect(resultText(outcome)).toContain('cannot read what it keeps right now');
    expect(toldText(outcome)).toBe(resultText(outcome));
  });
});

describe('a round of Send now whose answer never came', () => {
  const round = (wentOut: boolean, waiting: number, readable = true) =>
    roundOfSendNow({
      ownerNow: () => 'A',
      run: () => Promise.resolve([]),
      waitingFor: () => waiting,
      canRead: () => readable,
      wentOut: () => wentOut,
    });

  it('a try went out and the round was stopped: not confirmed, whatever still waits', async () => {
    for (const waiting of [0, 1]) {
      expect(await round(true, waiting)).toBe('unconfirmed');
      expect(await round(true, waiting, false)).toBe('unconfirmed');
    }
    expect(resultText('unconfirmed')).toContain('may or may not have received it');
    expect(resultText('unconfirmed')).not.toMatch(/nothing was sent/i);
    expect(toldText('unconfirmed')).toBe(resultText('unconfirmed'));
  });

  it('no try went out: what the page said before stays', async () => {
    expect(await round(false, 0)).toBe('nothing_left');
    expect(await round(false, 1)).toBe('not_sent');
    expect(await round(false, 1, false)).toBe('unchecked');
  });
});

describe('the record reads (final review MINOR-3)', () => {
  function deferred() {
    let resolve: (state: CurrentState) => void = () => undefined;
    const promise = new Promise<CurrentState>((r) => {
      resolve = r;
    });
    return { promise, resolve };
  }
  const settle = () => new Promise((r) => setTimeout(r, 0));
  const canRecord = (value: boolean): CurrentState =>
    ({
      kind: 'read',
      answer: { kind: 'findings', view: { canRecord: value } },
    }) as unknown as CurrentState;

  it('a slow read superseded by Check again is never applied; this time’s read is (T-SC-2)', async () => {
    const reads = createLatestReads();
    let current: Record<string, CurrentState> = {};
    const loads: ReturnType<typeof deferred>[] = [];
    const run = () => {
      readRecords({
        answers: [{ operationId: 'op-1', replay: 'CONFLICT' }],
        reads,
        alive: () => true,
        load: () => {
          const d = deferred();
          loads.push(d);
          return d.promise;
        },
        apply: (id, state) => {
          current = { ...current, [id]: state };
        },
      });
    };
    run();
    // a second pass while the first is in flight starts nothing new
    run();
    expect(loads).toHaveLength(1);
    // Check again: the first read is superseded and what was read is cleared
    restartRecords({ reads, clear: () => (current = {}) });
    run();
    expect(loads).toHaveLength(2);
    loads[1]?.resolve(canRecord(false));
    await settle();
    // the old read lands last, saying the job takes a finding: it must not be applied
    loads[0]?.resolve(canRecord(true));
    await settle();
    expect(current['op-1']).toEqual(canRecord(false));
    expect(
      reviewOf({ settled: { kind: 'changed' } }, current['op-1'] ?? { kind: 'loading' }).reapply,
    ).toBe(false);
  });

  it('a return clears what was read before: the answer is pending until this return’s read lands, and never offers the reapply on the old read (T-SC-3)', async () => {
    const reads = createLatestReads();
    let current: Record<string, CurrentState> = { 'op-1': canRecord(true) };
    const loads: ReturnType<typeof deferred>[] = [];
    reads.begin('op-1');
    restartRecords({ reads, clear: () => (current = {}) });
    const shown = reviewOf(
      { settled: { kind: 'changed' } },
      current['op-1'] ?? { kind: 'loading' },
    );
    expect(shown).toMatchObject({ reapply: false, pending: true });
    readRecords({
      answers: [{ operationId: 'op-1', replay: 'CONFLICT' }],
      reads,
      alive: () => true,
      load: () => {
        const d = deferred();
        loads.push(d);
        return d.promise;
      },
      apply: (id, state) => {
        current = { ...current, [id]: state };
      },
    });
    loads[0]?.resolve(canRecord(false));
    await settle();
    expect(current['op-1']).toEqual(canRecord(false));
  });

  it('a read that lands after the page closed is dropped, and a commit is never read', async () => {
    const reads = createLatestReads();
    const applied: string[] = [];
    let alive = true;
    const d = deferred();
    readRecords({
      answers: [
        { operationId: 'op-1', replay: 'REJECTED' },
        { operationId: 'op-2', replay: 'COMMITTED' },
      ],
      reads,
      alive: () => alive,
      load: () => d.promise,
      apply: (id) => applied.push(id),
    });
    expect(reads.has('op-2')).toBe(false);
    alive = false;
    d.resolve({ kind: 'loading' });
    await settle();
    expect(applied).toEqual([]);
  });
});
