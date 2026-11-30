import type { Database, Transaction } from '@fixora/platform-database';
import type { JobRunContext } from '@fixora/platform-scheduler';
import { beforeAll, describe, expect, test } from 'vitest';

import type {
  PolicyWindowReadRepository,
  WindowClosedVersionRef,
} from '../../domain/aggregates/policy-version-read-repository.js';
import { createDeclaredPolicies } from '../../domain/value-objects/declared-policies.js';
import { observed, repositoryOutbox } from './operations.test-support.js';
import {
  POLICY_EFFECTIVE_DATE_BATCH,
  POLICY_EFFECTIVE_DATE_FAILURE_MESSAGE,
  POLICY_EFFECTIVE_DATE_JOB_NAME,
  POLICY_EFFECTIVE_DATE_RUN_MESSAGE,
  createPolicyEffectiveDateJob,
} from './policy-effective-date-activation.js';

/*
 * FIX-RISK-004 D8 (unit): the job's construction checks, its stop between versions, its
 * classification of a failure (rolled back, logged with the version id, counted, the run goes
 * on) and its counts-only summary, over a fake database and fake reads. The real retirement, the
 * race with a command and the dispatch run against PostgreSQL in
 * `policy-effective-date-activation.integration.test.ts`.
 */

const SETTINGS = { intervalMs: 300_000, runBoundMs: 60_000 };
const declared = createDeclaredPolicies([]);

/** A database whose transactions hand the callback a transaction every query of which fails. */
function failingDatabase(): { readonly database: Pick<Database, 'transaction'>; count(): number } {
  let transactions = 0;
  const tx: Transaction = {
    query: () => Promise.reject(new Error('fixture: no database')),
  };
  return {
    database: {
      transaction: <T>(fn: (tx: Transaction) => Promise<T>) => {
        transactions += 1;
        return fn(tx);
      },
    },
    count: () => transactions,
  };
}

function refs(count: number): WindowClosedVersionRef[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
    version: 4,
    effectiveTo: new Date('2026-11-01T00:00:00.000Z'),
  }));
}

function fakeReads(due: readonly WindowClosedVersionRef[], remaining = 0) {
  const calls: { at: Date; limit?: number }[] = [];
  const reads: PolicyWindowReadRepository = {
    listWindowClosed: (_tx, at, limit) => {
      calls.push({ at, limit });
      return Promise.resolve(due);
    },
    countWindowClosed: (_tx, at) => {
      calls.push({ at });
      return Promise.resolve(remaining);
    },
  };
  return { reads, calls };
}

function context(overrides: Partial<JobRunContext> = {}): JobRunContext {
  return {
    signal: new AbortController().signal,
    correlationId: '7c1d3e5f-2a4b-4c6d-8e0f-000000009001',
    runBoundMs: SETTINGS.runBoundMs,
    boundReached: () => false,
    ...overrides,
  };
}

function job(
  database: Pick<Database, 'transaction'>,
  reads: PolicyWindowReadRepository,
  seen = observed(),
) {
  return createPolicyEffectiveDateJob({
    database,
    outbox: repositoryOutbox(),
    declared,
    logger: seen.logger,
    telemetry: seen.telemetry,
    settings: SETTINGS,
    clock: () => new Date('2026-11-02T00:00:00.000Z'),
    reads,
  });
}

