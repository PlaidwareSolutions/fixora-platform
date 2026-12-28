import { describe, expect, it } from 'vitest';

import { ALL_DOWN, createKeyedServer, createPresses } from './keyed-server.test-support';
import { answersEarlierPress, confirmPress, mayHaveWorked, readBack } from './press';

function screen(initial: boolean) {
  const server = createKeyedServer(initial);
  const presses = createPresses();
  return {
    server,
    press: (value: boolean) =>
      presses.run('step', String(value), (intent) => server.send(intent, value)),
    reads: (value: boolean) => () => Promise.resolve(server.state === value),
  };
}

describe('what one press may claim', () => {
  it('a first answer is of this press', async () => {
    const { press, reads } = screen(false);
    const outcome = await press(true);
    expect(outcome.press).toEqual({ keptKey: false, triedWithoutAnswer: false });
    expect(answersEarlierPress(outcome)).toBe(false);
    expect((await confirmPress(outcome, reads(true))).settled).toBe('done');
  });

  it('a kept key answered at once tells only of the earlier press', async () => {
    const { server, press, reads } = screen(false);
    server.next.push('lost', 'down', 'down');
    const first = await press(true);
    expect(mayHaveWorked(first)).toBe(true);
    server.state = false; // another device
    const second = await press(true);
    expect(second).toMatchObject({ ok: true, replayed: true });
    expect(answersEarlierPress(second)).toBe(true);
    expect((await confirmPress(second, reads(true))).settled).toBe('unconfirmed');
  });

  it('a replay between two tries of one press is not an earlier press, also with a kept key', async () => {
    const fresh = screen(false);
    fresh.server.next.push({ lostThen: false });
    const replay = await fresh.press(true);
    expect(replay).toMatchObject({ ok: true, replayed: true });
    expect(replay.press).toEqual({ keptKey: false, triedWithoutAnswer: true });
    expect(answersEarlierPress(replay)).toBe(false);
    expect((await confirmPress(replay, fresh.reads(true))).settled).toBe('unconfirmed');

    // the kept key never arrived before; this press is carried out, then undone elsewhere
    const kept = screen(false);
    kept.server.next.push(...ALL_DOWN, { lostThen: false });
    await kept.press(true);
    const second = await kept.press(true);
    expect(second).toMatchObject({ ok: true, replayed: true });
    expect(second.press).toEqual({ keptKey: true, triedWithoutAnswer: true });
    expect(answersEarlierPress(second)).toBe(false);
  });

  it('being turned away before the replay leaves it the answer of the earlier press', async () => {
    const { server, press } = screen(false);
    server.next.push('lost', 'down', 'down', 'busy');
    await press(true);
    expect(answersEarlierPress(await press(true))).toBe(true);
  });

  it('without an answer the state read afterwards decides; a clear refusal needs no read', async () => {
    const { server, press, reads } = screen(false);
    server.next.push('lost', 'down', 'down');
    expect((await confirmPress(await press(true), reads(true))).settled).toBe('done');
    server.next.push(...ALL_DOWN);
    expect((await confirmPress(await press(false), reads(false))).settled).toBe('failed');
    let read = 0;
    server.next.push('refused');
    const refused = await press(false);
    const { settled } = await confirmPress(refused, () => {
      read += 1;
      return Promise.resolve(true);
    });
    expect([mayHaveWorked(refused), settled, read]).toEqual([false, 'failed', 0]);
  });

  it('a refusal after a try without an answer is still uncertain', async () => {
    const { server, press, reads } = screen(false);
    server.next.push('lost', 'refused');
    const outcome = await press(true);
    expect(outcome).toMatchObject({ ok: false, state: 'forbidden' });
    expect(mayHaveWorked(outcome)).toBe(true);
    expect((await confirmPress(outcome, reads(true))).settled).toBe('done');
  });

  it('claims nothing when the state cannot be read', async () => {
    const { press } = screen(false);
    expect(await confirmPress(await press(true), () => Promise.resolve(undefined))).toEqual({
      settled: 'unconfirmed',
      held: undefined,
    });
    // different from a read that says no
    expect(await confirmPress(await press(true), () => Promise.resolve(false))).toEqual({
      settled: 'unconfirmed',
      held: false,
    });
  });

  it('a read without an answer is undefined, never false', async () => {
    const session = { withRenewal: <T>(call: () => Promise<T>) => call() } as Parameters<
      typeof readBack
    >[0];
    const test = (data: number) => data === 1;
    const good = (data: number) =>
      Promise.resolve({
        ok: true,
        status: 200,
        data,
        replayed: false,
        correlationId: 'c',
      } as const);
    expect(await readBack(session, () => good(1), test)).toBe(true);
    expect(await readBack(session, () => good(2), test)).toBe(false);
    expect(
      await readBack(
        session,
        () =>
          Promise.resolve({ ok: false, failure: { kind: 'network', correlationId: 'c' } } as const),
        test,
      ),
    ).toBeUndefined();
  });
});
