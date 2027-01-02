import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import {
  OFFLINE_QUEUE_STORAGE_KEY,
  checkStoredQueue,
  createOfflineQueue,
} from '../../lib/offline-queue';
import { createReplayer } from '../../lib/offline-replay';
import { connectPendingHold } from '../../lib/pwa/start';
import { createReplayGate } from '../../lib/pwa/replay-gate';
import { createUpdateController } from '../../lib/pwa/update-controller';
import { SyncCenterView, snapshotOf } from '../sync-center';
import { testDevice } from '../../lib/device.test-support';

/**
 * Final-tip review of FIX-TECH-015 (MINOR-1, MINOR-2): an entry this build cannot read holds the
 * update (T-PH-8) and nothing else: the Sync Center does not call it another person's work and the
 * replayer runs no round for it; and a refused rewrite never deletes sendable work.
 */

const A = '44444444-4444-4444-8444-444444444444';
const noop = () => undefined;
const JUNK = JSON.stringify({
  version: 1,
  operations: [{ operation_type: 'service.add_completion_evidence_metadata', owner_id: A }],
});
const readable = (n: number) => ({
  operation_id: `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`,
  operation_type: 'service.record_finding',
  operation_version: 1,
  entity_type: 'WorkOrder',
  entity_id: '66666666-6666-4666-8666-666666666666',
  expected_entity_version: 4,
  created_at: '2030-01-05T15:00:00.000Z',
  payload: {
    expected_version: 4,
    description: 'Corroded valve',
    observed_at: '2030-01-05T15:00:00.000Z',
    supersedes_finding_id: null,
  },
  subject_id: '99999999-9999-4999-8999-999999999999',
  owner_id: A,
  correlation_id: `bbbbbbbb-bbbb-4bbb-8bbb-${String(n).padStart(12, '0')}`,
  status: 'QUEUED',
});

function storageOf(initial: string, options: { refuseSet?: boolean } = {}) {
  const device = testDevice({ [OFFLINE_QUEUE_STORAGE_KEY]: initial });
  const calls: string[] = [];
  const under = device.tab();
  return Object.assign(device, {
    calls,
    value: () => device.raw(OFFLINE_QUEUE_STORAGE_KEY, 'operations'),
    setItem: (key: string, next: string) => {
      calls.push('set');
      if (options.refuseSet === true) throw new Error('QuotaExceededError');
      under.setItem(key, next);
    },
    removeItem: (key: string) => {
      calls.push('remove');
      under.removeItem(key);
    },
  });
}

describe('an entry this build cannot read (final-tip review MINOR-1)', () => {
  it('holds the update, but the Sync Center shows the empty state, not "another sign-in" (T-UQ-1)', () => {
    const queue = createOfflineQueue(storageOf(JUNK));
    expect(queue.hasAny()).toBe(true);
    expect(queue.hasReadable()).toBe(false);
    const none = {
      list: () => [],
      hasAny: () => false,
      forget: () => true,
      holds: () => false,
      canRead: () => true,
    };
    const stores = {
      finding: none,
      scope: none,
      scopeChange: none,
      part: none,
      task: none,
      action: none,
      offer: none,
    };
    const snapshot = snapshotOf(stores, queue, [], A);
    expect(snapshot.waiting).toEqual({ operations: [], hidden: false, others: false });
    expect(snapshotOf(stores, queue, [], undefined).waiting.hidden).toBe(false);
    const out = renderToStaticMarkup(
      <SyncCenterView
        owner={{ kind: 'server', id: A }}
        snapshot={snapshot}
        current={{}}
        lastTry={() => undefined}
        told={undefined}
        confirming={undefined}
        handlers={{
          sendNow: noop,
          reapply: noop,
          askRemove: noop,
          cancelRemove: noop,
          remove: noop,
          forget: () => undefined,
          checkAgain: noop,
        }}
      />,
    );
    expect(out).toContain('Nothing on this device is waiting to be sent or confirmed.');
    expect(out).not.toContain('another sign-in');
    // the update hold still counts it (T-PH-8 is the full proof)
    const updates = createUpdateController({ report: () => undefined });
    connectPendingHold(
      updates,
      queue,
      createReplayGate({
        replayer: { holdsWords: () => false } as never,
        isStale: () => false,
        report: noop,
      }),
    );
    expect(updates.getSnapshot().pending).toBe(true);
  });

  it('the replayer runs no round for it: no owner read, no send (T-UQ-2)', async () => {
    const queue = createOfflineQueue(storageOf(JUNK));
    const calls: string[] = [];
    const replayer = createReplayer({
      api: {
        call: (operation: string) => {
          calls.push(operation);
          return Promise.resolve({ ok: false, failure: { kind: 'network', correlationId: 'n' } });
        },
      } as never,
      session: {
        withRenewal: <T,>(run: () => Promise<T>) => run(),
        getState: () => ({ status: 'signed_in', epoch: 1 }),
      } as never,
      queue,
    });
    expect(await replayer.replay()).toEqual([]);
    expect(calls).toEqual([]);
  });
});

describe('a rewrite the device refuses (final-tip review MINOR-2)', () => {
  it('nothing readable in the record: the whole record is removed, freeing the hold (T-UQ-3)', () => {
    const storage = storageOf(JUNK, { refuseSet: true });
    expect(checkStoredQueue(storage)).toEqual({ kind: 'entries_rejected', removed: 1 });
    expect(storage.calls).toEqual(['set', 'remove']);
    expect(storage.value()).toBeNull();
  });

  it('readable work in the same record: nothing is removed, sendable work is kept (T-UQ-4, G-TECH-015-6)', () => {
    const raw = JSON.stringify({
      version: 1,
      operations: [readable(1), { operation_type: 'service.add_completion_evidence_metadata' }],
    });
    const storage = storageOf(raw, { refuseSet: true });
    expect(checkStoredQueue(storage)).toEqual({ kind: 'rewrite_refused' });
    expect(storage.calls).toEqual(['set']);
    expect(storage.value()).toBe(raw);
    expect(
      createOfflineQueue(storage)
        .list(A)
        .map((op) => op.operation_id),
    ).toEqual([readable(1).operation_id]);
  });
});
