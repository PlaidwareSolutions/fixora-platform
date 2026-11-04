import { randomUUID } from 'node:crypto';

import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Database } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { unresolved } from '@fixora/platform-policy';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  STATE_SCOPE,
  declaredJobPolicies,
  inRequest,
  inUnitOfWork,
  newUser,
} from '../application/commands/application.integration.test-support.js';
import { observed, repositoryOutbox } from '../application/commands/operations.test-support.js';
import {
  appRejection,
  connectTestDatabase,
} from '../infrastructure/repositories/risk.test-support.js';
import { createTrustRiskApplication } from './application.js';

/**
 * The composition-root entry against a real PostgreSQL (FIX-RISK-005 decisions D1, D2, D10): the
 * commands answer the API responses; `GetPolicyVersion` returns the stored scope path and the
 * version's own values with a governed placeholder kept as itself, never an actor id, and an
 * unknown id is `POLICY_VERSION_NOT_FOUND`; the administrator hold read writes one audit row in its
 * own transaction with the subject reference and the answer's shape only.
 */
describe('FIX-RISK-005 Trust & Risk application entry', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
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
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  function application(declared = declaredJobPolicies().declared) {
    const seen = observed();
    return createTrustRiskApplication({
      database: db(),
      declared,
      logger: seen.logger,
      telemetry: seen.telemetry,
      outbox: repositoryOutbox(),
    });
  }

  test('construction refuses a missing database, outbox or options', () => {
    const seen = observed();
    const { declared } = declaredJobPolicies();
    const base = { declared, logger: seen.logger, telemetry: seen.telemetry };
    expect(() => createTrustRiskApplication(undefined as never)).toThrow(TypeError);
    expect(() =>
      createTrustRiskApplication({ ...base, outbox: repositoryOutbox() } as never),
    ).toThrow(TypeError);
    expect(() => createTrustRiskApplication({ ...base, database: db() } as never)).toThrow(
      TypeError,
    );
  });

  test('GetPolicyVersion returns the stored path and values, a placeholder as itself, no actor; an unknown id is not found', async () => {
    const { policies, declared } = declaredJobPolicies();
    const [policy] = policies;
    if (policy === undefined) throw new Error('no fixture policy');
    const app = application(declared);
    const created = await inRequest(db(), (tx) =>
      app.commands.createPolicyVersion(tx, {
        policyName: policy.name,
        scope: STATE_SCOPE,
        values: { limit: unresolved('FD-99') },
        effectiveFrom: null,
        effectiveTo: null,
        actor: { type: 'user', id: newUser().id },
      }),
    );
    expect(created).toMatchObject({
      policy_name: policy.name,
      policy_version: 'v1',
      state: 'DRAFT',
    });
    const read = await app.queries.getPolicyVersion(created.policy_version_id);
    expect(read).toMatchObject({
      policy_version_id: created.policy_version_id,
      scope: { geography: { country: 'US', state: 'US-TX' } },
      values: { limit: { kind: 'unresolved', decision: 'FD-99' } },
      approved_at: null,
    });
    expect(JSON.stringify(read)).not.toMatch(/created_by|approved_by|"actor"/);
    const missing = await appRejection(app.queries.getPolicyVersion(randomUUID()));
    expect(missing.code).toBe('POLICY_VERSION_NOT_FOUND');
  });

  test('the administrator hold read writes one audit row with the subject and the answer shape', async () => {
    const app = application();
    const reader = newUser();
    const subject = { type: 'property', id: randomUUID() };
    await inRequest(db(), (tx) =>
      app.commands.placeRetentionHold(tx, {
        subject,
        kind: 'claim',
        reason: 'A claim was opened on this property',
        actor: { type: 'user', id: newUser().id },
      }),
    );
    const answer = await inUnitOfWork(() =>
      app.queries.getRetentionHolds({ subject, actor: { type: 'user', id: reader.id } }),
    );
    expect(answer).toMatchObject({ held: true, holds: [{ kind: 'claim', version: 1 }] });
    const rows = await readAuditEvents(db(), { actorId: reader.id });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      action: 'retention-hold.read',
      resource_type: 'property',
      resource_id: subject.id,
      reason: null,
      after_summary: { held: true, count: 1 },
    });
  });
});
