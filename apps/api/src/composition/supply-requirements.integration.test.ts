import { randomUUID } from 'node:crypto';

import {
  createComplianceRequirementsReader,
  createDeclaredPolicies,
  technicianComplianceContextSchema,
  technicianCompliancePolicy,
} from '@fixora/domain-trust-risk';
import { createTrustRiskApplication } from '@fixora/domain-trust-risk/application';
import type { Transaction } from '@fixora/platform-database';
import { findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import {
  NOOP_TELEMETRY,
  createLogger,
  createMemorySink,
  runWithContext,
} from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { type IdentityApi, startIdentityApi } from '../test-support/identity-api.js';
import { createRequirementsAdapter } from './supply.js';

/**
 * FIX-RISK-013 acceptance "No active policy never yields a pass", over the composition the API really
 * has: Trust & Risk's own policy commands publish a version, its reader decides and records, and the
 * adapter Supply is composed with maps the answer onto `EligibilityRequirementsPort`. Supply reads no
 * `risk` table. With no active policy, a pending version, an empty list or a refused database the port
 * answers `null`, which Supply's pure check turns into `NO_ACTIVE_REQUIREMENTS` (not eligible). The
 * credential tokens are opaque fixtures, not credentials (OD-W3-02, OD-W3-03).
 */
describe('FIX-RISK-013 the API composes Supply with the real requirement set', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  beforeAll(async () => {
    api = await startIdentityApi({});
  });
  afterAll(async () => {
    await api?.close();
  });

  test('null without an active policy, the versioned set with one, null again when it is retired or the database refuses', async () => {
    const repositoryRoot = findRepositoryRoot(process.cwd());
    if (repositoryRoot === undefined) throw new Error('no repository root');
    const logger = createLogger({
      identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
      sink: createMemorySink(),
    });
    const declared = createDeclaredPolicies([
      { definition: technicianCompliancePolicy, contextSchema: technicianComplianceContextSchema },
    ]);
    const trustRisk = createTrustRiskApplication({
      database: a().database,
      declared,
      logger,
      telemetry: NOOP_TELEMETRY,
      outbox: createOutbox({ contracts: loadEventContracts({ repositoryRoot }) }),
    });
    const adapter = createRequirementsAdapter(
      createComplianceRequirementsReader({
        database: a().faults,
        declared,
        logger,
        telemetry: NOOP_TELEMETRY,
        serviceVersion: 'test',
      }),
    );
    const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
      runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
        a().database.transaction(work),
      );
    const unit = <T>(work: () => Promise<T>): Promise<T> =>
      runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, work);
    const creator = { type: 'user' as const, id: '0b8f2c3e-5d1a-4f6b-9c7d-2e4a6b8c0d1e' };
    const approver = { type: 'user' as const, id: '1c9a3d4f-6e2b-4a7c-8d8e-3f5b7c9d1e2f' };
    const reason = 'Reviewed at the policy board';
    const ref = { technicianId: randomUUID(), contractorId: randomUUID() };

    expect(await unit(() => adapter.requirementsFor(ref))).toBeNull();

    const created = await inTx((tx) =>
      trustRisk.commands.createPolicyVersion(tx, {
        policyName: technicianCompliancePolicy.name,
        scope: {},
        values: { requiredCredentialCodes: ['FIXTURE_CODE_ALPHA'], requiredSkillIds: [] },
        effectiveFrom: null,
        effectiveTo: null,
        actor: creator,
      }),
    );
    const validated = await inTx((tx) =>
      trustRisk.commands.validatePolicyVersion(tx, {
        versionId: created.policy_version_id,
        expectedVersion: created.version,
        actor: creator,
      }),
    );
    expect(await unit(() => adapter.requirementsFor(ref))).toBeNull();
    const approved = await inTx((tx) =>
      trustRisk.commands.approvePolicyVersion(tx, {
        versionId: created.policy_version_id,
        expectedVersion: validated.version,
        reason,
        environment: 'staging',
        approverIsSoleHolder: false,
        actor: approver,
      }),
    );
    expect(await unit(() => adapter.requirementsFor(ref))).toBeNull();
    const active = await inTx((tx) =>
      trustRisk.commands.activatePolicyVersion(tx, {
        environment: 'development' as const,
        versionId: created.policy_version_id,
        expectedVersion: approved.version,
        reason,
        actor: approver,
      }),
    );
    expect(await unit(() => adapter.requirementsFor(ref))).toEqual({
      policyName: technicianCompliancePolicy.name,
      policyVersion: 1,
      requiredCredentialCodes: ['FIXTURE_CODE_ALPHA'],
      requiredSkillIds: [],
    });

    a().faults.unavailable(new Error('database unavailable'));
    try {
      expect(await unit(() => adapter.requirementsFor(ref))).toBeNull();
    } finally {
      a().faults.unavailable(undefined);
    }

    await inTx((tx) =>
      trustRisk.commands.retirePolicyVersion(tx, {
        versionId: created.policy_version_id,
        expectedVersion: active.version,
        reason,
        actor: approver,
      }),
    );
    expect(await unit(() => adapter.requirementsFor(ref))).toBeNull();
  });
});
