import type { Database, Transaction } from '@fixora/platform-database';
import { SYSTEM_ACTORS, systemActorId } from '@fixora/platform-events';
import { NOOP_TELEMETRY, createLogger, createMemorySink } from '@fixora/platform-observability';
import type { Outbox } from '@fixora/platform-outbox';
import type { JobRunContext } from '@fixora/platform-scheduler';
import { describe, expect, test } from 'vitest';

import type {
  DeletionDecision,
  DeletionDecisionRepository,
} from '../../infrastructure/repositories/deletion-decision-repository.js';
import { DELETION_SWEEP_ACTOR_KEY } from './deletion-protocol.js';
import {
  DELETION_SWEEP_JOB_NAME,
  DELETION_SWEEP_REPORT_MESSAGE,
  DELETION_SWEEP_SETTINGS,
  createDeletionSweepJob,
} from './deletion-sweep-job.js';

/*
 * FIX-PROD-005: the scheduled form of the deletion sweep, over a stubbed store that commits only
 * when its transaction resolves. The rules of one batch are `deletion-protocol.test.ts`'s; here:
 * how many batches a run makes, what a stop and a failed hold read leave behind, and what it logs.
 * Against PostgreSQL: `apps/worker/src/identity-deletion.integration.test.ts`.
 */

const AT = new Date('2027-01-02T12:00:00.000Z');
const FULL = DELETION_SWEEP_SETTINGS.batchSize;
const userOf = (n: number): string => `0b8f2c3e-5d1a-4f6b-9c7d-${String(n).padStart(12, '0')}`;

const decision = (n: number, state: DeletionDecision['decision']): DeletionDecision =>
  ({
    id: `1c9a3d4f-6e2b-4a7c-8d8e-${String(n).padStart(12, '0')}`,
    intentId: `2d0b4e5a-7f3c-4b8d-9e9f-${String(n).padStart(12, '0')}`,
    generation: 1,
    sourceDomain: 'customer-identity',
    subjectUserId: userOf(n),
    decision: state,
    requestedAt: AT,
    windowEndsAt: AT,
    policyVersionId: '3e1c5f6b-8a4d-4c9e-8fa0-000000000001',
    decidedAt: null,
  }) as unknown as DeletionDecision;

interface Harness {
  readonly rows: Map<string, DeletionDecision>;
  readonly committed: { events: { actor_id: string; event_type: string }[]; batches: number };
}

function setup(
  rows: readonly DeletionDecision[],
  isHeld: (userId: string, reads: number) => Promise<boolean> = () => Promise.resolve(false),
) {
  const harness: Harness = {
    rows: new Map(rows.map((row) => [row.id, row])),
    committed: { events: [], batches: 0 },
  };
  const sink = createMemorySink();
  let draft = new Map(harness.rows);
  let events: Harness['committed']['events'] = [];
  let reads = 0;
  const database = {
    transaction: async (work: (tx: Transaction) => Promise<unknown>) => {
      draft = new Map(harness.rows);
      events = [];
      const answer = await work({} as Transaction);
      harness.rows.clear();
      for (const [id, row] of draft) harness.rows.set(id, row);
      harness.committed.events.push(...events);
      harness.committed.batches += 1;
      return answer;
    },
  } as unknown as Pick<Database, 'transaction'>;
  const of = (state: string, limit: number): readonly DeletionDecision[] =>
    [...draft.values()].filter((row) => row.decision === state).slice(0, limit);
  const decisions = {
    lockPendingDue: (_tx: Transaction, _at: Date, limit: number) =>
      Promise.resolve(of('PENDING', limit)),
    lockVetoed: (_tx: Transaction, limit: number) => Promise.resolve(of('VETOED', limit)),
    settle: (_tx: Transaction, input: { id: string; to: DeletionDecision['decision'] }) => {
      const row = draft.get(input.id);
      if (row === undefined) return Promise.resolve(undefined);
      const settled = { ...row, decision: input.to, decidedAt: AT };
      draft.set(input.id, settled);
      return Promise.resolve(settled);
    },
  } as unknown as DeletionDecisionRepository;
  const outbox = {
    append: (_tx: Transaction, event: { actor_id: string; event_type: string }) => {
      events.push(event);
      return Promise.resolve(undefined);
    },
  } as unknown as Outbox;
  const job = createDeletionSweepJob({
    database,
    outbox,
    logger: createLogger({
      identity: { service_name: 'fixora-worker', service_version: 't', environment: 'development' },
      sink,
    }),
    telemetry: NOOP_TELEMETRY,
    clock: () => AT,
    decisions,
    holds: {
      isHeld: (_tx, subject) => {
        reads += 1;
        return isHeld((subject as { id: string }).id, reads);
      },
    },
  });
  return { job, harness, sink };
}

function context(stopAfterChecks = Number.POSITIVE_INFINITY, aborted = false): JobRunContext {
  const controller = new AbortController();
  if (aborted) controller.abort();
  let checks = 0;
  return {
    signal: controller.signal,
    correlationId: '7c1d3e5f-2a4b-4c6d-8e0f-000000050005',
    runBoundMs: 1000,
    boundReached: () => ++checks > stopAfterChecks,
  };
}
const many = (count: number, state: DeletionDecision['decision'], from = 1) =>
  Array.from({ length: count }, (_, i) => decision(from + i, state));
const left = (harness: Harness, state: string): number =>
  [...harness.rows.values()].filter((row) => row.decision === state).length;

