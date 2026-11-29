import { describe, expect, it } from 'vitest';

import { createInFlight } from '../notifications/actions';
import { sendOnce } from './actions';
import { HOME_SUBJECT, emptyWarrantyDraft } from './form';
import { P, W1 } from './fixtures.test-support';
import type { RecordAction, RecordResult } from './send';

const add: RecordAction = {
  propertyId: P,
  draft: { ...emptyWarrantyDraft(HOME_SUBJECT), providerName: 'A' },
};

function harness(result: RecordResult, alive = true) {
  const log: string[] = [];
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const steps = {
    send: async (action: RecordAction) => {
      log.push(`send:${action.correcting ?? 'new'}`);
      await gate;
      return result;
    },
    alive: () => alive,
    sending: (keys: ReadonlySet<string>) => log.push(`sending:${String(keys.size)}`),
    begin: () => log.push('begin'),
    settled: (_: RecordAction, r: RecordResult) => log.push(`settled:${r.kind}`),
  };
  return {
    log,
    steps,
    release: () => {
      release();
    },
  };
}

describe('FIX-HO-016 D-11: the double-submit guard', () => {
  it('a second confirm in the same tick, and one while the send is in flight, send nothing', async () => {
    const guard = createInFlight();
    const h = harness({ kind: 'archived' });
    const first = sendOnce(guard, h.steps, add);
    const second = sendOnce(guard, h.steps, add);
    await Promise.resolve();
    const third = sendOnce(guard, h.steps, add);
    h.release();
    expect(await Promise.all([first, second, third])).toEqual([true, false, false]);
    expect(h.log.filter((l) => l.startsWith('send:'))).toEqual(['send:new']);
    expect(h.log).toEqual(['sending:1', 'begin', 'send:new', 'sending:0', 'settled:archived']);
  });

  it('another form sends in parallel; after the answer the same form may send again', async () => {
    const guard = createInFlight();
    const h = harness({ kind: 'archived' });
    const a = sendOnce(guard, h.steps, add);
    const b = sendOnce(guard, h.steps, { ...add, correcting: W1 });
    h.release();
    expect(await Promise.all([a, b])).toEqual([true, true]);
    expect(await sendOnce(guard, h.steps, add)).toBe(true);
  });

  it('a screen left while sending applies nothing, and the guard is released', async () => {
    const guard = createInFlight();
    const h = harness({ kind: 'archived' }, false);
    const run = sendOnce(guard, h.steps, add);
    h.release();
    expect(await run).toBe(true);
    expect(h.log).not.toContain('settled:archived');
    expect(guard.ids().size).toBe(0);
  });
});
