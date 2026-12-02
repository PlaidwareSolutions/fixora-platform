import { describe, expect, it } from 'vitest';

import { ACTION_INTENTS_STORAGE_KEY } from '../action-intents';
import { FINDING_INTENTS_STORAGE_KEY } from '../finding-intents';
import { OFFLINE_QUEUE_STORAGE_KEY, checkStoredQueue, createOfflineQueue } from '../offline-queue';
import { PART_INTENTS_STORAGE_KEY } from '../part-intents';
import { TASK_INTENTS_STORAGE_KEY } from '../task-intents';
import { INTENTS_STORAGE_KEY } from '../pending-intents';
import { SCOPE_CHANGE_INTENTS_STORAGE_KEY } from '../scope-change-intents';
import { SCOPE_INTENTS_STORAGE_KEY } from '../scope-intents';
import {
  type EnumerableStorage,
  KNOWN_DEVICE_KEYS,
  type LocalStateRejection,
  NOTHING_REJECTED,
  checkLocalState,
  createLocalStateNotice,
  hasRejection,
} from './local-state';

/**
 * FIX-TECH-015 D8 (test matrix: "incompatible pending state rejected visibly"): pending local state
 * kept by another build is kept when this build reads it, and otherwise removed, reported and
 * counted, never read as ours and never sent. FIX-TECH-016 Parts 3 and 4 fail closed here: a
 * store or operation type this build does not have is unknown.
 */

class MemoryStorage implements EnumerableStorage {
  readonly items = new Map<string, string>();
  constructor(initial: Record<string, string> = {}) {
    for (const [key, value] of Object.entries(initial)) this.items.set(key, value);
  }
  get length(): number {
    return this.items.size;
  }
  key(index: number): string | null {
    return [...this.items.keys()][index] ?? null;
  }
  getItem(key: string): string | null {
    return this.items.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.items.set(key, value);
  }
  removeItem(key: string): void {
    this.items.delete(key);
  }
}

const OWNER = '44444444-4444-4444-8444-444444444444';
const op = (n: number, extra: Record<string, unknown> = {}) => ({
  operation_id: `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`,
  operation_type: 'service.record_finding',
  operation_version: 1,
  entity_type: 'WorkOrder',
  entity_id: '66666666-6666-4666-8666-666666666666',
  expected_entity_version: 4,
  created_at: '2026-11-29T10:00:00.000Z',
  payload: {
    expected_version: 4,
    description: `words ${String(n)}`,
    observed_at: '2026-11-29T10:00:00.000Z',
    supersedes_finding_id: null,
  },
  subject_id: `99999999-9999-4999-8999-${String(n).padStart(12, '0')}`,
  owner_id: OWNER,
  correlation_id: `bbbbbbbb-bbbb-4bbb-8bbb-${String(n).padStart(12, '0')}`,
  status: 'QUEUED',
  ...extra,
});
const queue = (operations: unknown[], version: unknown = 1) =>
  JSON.stringify({ version, operations });
const intents = (version: unknown = 1) => JSON.stringify({ version, intents: [] });

function run(storage: MemoryStorage) {
  const reports: LocalStateRejection[] = [];
  const outcome = checkLocalState(storage, (reason) => reports.push(reason));
  return { outcome, reports };
}

describe('the registry', () => {
  it('names exactly the eight device stores of this build (T-LS-0)', () => {
    expect(Object.keys(KNOWN_DEVICE_KEYS).sort()).toEqual(
      [
        INTENTS_STORAGE_KEY,
        ACTION_INTENTS_STORAGE_KEY,
        FINDING_INTENTS_STORAGE_KEY,
        SCOPE_INTENTS_STORAGE_KEY,
        SCOPE_CHANGE_INTENTS_STORAGE_KEY,
        PART_INTENTS_STORAGE_KEY,
        TASK_INTENTS_STORAGE_KEY,
        OFFLINE_QUEUE_STORAGE_KEY,
      ].sort(),
    );
    for (const key of Object.keys(KNOWN_DEVICE_KEYS)) {
      expect(key, key).toMatch(/^fixora\.technician\.[a-z-]+\.v1$/);
    }
  });
});

