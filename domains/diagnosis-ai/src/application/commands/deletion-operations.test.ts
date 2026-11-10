import { randomUUID } from 'node:crypto';

import { createRecordingTransaction } from '@fixora/platform-outbox/testing';
import {
  SYSTEM_ACTORS,
  findRepositoryRoot,
  loadEventContracts,
  systemActorId,
} from '@fixora/platform-events';
import { runWithContext } from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';
import { createMemoryObjectStore } from '@fixora/platform-storage/testing';
import { describe, expect, test } from 'vitest';

import type {
  DeletionIntent,
  DeletionRepository,
} from '../../infrastructure/repositories/deletion-repository.js';
import { createDeletionConsumers } from './deletion-consumers.js';
import { deletionCompletedEvent, deletionRequestedEvent } from './deletion-events.js';
import {
  applyVeto,
  recordAccountDeletionIntents,
  recordMediaConsentWithdrawal,
  recordRetentionIntents,
  reopenIntent,
  runHardDeletePass,
} from './deletion-operations.js';
import { createDiagnosisRawMediaRetention } from './deletion-retention.js';

/**
 * FIX-DIAG-008 on doubles (ADR-0017): the refusals before any statement, the events against the real
 * registered contracts, and the hard-delete pass's fail-closed branches. The behaviour on a real
 * database is the repository suite here and `apps/worker/src/deletion-protocol.integration.test.ts`.
 */
const actor = (key: string) => ({ type: 'system' as const, id: systemActorId(key, SYSTEM_ACTORS) });
const USER = '3a1b2c3d-4e5f-4a6b-8c9d-000000008002';
const NOW = new Date('2027-01-01T12:00:00Z');
const contracts = loadEventContracts({ repositoryRoot: findRepositoryRoot(process.cwd()) ?? '' });
const outbox = createOutbox({ contracts });

function intent(change: Partial<DeletionIntent> = {}): DeletionIntent {
  return {
    id: randomUUID(),
    userId: USER,
    scope: 'MEDIA_ASSET',
    mediaAssetId: randomUUID(),
    reason: 'RETENTION_EXPIRY',
    generation: 1,
    state: 'CLEARED',
    requestedAt: new Date(NOW.getTime() - 48 * 3_600_000),
    windowEndsAt: new Date(NOW.getTime() - 3_600_000),
    version: 2,
    ...change,
  };
}

function repository(overrides: Partial<DeletionRepository> = {}) {
  const calls: string[] = [];
  const spy = <K extends keyof DeletionRepository>(name: K, result: unknown) =>
    (() => {
      calls.push(name);
      return Promise.resolve(result);
    }) as unknown as DeletionRepository[K];
  const base: DeletionRepository = {
    recordRetentionIntents: spy('recordRetentionIntents', []),
    oldestExpiredClosedAt: spy('oldestExpiredClosedAt', null),
    recordAccountDeletionIntents: spy('recordAccountDeletionIntents', []),
    findIntent: spy('findIntent', undefined),
    applyClearance: spy('applyClearance', undefined),
    applyVeto: spy('applyVeto', undefined),
    reopen: spy('reopen', undefined),
    listDue: spy('listDue', []),
    findAsset: spy('findAsset', {
      id: randomUUID(),
      bucket: 'b',
      objectKey: 'diagnostics/c/original/a',
    }),
    markIntentDeleted: spy('markIntentDeleted', undefined),
    markAssetDeleted: spy('markAssetDeleted', undefined),
    deletePersonalData: spy('deletePersonalData', {}),
    recordMediaUseBlock: spy('recordMediaUseBlock', true),
    isMediaUseBlocked: spy('isMediaUseBlocked', false),
    countByState: spy('countByState', {}),
    ...overrides,
  };
  return { repo: base, calls };
}

const tx = createRecordingTransaction({ rowCount: 1 }).tx;
const database = { transaction: <T>(work: (t: typeof tx) => Promise<T>) => work(tx) };

