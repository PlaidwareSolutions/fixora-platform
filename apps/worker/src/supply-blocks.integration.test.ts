import { randomUUID } from 'node:crypto';

import {
  createEligibilityBlockStateReader,
  createDeclaredPolicies,
} from '@fixora/domain-trust-risk';
import { createTrustRiskApplication } from '@fixora/domain-trust-risk/application';
import { SecretValue } from '@fixora/platform-config';
import { type Database, type Transaction, createDatabase } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import {
  NOOP_TELEMETRY,
  createLogger,
  createMemorySink,
  runWithContext,
} from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { createEligibilityBlockPort } from './supply-blocks.js';

/**
 * FIX-RISK-010 review M-1 (ADR-0011 P1 and the Verification line "every port contract test runs
 * with a decision pool of one connection"): the worker's Supply recalculation evaluates inside a
 * transaction of its main pool and calls the block port while holding it, so the block reader must
 * run on a pool of its own. With a decision pool of ONE connection the port answers while the
 * caller holds a main-pool transaction; a reader wrongly built on the caller's own saturated pool
 * answers UNKNOWN within its acquire bound (never CLEAR, never a hang), which is the failure the
 * decision pool exists to prevent.
 */

const IDENTITY = {
  service_name: 'fixora-worker',
  service_version: 'test',
  environment: 'development' as const,
};

function databaseUrl(): string {
  const value = process.env.DATABASE_URL;
  if (value === undefined || value === '') throw new Error('DATABASE_URL must be set');
  return value;
}

describe('FIX-RISK-010 the worker block port on a decision pool of one connection', () => {
  const logger = createLogger({ identity: IDENTITY, sink: createMemorySink(), level: 'debug' });
  const open = (pool?: { max: number; acquireTimeoutMs: number }) =>
    createDatabase({
      lockWaitMs: 'none',
      config: { DATABASE_URL: new SecretValue(databaseUrl()) },
      logger,
      ...(pool === undefined ? {} : { pool }),
    });
  let main: Database | undefined;
  let decision: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const m = (): Database => {
    if (main === undefined) throw new Error('not initialised');
    return main;
  };
  const d = (): Database => {
    if (decision === undefined) throw new Error('not initialised');
    return decision;
  };

  beforeAll(async () => {
    main = open();
    decision = open({ max: 1, acquireTimeoutMs: 1000 });
    admin = createDatabaseTestAdmin(main, {
      applyBundledMigrations: true,
      tables: BUNDLED_MIGRATION_TABLES,
      functions: BUNDLED_MIGRATION_FUNCTIONS,
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await decision?.close();
      await main?.close();
    }
  });

  test('answers CLEAR then BLOCKED while the caller holds a main-pool transaction', async () => {
    const repositoryRoot = findRepositoryRoot(process.cwd());
    if (repositoryRoot === undefined) throw new Error('no repository root');
    const trustRisk = createTrustRiskApplication({
      database: m(),
      declared: createDeclaredPolicies([]),
      logger,
      telemetry: NOOP_TELEMETRY,
      outbox: createOutbox({ contracts: loadEventContracts({ repositoryRoot }) }),
    });
    const port = createEligibilityBlockPort(
      createEligibilityBlockStateReader({ database: d(), logger }),
    );
    const ref = { technicianId: randomUUID(), contractorId: randomUUID() };
    const heldCall = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
      m().transaction(async (tx) => {
        await tx.query('SELECT 1');
        return work(tx);
      });
    expect(await heldCall(() => port.blockStateOf(ref))).toBe('CLEAR');
    await runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      m().transaction((tx) =>
        trustRisk.commands.createEligibilityBlock(tx, {
          subject: { type: 'technician', id: ref.technicianId },
          reasonCode: 'MANUAL_STAFF_BLOCK',
          // FIX-RISK-014 D-3: a person's block records a reason
          reason: 'Blocked by staff for this test',
          operationId: randomUUID(),
          actor: { type: 'user', id: '0b8f2c3e-5d1a-4f6b-9c7d-2e4a6b8c0d1e' },
        }),
      ),
    );
    expect(await heldCall(() => port.blockStateOf(ref))).toBe('BLOCKED');
  });

  test('a reader built on the caller’s own saturated pool answers UNKNOWN within the bound, never CLEAR', async () => {
    const own = open({ max: 1, acquireTimeoutMs: 300 });
    try {
      const port = createEligibilityBlockPort(
        createEligibilityBlockStateReader({ database: own, logger }),
      );
      const ref = { technicianId: randomUUID(), contractorId: randomUUID() };
      const started = Date.now();
      const answer = await own.transaction(async (tx) => {
        await tx.query('SELECT 1');
        return port.blockStateOf(ref);
      });
      expect(answer).toBe('UNKNOWN');
      expect(Date.now() - started).toBeLessThan(5000);
    } finally {
      await own.close();
    }
  });
});