describe('checkLocalState', () => {
  it('keeps every compatible record untouched and reports nothing: compatible drafts are preserved (T-LS-1)', () => {
    const initial = {
      [OFFLINE_QUEUE_STORAGE_KEY]: queue([op(1), op(2)]),
      [FINDING_INTENTS_STORAGE_KEY]: intents(),
      [ACTION_INTENTS_STORAGE_KEY]: intents(),
      [SCOPE_INTENTS_STORAGE_KEY]: '',
      'fixora.destination': 'x',
      'another.app': 'y',
    };
    const storage = new MemoryStorage(initial);
    const { outcome, reports } = run(storage);
    expect(outcome).toEqual(NOTHING_REJECTED);
    expect(hasRejection(outcome)).toBe(false);
    expect(reports).toEqual([]);
    expect(Object.fromEntries(storage.items)).toEqual(initial);
  });

  it('removes a known record of another version, or one that does not parse, and reports why (T-LS-2)', () => {
    const storage = new MemoryStorage({
      [FINDING_INTENTS_STORAGE_KEY]: intents(2),
      [PART_INTENTS_STORAGE_KEY]: '{not json',
      [SCOPE_INTENTS_STORAGE_KEY]: JSON.stringify({ version: 1 }),
      [OFFLINE_QUEUE_STORAGE_KEY]: queue([op(1)], 7),
      [ACTION_INTENTS_STORAGE_KEY]: intents(),
    });
    const { outcome, reports } = run(storage);
    expect(outcome).toEqual({ recordsRemoved: 4, changesRemoved: 0 });
    expect(reports.sort()).toEqual([
      'malformed',
      'malformed',
      'unknown_version',
      'unknown_version',
    ]);
    expect([...storage.items.keys()]).toEqual([ACTION_INTENTS_STORAGE_KEY]);
  });

  it('removes from the queue only the entries this build cannot send, keeps the others exactly, and counts them (T-LS-3)', () => {
    const kept = [op(1), op(3)];
    const storage = new MemoryStorage({
      [OFFLINE_QUEUE_STORAGE_KEY]: queue([
        op(1),
        // FIX-TECH-016 Part 3 or 4 types, or a later operation version: never read as ours
        op(2, { operation_type: 'service.add_completion_evidence_metadata' }),
        op(3),
        op(4, { operation_version: 2 }),
        op(5, { payload: { description: 'no version' } }),
        // a duplicate key: the queue reads one
        op(1),
      ]),
    });
    const { outcome, reports } = run(storage);
    expect(outcome).toEqual({ recordsRemoved: 0, changesRemoved: 4 });
    expect(reports).toEqual(['unreadable_operation']);
    expect(storage.getItem(OFFLINE_QUEUE_STORAGE_KEY)).toBe(queue(kept));
    // the queue itself reads exactly the kept entries
    expect(
      createOfflineQueue(storage)
        .list(OWNER)
        .map((each) => each.operation_id),
    ).toEqual(kept.map((each) => each.operation_id));
  });

  it('removes every unknown key under the app prefix, whatever it holds, and leaves other keys alone (T-LS-4)', () => {
    const storage = new MemoryStorage({
      'fixora.technician.offline-queue.v2': queue([op(1)], 2),
      'fixora.technician.evidence-photos.v1': '{"version":1,"photos":["..."]}',
      'fixora.technician.notes.v1': '[]',
      'fixora.homeowner.pwa': '{"v":1}',
      'fixora.destination': '/home',
    });
    const { outcome, reports } = run(storage);
    expect(outcome).toEqual({ recordsRemoved: 3, changesRemoved: 0 });
    expect(reports).toEqual(['unknown_key', 'unknown_key', 'unknown_key']);
    expect([...storage.items.keys()].sort()).toEqual([
      'fixora.destination',
      'fixora.homeowner.pwa',
    ]);
  });

  it('never throws: no storage, a storage that refuses, a reporter that throws (T-LS-5)', () => {
    expect(checkLocalState(undefined, () => undefined)).toEqual(NOTHING_REJECTED);
    const refusing: EnumerableStorage = {
      get length(): number {
        throw new Error('SecurityError');
      },
      key: () => null,
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    };
    expect(checkLocalState(refusing, () => undefined)).toEqual(NOTHING_REJECTED);
    const storage = new MemoryStorage({ 'fixora.technician.unknown': 'x' });
    expect(
      checkLocalState(storage, () => {
        throw new Error('sink down');
      }),
    ).toEqual({ recordsRemoved: 1, changesRemoved: 0 });
  });
});

describe('checkStoredQueue', () => {
  it('writes nothing when every entry is readable or nothing is stored', () => {
    const writes: string[] = [];
    const storage = {
      getItem: () => queue([op(1)]),
      setItem: (key: string) => writes.push(key),
      removeItem: (key: string) => writes.push(`-${key}`),
    };
    expect(checkStoredQueue(storage)).toEqual({ kind: 'compatible' });
    expect(checkStoredQueue({ ...storage, getItem: () => null })).toEqual({ kind: 'compatible' });
    expect(checkStoredQueue(undefined)).toEqual({ kind: 'compatible' });
    expect(writes).toEqual([]);
  });
});

describe('the notice', () => {
  it('shows until acknowledged, then nothing; acknowledging twice is harmless (T-LS-6)', () => {
    const notice = createLocalStateNotice({ recordsRemoved: 1, changesRemoved: 2 });
    let changes = 0;
    notice.subscribe(() => {
      changes += 1;
    });
    expect(hasRejection(notice.getSnapshot())).toBe(true);
    notice.acknowledge();
    notice.acknowledge();
    expect(notice.getSnapshot()).toEqual(NOTHING_REJECTED);
    expect(changes).toBe(1);
  });
});