describe('FIX-PROD-005 the scheduled deletion sweep', () => {
  test('its cadence and batch are engineering constants; the veto window is no part of them', () => {
    expect(DELETION_SWEEP_JOB_NAME).toBe('trust-risk-deletion-sweep');
    expect(DELETION_SWEEP_SETTINGS).toEqual({
      intervalMs: 300_000,
      runBoundMs: 240_000,
      batchSize: 50,
    });
    const { job } = setup([]);
    expect(job).toMatchObject({
      name: DELETION_SWEEP_JOB_NAME,
      intervalMs: 300_000,
      runBoundMs: 240_000,
    });
  });

  test('nothing due: one read, a succeeded run and no line in the log', async () => {
    const { job, harness, sink } = setup([]);
    expect(await job.run(context())).toEqual({
      outcome: 'succeeded',
      summary: { cleared: 0, vetoed: 0, reopened: 0 },
    });
    expect(harness.committed).toEqual({ events: [], batches: 1 });
    expect(sink.records).toEqual([]);
  });

  test('clears the free, vetoes the held and re-opens the released, as the registered sweep actor', async () => {
    const { job, harness, sink } = setup(
      [decision(1, 'PENDING'), decision(2, 'PENDING'), decision(3, 'VETOED')],
      (user) => Promise.resolve(user === userOf(2)),
    );
    expect(await job.run(context())).toEqual({
      outcome: 'succeeded',
      summary: { cleared: 1, vetoed: 1, reopened: 1 },
    });
    expect(new Set(harness.committed.events.map((event) => event.actor_id))).toEqual(
      new Set([systemActorId(DELETION_SWEEP_ACTOR_KEY, SYSTEM_ACTORS)]),
    );
    const lines = sink.records.filter((r) => r.message === DELETION_SWEEP_REPORT_MESSAGE);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ cleared: 1, vetoed: 1, reopened: 1 });
    // counts only: neither a person nor an intent is in any line
    const text = JSON.stringify(sink.records);
    for (const row of harness.rows.values()) {
      expect(text).not.toContain(row.subjectUserId);
      expect(text).not.toContain(row.intentId);
    }
  });

  test.each([
    ['pending', 'PENDING', 'CLEARED'],
    ['released', 'VETOED', 'REOPENED'],
  ] as const)(
    'more %s decisions than one batch holds are all settled in one run',
    async (_name, from, to) => {
      const { job, harness } = setup(many(FULL * 2 + 1, from));
      expect((await job.run(context())).outcome).toBe('succeeded');
      expect(harness.committed.batches).toBe(3);
      expect(left(harness, from)).toBe(0);
      expect(left(harness, to)).toBe(FULL * 2 + 1);
    },
  );

  test('a full batch in which some are vetoed is still a full batch', async () => {
    const { job, harness } = setup(many(FULL + 1, 'PENDING'), (user) =>
      Promise.resolve(user === userOf(1)),
    );
    // the vetoed one is held, so the store's own query would not offer it again; the stub does
    const answer = await job.run(context(2));
    expect(left(harness, 'PENDING')).toBe(0);
    expect(answer.summary).toMatchObject({ cleared: FULL, vetoed: 1 });
  });

  test('FAIL CLOSED: a hold read that fails clears nothing of its batch and the run is failed', async () => {
    const { job, harness, sink } = setup(many(3, 'PENDING'), (_user, reads) =>
      reads === 3 ? Promise.reject(new Error('hold read unavailable')) : Promise.resolve(false),
    );
    const answer = await job.run(context());
    expect(answer.outcome).toBe('failed');
    expect(answer.summary).toMatchObject({ cleared: 0, vetoed: 0, reopened: 0 });
    expect(left(harness, 'PENDING')).toBe(3);
    expect(harness.committed).toEqual({ events: [], batches: 0 });
    expect(sink.records.filter((r) => r.level === 'warn')).toHaveLength(1);
    expect(JSON.stringify(sink.records)).not.toContain('hold read unavailable');
  });

  test('a failure in the second batch keeps the first and says how many it settled', async () => {
    const { job, harness } = setup(many(FULL + 5, 'PENDING'), (_user, reads) =>
      reads > FULL ? Promise.reject(new Error('gone')) : Promise.resolve(false),
    );
    expect(await job.run(context())).toMatchObject({
      outcome: 'failed',
      summary: { cleared: FULL },
    });
    expect(left(harness, 'CLEARED')).toBe(FULL);
    expect(left(harness, 'PENDING')).toBe(5);
  });

  test('a stop or a reached bound ends the run between batches, never inside one', async () => {
    const stopped = setup(many(3, 'PENDING'));
    expect((await stopped.job.run(context(undefined, true))).outcome).toBe('interrupted');
    expect(stopped.harness.committed.batches).toBe(0);

    const bound = setup(many(FULL * 2, 'PENDING'));
    expect(await bound.job.run(context(1))).toMatchObject({
      outcome: 'interrupted',
      summary: { cleared: FULL },
    });
    expect(left(bound.harness, 'PENDING')).toBe(FULL);
  });

  test('a composition without a database, an outbox or a logger is refused', () => {
    for (const key of ['database', 'outbox', 'logger']) {
      const whole: Record<string, unknown> = {
        database: { transaction: () => undefined },
        outbox: { append: () => undefined },
        logger: { info: () => undefined, warn: () => undefined },
        telemetry: NOOP_TELEMETRY,
      };
      whole[key] = undefined;
      expect(() => createDeletionSweepJob(whole as never), key).toThrow(TypeError);
    }
  });
});
