import { describe, expect, it } from 'vitest';

import { createInFlight } from '../notifications/actions';
import { changeOnce } from './actions';
import type { Change, ChangeResult } from './change';

const OFF: Change = { channel: 'in_app', topic: 'service_updates', enabled: false };
const recorded: ChangeResult = {
  kind: 'recorded',
  answer: { channel: 'in_app', topic: 'service_updates', enabled: false },
};

function harness(result: ChangeResult, alive = true) {
  const log: string[] = [];
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const steps = {
    send: async (change: Change) => {
      log.push(`send:${change.topic}:${String(change.enabled)}`);
      await gate;
      return result;
    },
    alive: () => {
      log.push('alive?');
      return alive;
    },
    sending: (keys: ReadonlySet<string>) => log.push(`sending:${String(keys.size)}`),
    begin: (change: Change) => log.push(`begin:${change.topic}`),
    settled: (change: Change, r: ChangeResult) => log.push(`settled:${change.topic}:${r.kind}`),
  };
  return {
    log,
    steps,
    release: () => {
      release();
    },
  };
}

describe('FIX-HO-017 Part 2 D-21: one send per choice at a time', () => {
  it('a second confirm in the same tick, and one while the send is in flight, send nothing', async () => {
    const guard = createInFlight();
    const h = harness(recorded);
    const first = changeOnce(guard, h.steps, OFF);
    const second = changeOnce(guard, h.steps, OFF);
    await Promise.resolve();
    const third = changeOnce(guard, h.steps, { ...OFF, enabled: true });
    h.release();
    expect(await Promise.all([first, second, third])).toEqual([true, false, false]);
    expect(h.log.filter((l) => l.startsWith('send:'))).toEqual(['send:service_updates:false']);
  });

  it('in order: begin, send, the shown check, then the result; once settled it can be sent again', async () => {
    const guard = createInFlight();
    const h = harness(recorded);
    const run = changeOnce(guard, h.steps, OFF);
    h.release();
    await run;
    expect(h.log).toEqual([
      'sending:1',
      'begin:service_updates',
      'send:service_updates:false',
      'alive?',
      'sending:0',
      'settled:service_updates:recorded',
    ]);
    const again = harness(recorded);
    const second = changeOnce(guard, again.steps, OFF);
    again.release();
    expect(await second).toBe(true);
    expect(again.log).toContain('send:service_updates:false');
  });

  it('a screen left mid-send applies nothing', async () => {
    const guard = createInFlight();
    const h = harness(recorded, false);
    const run = changeOnce(guard, h.steps, OFF);
    h.release();
    expect(await run).toBe(true);
    expect(h.log.some((l) => l.startsWith('settled'))).toBe(false);
  });
});
