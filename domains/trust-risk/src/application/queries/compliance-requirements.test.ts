import { randomUUID } from 'node:crypto';

import { systemActorId } from '@fixora/platform-events';
import { definePolicy } from '@fixora/platform-policy';
import { describe, expect, test } from 'vitest';

import { createDeclaredPolicies } from '../../domain/value-objects/declared-policies.js';
import { createTrustRiskFacade } from '../../contracts/public.js';
import { contextSchema, technicianCompliancePolicy } from '../../policies/technician-compliance.js';
import { observed } from '../commands/operations.test-support.js';
import {
  NO_REQUIREMENT_SET_REASONS,
  createComplianceRequirementsReader,
  isRequirementSet,
} from './compliance-requirements.js';

/**
 * FIX-RISK-013 decision D-6 without a database: the reader never throws and never answers a set when
 * anything fails. The cases that need rows are in `compliance-requirements.integration.test.ts`.
 */

const declared = createDeclaredPolicies([
  { definition: technicianCompliancePolicy, contextSchema },
]);

function readerOn(database: unknown) {
  const seen = observed();
  return createComplianceRequirementsReader({
    database: database as never,
    declared,
    logger: seen.logger,
    telemetry: seen.telemetry,
    serviceVersion: 'test',
  });
}

describe('FIX-RISK-013 the requirement-set reader fails closed', () => {
  test('a database that refuses the transaction is NO_REQUIREMENT_SET, never a throw', async () => {
    const reader = readerOn({
      transaction: () => Promise.reject(new Error('connection refused')),
    });
    const answer = await reader.requirementsFor({ technicianId: randomUUID() });
    expect(answer).toEqual({ kind: 'NO_REQUIREMENT_SET', reason: 'POLICY_UNAVAILABLE' });
    expect(isRequirementSet(answer)).toBe(false);
  });

  test('a database that throws synchronously is NO_REQUIREMENT_SET', async () => {
    const reader = readerOn({
      transaction: () => {
        throw new TypeError('boom');
      },
    });
    await expect(reader.requirementsFor({ technicianId: randomUUID() })).resolves.toMatchObject({
      kind: 'NO_REQUIREMENT_SET',
    });
  });

  test('a malformed request is INVALID_SUBJECT and reaches no database', async () => {
    let touched = false;
    const reader = readerOn({
      transaction: () => {
        touched = true;
        return Promise.reject(new Error('unreachable'));
      },
    });
    for (const request of [
      undefined,
      null,
      {},
      { technicianId: 'not-a-uuid' },
      { technicianId: 7 },
      { technicianId: '' },
    ]) {
      await expect(reader.requirementsFor(request as never)).resolves.toEqual({
        kind: 'NO_REQUIREMENT_SET',
        reason: 'INVALID_SUBJECT',
      });
    }
    expect(touched).toBe(false);
  });

  test('every reason is a closed member; only a REQUIREMENT_SET is usable', () => {
    expect(NO_REQUIREMENT_SET_REASONS).toEqual([
      'NO_ACTIVE_POLICY',
      'POLICY_UNRESOLVED',
      'EMPTY_REQUIREMENT_SET',
      'DECISION_NOT_ALLOW',
      'VALUES_INVALID',
      'INVALID_SUBJECT',
      'POLICY_UNAVAILABLE',
    ]);
    expect(isRequirementSet(undefined)).toBe(false);
    expect(isRequirementSet(null)).toBe(false);
    expect(isRequirementSet({ kind: 'NO_REQUIREMENT_SET', reason: 'NO_ACTIVE_POLICY' })).toBe(
      false,
    );
    expect(isRequirementSet({ kind: 'REQUIREMENT_SET' })).toBe(true);
  });

  test('construction refuses a missing database and a declaration without the policy', () => {
    const seen = observed();
    const ok = {
      database: { transaction: () => Promise.resolve() } as never,
      declared,
      logger: seen.logger,
      telemetry: seen.telemetry,
      serviceVersion: 'test',
    };
    expect(() => createComplianceRequirementsReader(null as never)).toThrow(TypeError);
    expect(() => createComplianceRequirementsReader({ ...ok, database: {} as never })).toThrow(
      TypeError,
    );
    expect(() =>
      createComplianceRequirementsReader({ ...ok, declared: createDeclaredPolicies([]) }),
    ).toThrow(TypeError);
    expect(() => createComplianceRequirementsReader({ ...ok, declared: {} as never })).toThrow(
      TypeError,
    );
  });

  test('the compliance actor is refused for any other policy; a user actor still passes the check', async () => {
    const other = definePolicy({
      name: 'fixture.other-policy',
      owner: 'trust-risk',
      description: 'A fixture policy that is not the compliance policy.',
      parameters: { flag: 'boolean' },
      reasons: ['OK'],
      evaluate: () => ({ outcome: 'allow', reasons: ['OK'] }),
    });
    const both = createDeclaredPolicies([
      { definition: technicianCompliancePolicy, contextSchema },
      { definition: other, contextSchema },
    ]);
    const seen = observed();
    const facade = createTrustRiskFacade({
      database: { transaction: () => Promise.reject(new Error('unreachable')) } as never,
      declared: both,
      logger: seen.logger,
      telemetry: seen.telemetry,
      serviceVersion: 'test',
    });
    const request = (policyName: string, actor: { type: 'user' | 'system'; id: string }) => ({
      policyName,
      subject: { type: 'technician', id: randomUUID() },
      scope: { geography: {} },
      context: { subjectKind: 'technician' },
      operationId: randomUUID(),
      actor,
    });
    const compliance = {
      type: 'system' as const,
      id: systemActorId('trust-risk.compliance-requirements'),
    };
    await expect(
      facade.evaluatePolicy(request('fixture.other-policy', compliance)),
    ).rejects.toMatchObject({
      code: 'RISK_ACTOR_NOT_PERMITTED',
    });
    // its own policy passes the actor checks (and stops at the missing unit of work)
    await expect(
      facade.evaluatePolicy(request(technicianCompliancePolicy.name, compliance)),
    ).rejects.toThrow(/unit-of-work/);
    // a user actor is not bound to a policy
    await expect(
      facade.evaluatePolicy(request('fixture.other-policy', { type: 'user', id: randomUUID() })),
    ).rejects.toThrow(/unit-of-work/);
  });
});