describe('FIX-RISK-004 D8: the policy effective-date job (unit)', () => {
  // The repository's event contracts are read and compiled once, on the first outbox built: done
  // here, under the hook limit, so no test pays for it (train 2026-12-01: the first test timed out
  // at the 5-second test limit under load, nearly all of it this one-time load)
  beforeAll(() => {
    repositoryOutbox();
  });

  test('is a scheduled job named policy-effective-date-activation with the configured interval and bound', () => {
    const scheduled = job(failingDatabase().database, fakeReads([]).reads);
    expect(scheduled.name).toBe(POLICY_EFFECTIVE_DATE_JOB_NAME);
    expect(scheduled.name).toBe('policy-effective-date-activation');
    expect(scheduled.intervalMs).toBe(300_000);
    expect(scheduled.runBoundMs).toBe(60_000);
    expect(Object.isFrozen(scheduled)).toBe(true);
  });

  test.each([
    ['no outbox', { outbox: undefined }],
    ['no database', { database: undefined }],
    ['a run bound equal to the interval', { settings: { intervalMs: 60_000, runBoundMs: 60_000 } }],
    ['a zero interval', { settings: { intervalMs: 0, runBoundMs: 0 } }],
    ['a clock that is not a function', { clock: 'now' }],
    ['an undeclared set', { declared: [] }],
  ])('refuses %s at construction with a TypeError', (_case, override) => {
    const seen = observed();
    expect(() =>
      createPolicyEffectiveDateJob({
        database: failingDatabase().database,
        outbox: repositoryOutbox(),
        declared,
        logger: seen.logger,
        telemetry: seen.telemetry,
        settings: SETTINGS,
        ...override,
      } as never),
    ).toThrow(TypeError);
  });

  test('an aborted signal before the run reads nothing and records interrupted', async () => {
    const fake = failingDatabase();
    const controller = new AbortController();
    controller.abort();
    const result = await job(fake.database, fakeReads(refs(2)).reads).run(
      context({ signal: controller.signal }),
    );
    expect(result).toEqual({
      outcome: 'interrupted',
      summary: { selected: 0, retired: 0, skipped: 0, failed: 0, limited: false },
    });
    expect(fake.count()).toBe(0);
  });

  test('selects at most the batch with the clock read once, and an empty selection succeeds', async () => {
    const { reads, calls } = fakeReads([]);
    const result = await job(failingDatabase().database, reads).run(context());
    expect(result).toEqual({
      outcome: 'succeeded',
      summary: { selected: 0, retired: 0, skipped: 0, failed: 0, limited: false },
    });
    expect(calls).toEqual([
      { at: new Date('2026-11-02T00:00:00.000Z'), limit: POLICY_EFFECTIVE_DATE_BATCH },
      { at: new Date('2026-11-02T00:00:00.000Z') },
    ]);
  });

  test('a version that fails is logged at error with its id and counted; the run goes on and reports failed', async () => {
    const seen = observed();
    const due = refs(2);
    const result = await job(failingDatabase().database, fakeReads(due, 2).reads, seen).run(
      context(),
    );
    expect(result).toEqual({
      outcome: 'failed',
      summary: { selected: 2, retired: 0, skipped: 0, failed: 2, limited: false },
    });
    const failures = seen.sink.records.filter(
      (record) => record.message === POLICY_EFFECTIVE_DATE_FAILURE_MESSAGE,
    );
    expect(failures.map((record) => [record.level, record.policy_version_id])).toEqual(
      due.map((ref) => ['error', ref.id]),
    );
    expect(failures[0]).toMatchObject({ consecutive_failures: 1, error_code: 'Error' });
    expect(seen.counts('trust_risk.policy_effective_date.failed')).toEqual([
      'error_code=Error',
      'error_code=Error',
    ]);
    expect(
      seen.records.some(
        (record) =>
          record.kind === 'metric' &&
          record.name === 'trust_risk.policy_version.window_closed_active',
      ),
    ).toBe(true);
    const line = seen.sink.records.find(
      (record) => record.message === POLICY_EFFECTIVE_DATE_RUN_MESSAGE,
    );
    expect(line).toMatchObject({ outcome: 'failed', selected: 2, failed: 2 });
  });

  test('a second failing run of the same version counts its consecutive failures', async () => {
    const seen = observed();
    const scheduled = job(failingDatabase().database, fakeReads(refs(1)).reads, seen);
    await scheduled.run(context());
    await scheduled.run(context());
    const failures = seen.sink.records.filter(
      (record) => record.message === POLICY_EFFECTIVE_DATE_FAILURE_MESSAGE,
    );
    expect(failures.map((record) => record.consecutive_failures)).toEqual([1, 2]);
  });

  test('the run bound stops it between versions and records interrupted', async () => {
    let checks = 0;
    const result = await job(failingDatabase().database, fakeReads(refs(3)).reads).run(
      context({ boundReached: () => (checks += 1) > 2 }),
    );
    expect(result.outcome).toBe('interrupted');
    expect(result.summary).toMatchObject({ selected: 3, failed: 1 });
  });

  test('a full selection is limited, so the next run continues', async () => {
    const result = await job(
      failingDatabase().database,
      fakeReads(refs(POLICY_EFFECTIVE_DATE_BATCH)).reads,
    ).run(context());
    expect(result.summary).toMatchObject({ limited: true });
  });
});
