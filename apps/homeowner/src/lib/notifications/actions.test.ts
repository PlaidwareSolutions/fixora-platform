import { describe, expect, it } from 'vitest';

import { createInFlight, markReadOnce, openOnce } from './actions';
import { AT, N1, N2, inboxItem, inboxPage } from './fixtures.test-support';
import type { MarkReadResult } from './mark-read';
import { type InboxItem, parseInboxPage } from './read';

const itemOf = (id: string): InboxItem => {
  const parsed = parseInboxPage(inboxPage([inboxItem(id)]));
  if (parsed.kind !== 'page' || parsed.page.items[0] === undefined) throw new Error('fixture');
  return parsed.page.items[0];
};

/** A send that stays open until `release` is called, recording every call and step. */
function harness(result: MarkReadResult, alive = true) {
  const log: string[] = [];
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const steps = {
    send: async (item: InboxItem) => {
      log.push(`send:${item.id}`);
      await gate;
      return result;
    },
    badge: () => log.push('badge'),
    alive: () => {
      log.push('alive?');
      return alive;
    },
    sending: (ids: ReadonlySet<string>) => log.push(`sending:${String(ids.size)}`),
    begin: (item: InboxItem) => log.push(`begin:${item.id}`),
    settled: (item: InboxItem, r: MarkReadResult) => log.push(`settled:${item.id}:${r.kind}`),
  };
  return {
    log,
    steps,
    release: () => {
      release();
    },
  };
}

const read: MarkReadResult = { kind: 'read', answer: { id: N1, readAt: AT, version: 3 } };

describe('FIX-HO-017 D-6, review n3: one mark-read send per notice at a time', () => {
  it('a second tap in the same tick, and a tap while the send is in flight, send nothing', async () => {
    const guard = createInFlight();
    const h = harness(read);
    const first = markReadOnce(guard, h.steps, itemOf(N1));
    const second = markReadOnce(guard, h.steps, itemOf(N1));
    await Promise.resolve();
    const third = markReadOnce(guard, h.steps, itemOf(N1));
    h.release();
    expect(await Promise.all([first, second, third])).toEqual([true, false, false]);
    expect(h.log.filter((l) => l.startsWith('send:'))).toEqual([`send:${N1}`]);
  });

  it('another notice is not held up, and the same notice can be sent again once settled', async () => {
    const guard = createInFlight();
    const h = harness(read);
    const a = markReadOnce(guard, h.steps, itemOf(N1));
    const b = markReadOnce(guard, h.steps, itemOf(N2));
    h.release();
    expect(await Promise.all([a, b])).toEqual([true, true]);
    expect(await markReadOnce(guard, h.steps, itemOf(N1))).toBe(true);
    expect(h.log.filter((l) => l.startsWith('send:'))).toHaveLength(3);
  });

  it('the guard is released even when the send throws', async () => {
    const guard = createInFlight();
    const steps = {
      ...harness(read).steps,
      send: () => Promise.reject(new Error('boom')),
    };
    await expect(markReadOnce(guard, steps, itemOf(N1))).rejects.toThrow('boom');
    expect(guard.ids().size).toBe(0);
  });
});

describe('FIX-HO-017 D-7, review m2: the badge is told before anything checks the screen is shown', () => {
  for (const result of [
    read,
    { kind: 'conflict' } as const,
    { kind: 'unreadable' } as const,
  ] satisfies MarkReadResult[]) {
    it(`${result.kind}: the badge asks again even when the inbox was left mid-send`, async () => {
      const h = harness(result, false);
      const done = markReadOnce(createInFlight(), h.steps, itemOf(N1));
      h.release();
      await done;
      expect(h.log).toContain('badge');
      expect(h.log.indexOf('badge')).toBeLessThan(h.log.indexOf('alive?'));
      // nothing is set on a screen that is gone
      expect(h.log.some((l) => l.startsWith('settled:'))).toBe(false);
    });
  }

  it('a failed send changes no count: the badge is not asked, the failure is shown', async () => {
    const h = harness({ kind: 'failed', state: 'offline' });
    const done = markReadOnce(createInFlight(), h.steps, itemOf(N1));
    h.release();
    await done;
    expect(h.log).not.toContain('badge');
    expect(h.log).toContain(`settled:${N1}:failed`);
  });

  it('while shown: begin, send, badge, then the result (in that order)', async () => {
    const h = harness(read);
    const done = markReadOnce(createInFlight(), h.steps, itemOf(N1));
    h.release();
    await done;
    expect(h.log).toEqual([
      'sending:1',
      `begin:${N1}`,
      `send:${N1}`,
      'badge',
      'alive?',
      'sending:0',
      `settled:${N1}:read`,
    ]);
  });
});

describe('FIX-HO-017 D-5, review n1: one record read per Open at a time', () => {
  it('a double tap on Open reads the record once and reports the button busy meanwhile', async () => {
    const guard = createInFlight();
    const busy: number[] = [];
    let reads = 0;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const steps = {
      resolve: async () => {
        reads += 1;
        await gate;
        return 'href';
      },
      alive: () => true,
      opening: (ids: ReadonlySet<string>) => busy.push(ids.size),
      begin: () => undefined,
      settled: () => undefined,
    };
    const a = openOnce(guard, steps, itemOf(N1));
    const b = openOnce(guard, steps, itemOf(N1));
    release();
    expect(await Promise.all([a, b])).toEqual([true, false]);
    expect(reads).toBe(1);
    expect(busy).toEqual([1, 0]);
  });
});
