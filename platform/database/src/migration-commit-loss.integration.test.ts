import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { type AppError, isAppError } from '@fixora/platform-errors';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { databaseSection } from './config.js';
import { defaultMigrationsDirectory } from './migrations/files.js';
import { type MigrationRunMode, runMigrations } from './migrations/runner.js';
import { createPgDriver } from './pg-driver.js';
import {
  type CuttingProxy,
  type Verdict,
  createCuttingProxy,
} from './test-support/cutting-proxy.js';
import { type TestAdmin, createTestAdmin } from './test-support/pg-test-admin.js';

/**
 * G-DATA-002-1: `db:migrate` when the connection is cut during a `COMMIT`, against a real
 * PostgreSQL. The command cannot know whether the migration was applied, so it says so and never
 * says it was rolled back; the plan then tells the truth and a rerun finishes the work. Fails
 * closed without `DATABASE_URL`, under the same marker guard as its sibling suites.
 */
const BASELINE = '0001_approved-schema-baseline.sql';
const PROBE = 'data002_probe_seq';
const TWO = {
  name: '0002_probe-sequence.sql',
  content: `-- owner: platform\nCREATE SEQUENCE "platform"."${PROBE}";\n`,
};
const UNKNOWN = /outcome unknown.*db:migrate -- --plan/;

function testDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL;
  if (raw === undefined || raw === '') {
    throw new Error('DATABASE_URL must be set; the migration commit suite fails closed without it');
  }
  const outcome = databaseSection.fields.DATABASE_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`DATABASE_URL ${outcome.reason}`);
  return outcome.value;
}

describe('db:migrate when the reply to a COMMIT is lost', () => {
  let sink = createMemorySink();
  let admin: TestAdmin | undefined;
  let proxy: CuttingProxy | undefined;
  let directory = '';

  const must = <T>(value: T | undefined): T => {
    if (value === undefined) throw new Error('not initialised');
    return value;
  };
  const ledger = async (): Promise<number[] | null> =>
    (await must(admin).ledgerRows())?.map((row) => row.version) ?? null;

  /** One command: its own driver, as the command line makes one. */
  async function migrate(mode: MigrationRunMode = 'apply') {
    const driver = createPgDriver(must(proxy).url, () => undefined);
    try {
      return await runMigrations({
        driver,
        log: createLogger({
          identity: {
            service_name: 'fixora-api',
            service_version: 'test',
            environment: 'development',
          },
          sink,
        }),
        mode,
        directory,
      });
    } finally {
      await driver.end();
    }
  }
  async function failedMigrate(): Promise<AppError> {
    try {
      await migrate();
    } catch (error) {
      if (isAppError(error)) return error;
      throw error;
    }
    throw new Error('expected the run to fail');
  }
  /** Cuts at the nth COMMIT of the run; returns how many were sent. */
  function cutAtCommit(nth: number, verdict: Verdict): () => number {
    let commits = 0;
    must(proxy).onClient = (text) => {
      if (!text.includes('COMMIT')) return 'forward';
      commits += 1;
      return commits === nth ? verdict : 'forward';
    };
    return () => commits;
  }
  /** The lost session ends on the server a moment later, and frees the migration lock with it. */
  async function settled(): Promise<void> {
    must(proxy).onClient = () => 'forward';
    await new Promise((resolve) => setTimeout(resolve, 200));
  }

  const clean = async (): Promise<void> => {
    const a = must(admin);
    const state = await a.approvedSchemaState();
    if (state.has('platform')) await a.dropOwnedSequence('platform', PROBE);
    await a.dropProbeTables();
    await a.dropOwnedLedger();
    await a.dropOwned([...state.keys()]);
  };

  beforeAll(async () => {
    admin = createTestAdmin(testDatabaseUrl());
    directory = await mkdtemp(join(tmpdir(), 'fixora-commit-loss-'));
    await copyFile(join(defaultMigrationsDirectory(), BASELINE), join(directory, BASELINE));
    await writeFile(join(directory, TWO.name), TWO.content, 'utf8');
  });
  beforeEach(async () => {
    await clean();
    sink = createMemorySink();
    proxy = await createCuttingProxy(testDatabaseUrl());
  });
  afterEach(async () => {
    await proxy?.close();
    const present = [...(await must(admin).approvedSchemaState()).keys()];
    if (present.length > 0) await must(admin).markOwned(present);
  });
  afterAll(async () => {
    await clean();
    await admin?.end();
    await rm(directory, { recursive: true, force: true });
  });

  // on a fresh database the first COMMIT is the ledger's, the second 0001's, the third 0002's
  test.each([
    ['the ledger', 1, 'forward-then-cut-the-reply', [], [1, 2]],
    ['the ledger', 1, 'cut', null, [1, 2]],
    ['a migration', 3, 'forward-then-cut-the-reply', [1, 2], []],
    ['a migration', 3, 'cut', [1], [2]],
  ] as const)(
    'the COMMIT of %s (number %i, %s): outcome unknown, the plan shows the truth, a rerun finishes',
    async (what, nth, verdict, applied, pending) => {
      const commits = cutAtCommit(nth, verdict);
      const failure = await failedMigrate();
      await settled();

      expect(failure.code).toBe('DATABASE_COMMIT_UNKNOWN');
      expect(failure.retryable).toBe(false);
      expect(failure.details).toEqual(
        what === 'the ledger'
          ? { phase: 'ledger-bootstrap' }
          : { version: 2, name: 'probe-sequence' },
      );
      expect(commits()).toBe(nth); // never sent again
      const errors = sink.records.filter((record) => record.level === 'error');
      expect(errors).toHaveLength(1);
      expect(errors[0]?.message).toMatch(UNKNOWN);
      expect(errors[0]).toMatchObject({
        result: 'commit-unknown',
        error_code: 'DATABASE_COMMIT_UNKNOWN',
      });
      const text = JSON.stringify(sink.records);
      expect(text).not.toContain('rolled back');
      expect(text).not.toContain('CREATE SEQUENCE');

      expect(await ledger()).toEqual(applied);
      expect((await migrate('plan')).pending.map((item) => item.version)).toEqual(pending);
      expect((await migrate()).applied.map((item) => item.version)).toEqual(pending);
      expect(await ledger()).toEqual([1, 2]);
      expect(await must(admin).sequenceIncrement('platform', PROBE)).toBe(1);
    },
  );
});