describe('the Diagnosis deletion operations refuse the wrong actor before any statement', () => {
  const { repo, calls } = repository();
  const deps = { outbox, repository: repo };

  test('every operation names its own registered system actor', async () => {
    const wrong = actor('diagnosis.ai-worker');
    const input = { cutoff: NOW, batchSize: 1, requestedAt: NOW };
    await expect(recordRetentionIntents(deps, tx, { ...input, actor: wrong })).rejects.toThrow(
      TypeError,
    );
    await expect(
      recordRetentionIntents(deps, tx, { ...input, actor: actor('diagnosis.hard-delete') }),
    ).rejects.toThrow(TypeError);
    await expect(
      recordAccountDeletionIntents(deps, tx, { actor: wrong, userId: USER, requestedAt: NOW }),
    ).rejects.toThrow(TypeError);
    await expect(
      recordMediaConsentWithdrawal(deps, tx, {
        actor: wrong,
        userId: USER,
        consentType: 'media_capture',
        effectiveAt: NOW,
      }),
    ).rejects.toThrow(TypeError);
    await expect(
      runHardDeletePass(
        { ...deps, database },
        {
          actor: actor('retention-expiry'),
          store: createMemoryObjectStore(),
          storageTimeoutMs: 1000,
          batchSize: 1,
        },
      ),
    ).rejects.toThrow(TypeError);
    expect(calls).toEqual([]);
  });

  test('inputs are checked: a user that is not a uuid, an invalid instant, a zero batch', async () => {
    const retention = actor('retention-expiry');
    await expect(
      recordRetentionIntents(deps, tx, {
        actor: retention,
        cutoff: new Date('x'),
        batchSize: 1,
        requestedAt: NOW,
      }),
    ).rejects.toThrow(TypeError);
    await expect(
      recordRetentionIntents(deps, tx, {
        actor: retention,
        cutoff: NOW,
        batchSize: 0,
        requestedAt: NOW,
      }),
    ).rejects.toThrow(TypeError);
    await expect(
      recordAccountDeletionIntents(deps, tx, {
        actor: actor('diagnosis.user-deletion-due'),
        userId: 'nobody',
        requestedAt: NOW,
      }),
    ).rejects.toThrow(TypeError);
    expect(calls).toEqual([]);
  });

  test('the retention operation is phase 1 only: it never touches an object or a person row', async () => {
    const operation = createDiagnosisRawMediaRetention(deps);
    await expect(
      operation.expire(tx, {
        actor: actor('diagnosis.hard-delete'),
        asOf: NOW,
        cutoff: NOW,
        batchSize: 1,
      }),
    ).rejects.toThrow(TypeError);
    await expect(
      operation.expire(tx, {
        actor: actor('retention-expiry'),
        asOf: new Date(NOW.getTime() - 1),
        cutoff: NOW,
        batchSize: 1,
      }),
    ).rejects.toThrow(TypeError);
    expect(calls).toEqual([]);
  });

  test('a consent type that is not a media consent is skipped', async () => {
    expect(
      await recordMediaConsentWithdrawal(deps, tx, {
        actor: actor('diagnosis.consent-withdrawn'),
        userId: USER,
        consentType: 'marketing',
        effectiveAt: NOW,
      }),
    ).toBe('skipped');
    expect(calls).toEqual([]);
  });
});

describe('the deletion events pass the real registered contracts', () => {
  const append = async (event: ReturnType<typeof deletionRequestedEvent>) => {
    const recording = createRecordingTransaction({ rowCount: 1 });
    const stored = await runWithContext(
      { correlation_id: randomUUID(), request_id: randomUUID() },
      () => outbox.append(recording.tx, event),
    );
    expect(recording.calls).toHaveLength(1);
    return stored;
  };

  test('the requested event carries the intent, the generation, closed values and the user, never a key', async () => {
    const open = intent({ state: 'REQUESTED', windowEndsAt: null });
    const stored = await append(deletionRequestedEvent(actor('retention-expiry'), open));
    expect(stored.aggregate_type).toBe('DeletionIntent');
    expect(stored.metadata.producer).toBe('diagnosis-ai');
    expect(stored.payload).toEqual({
      intent_id: open.id,
      generation: 1,
      user_id: USER,
      scope: 'MEDIA_ASSET',
      reason: 'RETENTION_EXPIRY',
      requested_at: open.requestedAt.toISOString(),
    });
    expect(() =>
      deletionRequestedEvent(actor('retention-expiry'), intent({ userId: null })),
    ).toThrow(TypeError);
  });

  test('the completed event carries no person and no key', async () => {
    const done = intent({ state: 'DELETED', userId: null });
    const stored = await append(deletionCompletedEvent(actor('diagnosis.hard-delete'), done, NOW));
    expect(JSON.stringify(stored.payload)).not.toContain(USER);
    expect(Object.keys(stored.payload).sort()).toEqual([
      'deleted_at',
      'generation',
      'intent_id',
      'reason',
      'scope',
    ]);
  });
});

