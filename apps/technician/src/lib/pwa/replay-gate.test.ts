import { describe, expect, it } from 'vitest';

import type { ReplayResult, Replayer } from '../offline-replay';
import { createReplayGate } from './replay-gate';

/** FIX-TECH-015 D6, D7: every replay goes through the gate; a stale page sends nothing by itself. */

function innerReplayer() {
  const calls = { replay: 0, take: 0, clear: 0 };
  let finish: (() => void) | undefined;
  const replayer: Replayer = {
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
  };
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
    gate.replayer.take('s', 'o');
    gate.replayer.clear();
    expect(inner.calls).toMatchObject({ take: 1, clear: 1 });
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
});
