import { randomUUID } from 'node:crypto';

import {
  createEligibilityBlockStateReader,
  createDeclaredPolicies,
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
import { createEligibilityBlockAdapter } from './supply.js';

/**
 * FIX-RISK-010 acceptance "An unreadable block state makes Supply refuse", over the composition the
 * API really has: Trust & Risk's own block commands write, its reader answers, and the adapter Supply
 * is composed with maps the answer onto `EligibilityBlockPort`. Supply reads no `risk` table. A block
 * on the technician or on its contractor is BLOCKED, a cleared block is CLEAR, and a refused database
 * is UNKNOWN, which Supply's eligibility check treats as a problem exactly as BLOCKED (invariant 3).
 */
describe('FIX-RISK-010 the API composes Supply with the real block feed', () => {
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

  test('CLEAR, BLOCKED (technician and contractor), CLEAR again, and UNKNOWN when the database refuses', async () => {
    const repositoryRoot = findRepositoryRoot(process.cwd());
    if (repositoryRoot === undefined) throw new Error('no repository root');
    const logger = createLogger({
      identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
      sink: createMemorySink(),
    });
    const trustRisk = createTrustRiskApplication({
      database: a().database,
      declared: createDeclaredPolicies([]),
      logger,
      telemetry: NOOP_TELEMETRY,
      outbox: createOutbox({ contracts: loadEventContracts({ repositoryRoot }) }),
    });
    const adapter = createEligibilityBlockAdapter(
      createEligibilityBlockStateReader({ database: a().faults, logger }),
    );
    const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
      runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
        a().database.transaction(work),
      );
    const staff = { type: 'user' as const, id: '0b8f2c3e-5d1a-4f6b-9c7d-2e4a6b8c0d1e' };
    const ref = { technicianId: randomUUID(), contractorId: randomUUID() };
    const block = (type: 'technician' | 'contractor', id: string) =>
      inTx((tx) =>
        trustRisk.commands.createEligibilityBlock(tx, {
          subject: { type, id },
          reasonCode: 'MANUAL_STAFF_BLOCK',
          // FIX-RISK-014 D-3: a person's block records a reason
          reason: 'Blocked by staff for this test',
          operationId: randomUUID(),
          actor: staff,
        }),
      );

    expect(await adapter.blockStateOf(ref)).toBe('CLEAR');
    const onTechnician = await block('technician', ref.technicianId);
    expect(await adapter.blockStateOf(ref)).toBe('BLOCKED');
    await inTx((tx) =>
      trustRisk.commands.clearEligibilityBlock(tx, {
        blockId: onTechnician.block.id,
        reasonCode: 'MANUAL_STAFF_CLEAR',
        operationId: randomUUID(),
        actor: staff,
      }),
    );
    expect(await adapter.blockStateOf(ref)).toBe('CLEAR');
    // a block on the company blocks the technician too
    await block('contractor', ref.contractorId);
    expect(await adapter.blockStateOf(ref)).toBe('BLOCKED');
    expect(await adapter.blockStateOf({ ...ref, contractorId: randomUUID() })).toBe('CLEAR');

    a().faults.unavailable(new Error('database unavailable'));
    try {
      expect(
        await adapter.blockStateOf({ technicianId: randomUUID(), contractorId: randomUUID() }),
      ).toBe('UNKNOWN');
    } finally {
      a().faults.unavailable(undefined);
    }
  });
});