describe('the hard-delete pass fails closed', () => {
  const run = (repo: DeletionRepository, store = createMemoryObjectStore(), clock = NOW) =>
    runHardDeletePass(
      { outbox, repository: repo, database, clock: () => clock },
      { actor: actor('diagnosis.hard-delete'), store, storageTimeoutMs: 1000, batchSize: 10 },
    );
  const deleted = (store: ReturnType<typeof createMemoryObjectStore>) => store.deleted();

  test('an intent that is not CLEARED under the lock (a veto arrived) is left alone, with no storage call', async () => {
    const store = createMemoryObjectStore();
    const mine = intent({ state: 'VETOED' });
    const { repo, calls } = repository({
      listDue: () => Promise.resolve([mine.id]),
      findIntent: () => Promise.resolve(mine),
    });
    expect(await run(repo, store)).toEqual({ examined: 1, deleted: 0, retained: 1 });
    expect(deleted(store)).toEqual([]);
    expect(calls).not.toContain('markIntentDeleted');
  });

  test('an intent whose window has not ended on the clock is left alone', async () => {
    const store = createMemoryObjectStore();
    const mine = intent({ windowEndsAt: new Date(NOW.getTime() + 1) });
    const { repo } = repository({
      listDue: () => Promise.resolve([mine.id]),
      findIntent: () => Promise.resolve(mine),
    });
    expect(await run(repo, store)).toMatchObject({ deleted: 0, retained: 1 });
    expect(deleted(store)).toEqual([]);
    // a cleared intent without a window is never deleted either
    const noWindow = intent({ windowEndsAt: null });
    const second = repository({
      listDue: () => Promise.resolve([noWindow.id]),
      findIntent: () => Promise.resolve(noWindow),
    });
    expect(await run(second.repo, store)).toMatchObject({ deleted: 0 });
  });

  test('a failed storage call leaves the row unmarked and the intent for the next pass', async () => {
    const store = createMemoryObjectStore();
    store.failDeletes(new Error('storage down'));
    const mine = intent();
    const { repo, calls } = repository({
      listDue: () => Promise.resolve([mine.id]),
      findIntent: () => Promise.resolve(mine),
    });
    expect(await run(repo, store)).toEqual({ examined: 1, deleted: 0, retained: 1 });
    expect(calls).not.toContain('markAssetDeleted');
    expect(calls).not.toContain('markIntentDeleted');
  });

  test('an asset in another bucket than the store is never deleted or marked: a misconfigured store would answer "absent" for an object it never held', async () => {
    const store = createMemoryObjectStore({ bucket: 'some-other-bucket' });
    const mine = intent();
    const { repo, calls } = repository({
      listDue: () => Promise.resolve([mine.id]),
      findIntent: () => Promise.resolve(mine),
    });
    expect(await run(repo, store)).toEqual({ examined: 1, deleted: 0, retained: 1 });
    expect(deleted(store)).toEqual([]);
    expect(calls).not.toContain('markAssetDeleted');
    expect(calls).not.toContain('markIntentDeleted');
  });

  test('an aborted pass examines nothing further and a missing intent is retained', async () => {
    const controller = new AbortController();
    controller.abort();
    const mine = intent();
    const { repo, calls } = repository({
      listDue: () => Promise.resolve([mine.id]),
      findIntent: () => Promise.resolve(mine),
    });
    const summary = await runHardDeletePass(
      { outbox, repository: repo, database, clock: () => NOW },
      {
        actor: actor('diagnosis.hard-delete'),
        store: createMemoryObjectStore(),
        storageTimeoutMs: 1000,
        batchSize: 10,
        signal: controller.signal,
      },
    );
    expect(summary).toEqual({ examined: 1, deleted: 0, retained: 1 });
    expect(calls).not.toContain('findIntent');
    const gone = repository({
      listDue: () => Promise.resolve([mine.id]),
      findIntent: () => Promise.resolve(undefined),
    });
    expect(await run(gone.repo)).toMatchObject({ deleted: 0, retained: 1 });
  });
});

