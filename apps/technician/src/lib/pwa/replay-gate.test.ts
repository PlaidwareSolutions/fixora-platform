import { describe, expect, it } from 'vitest';

import type { ReplayResult, Replayer } from '../offline-replay';
import { MEMORY_MUTATORS, createReplayGate } from './replay-gate';

/**
 * FIX-TECH-015 D6, D7 and review B1: every replay goes through the gate; a stale page sends nothing
 * by itself; every other method of the replayer passes through, including ones added later.
 */

function innerReplayer() {
  const calls = { replay: 0, take: 0, clear: 0 };
  let finish: (() => void) | undefined;
  // not annotated as `Replayer`: the interface grows (FIX-TECH-017), and the gate passes the rest through
  const replayer = {
    replay: () => {
      calls.replay += 1;
      return new Promise<readonly ReplayResult[]>((resolve) => {
        finish = () => {
          resolve([]);
        };
      });
    },
    onResult: () => () => undefined,
    take: () => {
      calls.take += 1;
      return undefined;
    },
    clear: () => {
      calls.clear += 1;
    },
    holdsWords: () => false,
  } as unknown as Replayer;
  return { replayer, calls, finish: () => finish?.() };
}

describe('the replay gate', () => {
  it('passes a replay through while the page is current, and says when one is in flight (T-RG-1)', async () => {
    const inner = innerReplayer();
    const gate = createReplayGate({
      replayer: inner.replayer,
      isStale: () => false,
      report: () => undefined,
    });
    const seen: boolean[] = [];
    gate.subscribe(() => seen.push(gate.inFlight()));
    const running = gate.replayer.replay();
    expect(inner.calls.replay).toBe(1);
    expect(gate.inFlight()).toBe(true);
    inner.finish();
    await running;
    expect(gate.inFlight()).toBe(false);
    expect(seen).toEqual([true, false]);
  });

  it('a stale page sends nothing, whatever asks for it, and reports it once (T-RG-2, D7)', async () => {
    const inner = innerReplayer();
    let stale = false;
    const reports: string[] = [];
    const gate = createReplayGate({
      replayer: inner.replayer,
      isStale: () => stale,
      report: (name, code) => reports.push(`${name}:${code}`),
    });
    stale = true;
    expect(await gate.replayer.replay()).toEqual([]);
    expect(await gate.replayer.replay()).toEqual([]);
    expect(inner.calls.replay).toBe(0);
    expect(gate.inFlight()).toBe(false);
    expect(reports).toEqual(['offline_replay_suspended:stale_build']);
  });

  it('passes EVERY method of the replayer through, a method added later included (T-RG-3, review B1)', () => {
    // the FIX-TECH-017 Sync Center methods, and one nobody has written yet
    const later = [
      'answers',
      'lastTry',
      'dismiss',
      'restore',
      'knownOwner',
      'rememberOwner',
      'onChange',
      'someFutureMethod',
    ];
    const calls: string[] = [];
    const inner: Record<string, (...args: unknown[]) => unknown> = {};
    for (const name of [...Object.keys(innerReplayer().replayer), ...later]) {
      inner[name] = (...args: unknown[]) => {
        calls.push(`${name}(${args.map(String).join(',')})`);
        return name === 'replay' ? Promise.resolve([]) : `answer of ${name}`;
      };
    }
    const gate = createReplayGate({
      replayer: inner as unknown as Replayer,
      isStale: () => false,
      report: () => undefined,
    });
    const passed = gate.replayer as unknown as Record<string, (...args: unknown[]) => unknown>;
    expect(Object.keys(passed).sort()).toEqual(Object.keys(inner).sort());
    calls.length = 0;
    for (const name of Object.keys(inner)) {
      if (name === 'replay') continue;
      expect(passed[name]?.('x', 1), name).toBe(`answer of ${name}`);
    }
    expect(calls.sort()).toEqual(
      Object.keys(inner)
        .filter((name) => name !== 'replay')
        .map((name) => `${name}(x,1)`)
        .sort(),
    );
  });

  it('tells the hold after every method that changes the memory, and hears a replayer that announces its own changes (T-RG-4, review M1)', () => {
    let announce: (() => void) | undefined;
    const inner = {
      ...innerReplayer().replayer,
      dismiss: () => undefined,
      restore: () => true,
      answers: () => [],
      wentOut: () => false,
      onChange: (listener: () => void) => {
        announce = listener;
        return () => undefined;
      },
    } as unknown as Replayer;
    const gate = createReplayGate({
      replayer: inner,
      isStale: () => false,
      report: () => undefined,
    });
    let told = 0;
    gate.subscribe(() => {
      told += 1;
    });
    const passed = gate.replayer as unknown as Record<string, (...args: unknown[]) => unknown>;
    for (const name of MEMORY_MUTATORS) passed[name]?.('s', 'o');
    expect(told).toBe(MEMORY_MUTATORS.length);
    passed.answers?.();
    gate.replayer.holdsWords();
    expect(told).toBe(MEMORY_MUTATORS.length);
    announce?.();
    expect(told).toBe(MEMORY_MUTATORS.length + 1);
  });
});
