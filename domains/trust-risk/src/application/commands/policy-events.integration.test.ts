import { randomUUID } from 'node:crypto';

import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Database } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import type { Outbox } from '@fixora/platform-outbox';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { policyVersionReadRepository } from '../../infrastructure/repositories/policy-version-read-repository.js';
import {
  appRejection,
  connectTestDatabase,
} from '../../infrastructure/repositories/risk.test-support.js';
import {
  REASON,
  STATE_SCOPE,
  auditReads,
  declaredJobPolicies,
  inRequest,
  newUser,
  requestIds,
  walk,
} from './application.integration.test-support.js';
import { observed, operations, repositoryOutbox } from './operations.test-support.js';

/**
 * FIX-RISK-004 AC-02 to AC-05 against a real PostgreSQL (decisions D1 to D4): `ActivatePolicyVersion`
 * and `RetirePolicyVersion` write the state change, the audit row and their one canonical event in
 * one request-style transaction, through the real outbox over the repository's contracts. A throw
 * after the handler, a failing append and an invalid payload each leave none of the three; a
 * repeated transition is refused and leaves one row; an abandonment writes no event (D3). Rows are
 * read back through `@fixora/platform-outbox/testing` and `@fixora/platform-audit/testing`; each
 * test asserts only over its own versions.
 */

const { auditRowsFor } = auditReads(readAuditEvents);

/** An outbox whose append fails after the real one validated, or that alters the payload first. */
function faultyOutbox(mode: 'fail' | 'extra-field'): Outbox {
  const real = repositoryOutbox();
  return {
    append: (tx, input) => {
      if (mode === 'fail') return Promise.reject(new Error('fixture: the outbox insert failed'));
      return real.append(tx, { ...input, payload: { ...input.payload, values: { limit: 3 } } });
    },
  };
}