describe('the decision consumers', () => {
  const consumers = createDeletionConsumers({ outbox });
  const byName = (name: string) => {
    const found = consumers.find((consumer) => consumer.name === name);
    if (found === undefined) throw new Error(`no consumer ${name}`);
    return found;
  };

  test('five consumers, one per event, named <domain>.<handler>', () => {
    expect(consumers.map((consumer) => [consumer.name, consumer.eventType])).toEqual([
      ['diagnosis.user-deletion-due', 'fixora.customer_identity.user_deletion_due'],
      ['diagnosis.consent-withdrawn', 'fixora.customer_identity.consent_withdrawn'],
      ['diagnosis.deletion-cleared', 'fixora.trust_risk.trust_risk_deletion_cleared'],
      ['diagnosis.deletion-vetoed', 'fixora.trust_risk.trust_risk_deletion_vetoed'],
      ['diagnosis.deletion-reopened', 'fixora.trust_risk.trust_risk_deletion_reopened'],
    ]);
  });

  test('a decision for another domain is skipped without a statement; a malformed payload throws', async () => {
    const event = (payload: unknown) => ({ payload }) as never;
    const foreign = {
      intent_id: randomUUID(),
      generation: 1,
      source_domain: 'home-intelligence',
      decided_at: NOW.toISOString(),
      window_ends_at: NOW.toISOString(),
    };
    for (const name of [
      'diagnosis.deletion-cleared',
      'diagnosis.deletion-vetoed',
      'diagnosis.deletion-reopened',
    ]) {
      expect(await byName(name).handle(tx, event(foreign))).toBe('skipped');
      await expect(byName(name).handle(tx, event({ intent_id: 'x' }))).rejects.toThrow(TypeError);
      await expect(
        byName(name).handle(
          tx,
          event({ ...foreign, generation: 1.5, source_domain: 'diagnosis-ai' }),
        ),
      ).rejects.toThrow(TypeError);
    }
    await expect(
      byName('diagnosis.user-deletion-due').handle(tx, event({ user_id: 'x' })),
    ).rejects.toThrow(TypeError);
    await expect(
      byName('diagnosis.consent-withdrawn').handle(tx, event({ user_id: USER })),
    ).rejects.toThrow(TypeError);
  });

  test('a re-open that reaches the intent before its veto is a retryable refusal, never a silent skip; a replay is skipped', async () => {
    const same = intent({ state: 'REQUESTED', windowEndsAt: null });
    const early = repository({ findIntent: () => Promise.resolve(same) });
    const input = {
      actor: actor('diagnosis.deletion-reopened'),
      intentId: same.id,
      generation: 1,
      requestedAt: NOW,
    };
    const refusal = await reopenIntent({ outbox, repository: early.repo }, tx, input).catch(
      (e: unknown) => e,
    );
    expect(refusal).toMatchObject({ code: 'DIAGNOSIS_DELETION_OUT_OF_ORDER', retryable: true });
    const cleared = repository({ findIntent: () => Promise.resolve(intent({ state: 'CLEARED' })) });
    await expect(
      reopenIntent({ outbox, repository: cleared.repo }, tx, input),
    ).rejects.toMatchObject({
      code: 'DIAGNOSIS_DELETION_OUT_OF_ORDER',
    });
    // already re-opened (generation moved on), deleted or unknown: a replay, consumed
    for (const current of [
      intent({ state: 'REQUESTED', generation: 2 }),
      intent({ state: 'DELETED' }),
      undefined,
    ]) {
      const replay = repository({ findIntent: () => Promise.resolve(current) });
      expect(await reopenIntent({ outbox, repository: replay.repo }, tx, input)).toBe('skipped');
    }
  });

  test('a veto of the wrong generation is skipped by the repository answer', async () => {
    const { repo } = repository();
    expect(
      await applyVeto({ outbox, repository: repo }, tx, { intentId: randomUUID(), generation: 9 }),
    ).toBe('skipped');
  });
});
