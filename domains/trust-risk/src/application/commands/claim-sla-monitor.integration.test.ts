import type { Database, Transaction } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { ClaimAggregate } from '../../domain/aggregates/claim.js';
import { claimRepository } from '../../infrastructure/repositories/claim-repository.js';
import {
  createDraft,
  registerPolicy,
} from '../../infrastructure/repositories/policy-fixtures.test-support.js';
import {
  connectTestDatabase,
  newId,
  recordingTransaction,
} from '../../infrastructure/repositories/risk.test-support.js';
import { CLAIM_SLA_REPORT_MESSAGE, createClaimSlaMonitorJob } from './claim-sla-monitor.js';

/**
 * FIX-RISK-009 decision D-12 against a real PostgreSQL: `ClaimSLAMonitor` reports the claims waiting
 * in each state with the age of the oldest, and changes nothing: its one transaction sends one
 * SELECT and no other statement, and every risk table holds the same rows after the run.
 */

const STAFF = { type: 'user' as const, id: '0b8f2c3e-5d1a-4f6b-9c7d-2e4a6b8c0d31' };
const identity = {
  service_name: 'fixora-worker',
  service_version: 't',
  environment: 'development',
} as const;

describe('FIX-RISK-009 ClaimSLAMonitor against a real PostgreSQL', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  let policyVersionId = '';
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };

  async function claimAt(status: ClaimAggregate['status']): Promise<ClaimAggregate> {
    let current = (
      await db().transaction((tx) =>
        claimRepository.open(tx, {
          workOrderId: newId(),
          serviceRequestId: newId(),
          incidentId: null,
          openedBy: STAFF,
          operationId: newId(),
        }),
      )
    ).claim;
    for (const next of [
      'EVIDENCE_GATHERING',
      'REVIEW',
      'DECISION',
      'REMEDIATION',
      'CLOSED',
    ] as const) {
      if (current.status === status) break;
      const from = current;
      const moved = await db().transaction((tx) =>
        claimRepository.advance(tx, {
          claimId: from.id,
          from: from.status,
          to: next,
          expectedVersion: from.version,
          outcome: next === 'DECISION' ? { code: 'TEST_OUTCOME_A', policyVersionId } : null,
          actor: STAFF,
          operationId: newId(),
        }),
      );
      if (moved === undefined) throw new Error('did not move');
      current = moved.claim;
    }
    return current;
  }

  const riskCounts = async (): Promise<Record<string, number>> => {
    const tables = (
      await db().transaction((tx) =>
        tx.query<{ name: string }>(
          "SELECT format('%I.%I', schemaname, tablename) AS name FROM pg_tables WHERE schemaname = 'risk' ORDER BY tablename",
        ),
      )
    ).rows.map((row) => row.name);
    const result: Record<string, number> = {};
    for (const table of tables) {
      const row = (
        await db().transaction((tx) =>
          tx.query<{ n: string }>(`SELECT count(*) AS n FROM ${table}`),
        )
      ).rows[0];
      result[table] = Number(row?.n ?? 0);
    }
    return result;
  };

  beforeAll(async () => {
    database = connectTestDatabase();
    admin = createDatabaseTestAdmin(database, {
      applyBundledMigrations: true,
      tables: BUNDLED_MIGRATION_TABLES,
      functions: BUNDLED_MIGRATION_FUNCTIONS,
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
    const definition = await registerPolicy(database);
    policyVersionId = (await createDraft(database, definition.id)).id;
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('reports the waiting claims per state and changes nothing', async () => {
    await claimAt('OPEN');
    await claimAt('OPEN');
    await claimAt('REVIEW');
    await claimAt('REMEDIATION');
    await claimAt('CLOSED');
    const before = await riskCounts();
    const statements: string[] = [];
    const sink = createMemorySink();
    const at = new Date(Date.now() + 3_600_000);
    const job = createClaimSlaMonitorJob({
      database: {
        transaction: <T>(work: (tx: Transaction) => Promise<T>) =>
          db().transaction((tx) => work(recordingTransaction(tx, statements))),
      } as Pick<Database, 'transaction'>,
      logger: createLogger({ identity, sink }),
      clock: () => at,
    });
    const result = await job.run({
      signal: new AbortController().signal,
      correlationId: newId(),
      runBoundMs: 1000,
      boundReached: () => false,
    });
    expect(result).toEqual({
      outcome: 'succeeded',
      summary: {
        reported: 5,
        waiting: 4,
        open: 2,
        evidence_gathering: 0,
        review: 1,
        decision: 0,
        remediation: 1,
      },
    });
    expect(statements).toHaveLength(1);
    expect(statements[0]).toMatch(/^SELECT /);
    expect(await riskCounts()).toEqual(before);
    const line = sink.records.find((record) => record.message === CLAIM_SLA_REPORT_MESSAGE);
    expect(line).toMatchObject({ open_count: 2, review_count: 1, remediation_count: 1 });
    expect(line?.open_oldest_age_seconds).toBeGreaterThanOrEqual(3600);
  });
});