describe('FIX-RISK-004 policy version events against a real PostgreSQL', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const load = (id: string) => db().transaction((tx) => policyVersionReadRepository.load(tx, id));
  const rowsOf = (id: string) => readOutboxEvents(db(), { aggregateId: id });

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

  /** A fresh fixture policy and a version of it moved to `until` through the commands. */
  async function fixture(
    until: 'DRAFT' | 'APPROVED' | 'ACTIVE' = 'APPROVED',
    scope: unknown = STATE_SCOPE,
  ) {
    const { policies, declared } = declaredJobPolicies();
    const [policy] = policies;
    if (policy === undefined) throw new Error('no fixture policy');
    const version = await walk(db(), operations(observed(), { declared }), policy, {
      until,
      scope,
    });
    return { declared, policy, version };
  }

  describe('AC-02 and AC-05: ActivatePolicyVersion', () => {
    test('writes the state, one audit row and one POLICY_VERSION_ACTIVATED row with the unit of work correlation and the window', async () => {
      const market = randomUUID();
      const scope = { geography: { country: 'US', state: 'US-TX', market } };
      const { declared, version } = await fixture('APPROVED', scope);
      const actor = newUser();
      const ids = requestIds();
      const effectiveTo = new Date(Date.now() + 86_400_000);
      const active = await inRequest(
        db(),
        (tx) =>
          operations(observed(), { declared }).activate.handle(tx, {
            environment: 'development' as const,
            versionId: version.id,
            expectedVersion: version.version,
            reason: REASON,
            effectiveTo,
            actor,
          }),
        ids,
      );
      expect(active.state).toBe('ACTIVE');
      const audit = (await auditRowsFor(db(), version.id)).filter(
        (row) => row.action === 'policy-version.activate',
      );
      expect(audit).toHaveLength(1);
      const rows = await rowsOf(version.id);
      expect(rows).toHaveLength(1);
      const [row] = rows;
      expect(row).toMatchObject({
        event_type: 'fixora.trust_risk.policy_version_activated',
        event_version: 1,
        aggregate_type: 'PolicyVersion',
        aggregate_id: version.id,
        actor_type: 'user',
        actor_id: actor.id,
        market_id: market,
        correlation_id: ids.correlation_id,
        published_at: null,
      });
      expect(row?.payload_json).toEqual({
        policy_version_id: version.id,
        policy_name: version.policyName,
        policy_version: 'v1',
        scope: { country: 'US', state: 'US-TX', market, service_region: null },
        effective_from: active.effectiveFrom,
        effective_to: effectiveTo.toISOString(),
        closed_predecessor: null,
      });
      expect(row?.metadata_json).toEqual({
        producer: 'trust-risk',
        schema: 'fixora.trust_risk.policy_version_activated.v1',
      });
      expect(row?.occurred_at.toISOString()).toBe(active.effectiveFrom);
    });

    test('an activation that closes its predecessor names it in the payload', async () => {
      const { declared, policy, version } = await fixture('ACTIVE');
      const ops = operations(observed(), { declared });
      const successor = await walk(db(), ops, policy, { until: 'APPROVED' });
      const active = await inRequest(db(), (tx) =>
        ops.activate.handle(tx, {
          environment: 'development' as const,
          versionId: successor.id,
          expectedVersion: successor.version,
          reason: REASON,
          actor: newUser(),
        }),
      );
      const [row] = await rowsOf(successor.id);
      expect(row?.payload_json).toMatchObject({
        policy_version: 'v2',
        closed_predecessor: {
          policy_version_id: version.id,
          policy_version: 'v1',
          effective_to: active.effectiveFrom,
        },
      });
      // the predecessor stays ACTIVE with its window closed until the PE-16 job retires it
      expect(await load(version.id)).toMatchObject({ state: 'ACTIVE' });
      expect((await rowsOf(version.id)).map((r) => r.event_type)).toEqual([
        'fixora.trust_risk.policy_version_activated',
      ]);
    });

    test('a throw after the handler in the same transaction leaves no state change, audit row or event', async () => {
      const { declared, version } = await fixture();
      const failure = new Error('fixture: the request failed after the command');
      await expect(
        inRequest(db(), async (tx) => {
          await operations(observed(), { declared }).activate.handle(tx, {
            environment: 'development' as const,
            versionId: version.id,
            expectedVersion: version.version,
            reason: REASON,
            actor: newUser(),
          });
          throw failure;
        }),
      ).rejects.toBe(failure);
      expect(await load(version.id)).toMatchObject({ state: 'APPROVED', version: version.version });
      expect(
        (await auditRowsFor(db(), version.id)).filter(
          (row) => row.action === 'policy-version.activate',
        ),
      ).toEqual([]);
      expect(await rowsOf(version.id)).toEqual([]);
    });

    test.each([
      ['an outbox append that fails', 'fail' as const, undefined],
      [
        'an invalid payload the contracts refuse',
        'extra-field' as const,
        'EVENT_CONTRACT_VIOLATION',
      ],
    ])('%s rolls the activation and its audit row back', async (_case, mode, code) => {
      const { declared, version } = await fixture();
      const ops = operations(observed(), { declared, outbox: faultyOutbox(mode) });
      const attempt = inRequest(db(), (tx) =>
        ops.activate.handle(tx, {
          environment: 'development' as const,
          versionId: version.id,
          expectedVersion: version.version,
          reason: REASON,
          actor: newUser(),
        }),
      );
      if (code === undefined) await expect(attempt).rejects.toThrow('the outbox insert failed');
      else expect((await appRejection(attempt)).code).toBe(code);
      expect(await load(version.id)).toMatchObject({ state: 'APPROVED', version: version.version });
      expect(
        (await auditRowsFor(db(), version.id)).filter(
          (row) => row.action === 'policy-version.activate',
        ),
      ).toEqual([]);
      expect(await rowsOf(version.id)).toEqual([]);
    });

    test('a construction without an outbox is a TypeError (an event is never silently dropped)', async () => {
      const { createActivatePolicyVersion } = await import('./activate-policy-version.js');
      const { createRetirePolicyVersion } = await import('./retire-policy-version.js');
      const seen = observed();
      const { declared } = declaredJobPolicies();
      const deps = { declared, logger: seen.logger, telemetry: seen.telemetry };
      expect(() => createActivatePolicyVersion(deps as never)).toThrow(TypeError);
      expect(() => createRetirePolicyVersion(deps as never)).toThrow(TypeError);
    });
  });

  describe('AC-03: RetirePolicyVersion', () => {
    test('retiring an ACTIVE version writes RETIRED, one audit row and one POLICY_VERSION_RETIRED by command', async () => {
      const { declared, version } = await fixture('ACTIVE');
      const actor = newUser();
      const ids = requestIds();
      const seen = observed();
      const retired = await inRequest(
        db(),
        (tx) =>
          operations(seen, { declared }).retire.handle(tx, {
            versionId: version.id,
            expectedVersion: version.version,
            reason: REASON,
            actor,
          }),
        ids,
      );
      expect(retired.state).toBe('RETIRED');
      const rows = await rowsOf(version.id);
      expect(rows.map((row) => row.event_type)).toEqual([
        'fixora.trust_risk.policy_version_activated',
        'fixora.trust_risk.policy_version_retired',
      ]);
      expect(rows[1]).toMatchObject({
        actor_type: 'user',
        actor_id: actor.id,
        correlation_id: ids.correlation_id,
        market_id: null,
      });
      expect(rows[1]?.payload_json).toEqual({
        policy_version_id: version.id,
        policy_name: version.policyName,
        policy_version: 'v1',
        scope: { country: 'US', state: 'US-TX', market: null, service_region: null },
        effective_from: version.effectiveFrom,
        effective_to: null,
        retired_by: 'command',
      });
      expect(
        (await auditRowsFor(db(), version.id)).filter(
          (row) => row.action === 'policy-version.retire',
        ),
      ).toHaveLength(1);
      // R3: no count inside the request transaction; the route counts `path=command` after commit (H-3)
      expect(seen.counts('trust_risk.policy_version.retired')).toEqual([]);
    });

    test('a failing append rolls the retirement and its audit row back', async () => {
      const { declared, version } = await fixture('ACTIVE');
      const ops = operations(observed(), { declared, outbox: faultyOutbox('fail') });
      await expect(
        inRequest(db(), (tx) =>
          ops.retire.handle(tx, {
            versionId: version.id,
            expectedVersion: version.version,
            reason: REASON,
            actor: newUser(),
          }),
        ),
      ).rejects.toThrow('the outbox insert failed');
      expect(await load(version.id)).toMatchObject({ state: 'ACTIVE', version: version.version });
      expect(
        (await auditRowsFor(db(), version.id)).filter(
          (row) => row.action === 'policy-version.retire',
        ),
      ).toEqual([]);
      expect((await rowsOf(version.id)).map((row) => row.event_type)).toEqual([
        'fixora.trust_risk.policy_version_activated',
      ]);
    });

    test('D3: abandoning a version that was never ACTIVE writes its audit row and no event', async () => {
      const { declared, version } = await fixture('APPROVED');
      const abandoned = await inRequest(db(), (tx) =>
        operations(observed(), { declared }).retire.handle(tx, {
          versionId: version.id,
          expectedVersion: version.version,
          reason: REASON,
          actor: newUser(),
        }),
      );
      expect(abandoned.state).toBe('RETIRED');
      expect(
        (await auditRowsFor(db(), version.id)).filter(
          (row) => row.action === 'policy-version.retire',
        ),
      ).toHaveLength(1);
      expect(await rowsOf(version.id)).toEqual([]);
    });
  });

  describe('AC-04: a repeated transition writes no second event', () => {
    test('repeating a committed activation at the same expected version is refused; one row remains', async () => {
      const { declared, version } = await fixture();
      const ops = operations(observed(), { declared });
      const input = {
        versionId: version.id,
        expectedVersion: version.version,
        reason: REASON,
        actor: newUser(),
        environment: 'development' as const,
      };
      await inRequest(db(), (tx) => ops.activate.handle(tx, input));
      const error = await appRejection(inRequest(db(), (tx) => ops.activate.handle(tx, input)));
      expect(['VERSION_CONFLICT', 'POLICY_VERSION_TRANSITION_INVALID']).toContain(error.code);
      expect(await rowsOf(version.id)).toHaveLength(1);
    });

    test('repeating a committed retirement at the same expected version is refused; one retired row remains', async () => {
      const { declared, version } = await fixture('ACTIVE');
      const ops = operations(observed(), { declared });
      const input = {
        versionId: version.id,
        expectedVersion: version.version,
        reason: REASON,
        actor: newUser(),
      };
      await inRequest(db(), (tx) => ops.retire.handle(tx, input));
      const error = await appRejection(inRequest(db(), (tx) => ops.retire.handle(tx, input)));
      expect(['VERSION_CONFLICT', 'POLICY_VERSION_TRANSITION_INVALID']).toContain(error.code);
      expect(
        (await rowsOf(version.id)).filter(
          (row) => row.event_type === 'fixora.trust_risk.policy_version_retired',
        ),
      ).toHaveLength(1);
    });
  });
});
