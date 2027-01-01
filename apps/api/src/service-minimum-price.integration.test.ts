import { randomUUID } from 'node:crypto';

import { createDeclaredPolicies } from '@fixora/domain-trust-risk';
import type { Transaction } from '@fixora/platform-database';
import { runWithContext } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { MINIMUM_PRICE_ALERT, minimumPriceAlertId } from './composition/service-execution.js';
import { SERVICE_POLICY_DEFINITIONS } from './service-policy-definitions.js';
import { createPropertyCall, grantHousehold, homeowner } from './test-support/home-api.js';
import { type IdentityApi, type Principal, startIdentityApi } from './test-support/identity-api.js';
import { SAMPLE_MINIMUM_PRICE } from './test-support/minimum-price.js';
import { type Person, SupplyWorld } from './test-support/supply-world.js';

/**
 * G-SVC-006-1 (OD-W6-05) as Production composes it (no placeholder is accepted), through the REAL
 * Trust & Risk and Fulfillment: a minimum approved for the area of a job binds that job, a placeholder
 * binds nothing and is told to staff, and Production refuses to activate one. The amounts are test data.
 */
const REASON = 'Reviewed at the policy board';
const creator = { type: 'user' as const, id: '0b8f2c3e-5d1a-4f6b-9c7d-2e4a6b8c0d1f' };
const approver = { type: 'user' as const, id: '1c9a3d4f-6e2b-4a7c-8d8e-3f5b7c9d1e30' };
const POLICY = 'service.minimum-job-price';
const MINIMUM = 5_000;
const TEXAS = { geography: { country: 'US', state: 'US-TX' } };
const CANADA = { geography: { country: 'CA' } };

describe('G-SVC-006-1: the minimum price of the area of the job, as Production composes it', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let world: SupplyWorld;
  let technician: Person;
  let technicianId = '';
  let owner: { principal: Principal; userId: string; householdId: string };
  let propertyId = '';
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      a().database.transaction(work),
    );

  async function version(
    values: Record<string, unknown>,
    scope: unknown,
    environments: { approve?: 'production'; activate?: 'production' } = {},
  ): Promise<{ id: string; number: number }> {
    const risk = a().risk.commands;
    const created = await inTx((tx) =>
      risk.createPolicyVersion(tx, {
        policyName: POLICY,
        scope,
        values,
        effectiveFrom: null,
        effectiveTo: null,
        actor: creator,
      }),
    );
    const validated = await inTx((tx) =>
      risk.validatePolicyVersion(tx, {
        versionId: created.policy_version_id,
        expectedVersion: created.version,
        actor: creator,
      }),
    );
    const approved = await inTx((tx) =>
      risk.approvePolicyVersion(tx, {
        versionId: created.policy_version_id,
        expectedVersion: validated.version,
        reason: REASON,
        environment: environments.approve ?? 'staging',
        approverIsSoleHolder: false,
        actor: approver,
      }),
    );
    const active = await inTx((tx) =>
      risk.activatePolicyVersion(tx, {
        environment: environments.activate ?? 'staging',
        versionId: approved.policy_version_id,
        expectedVersion: approved.version,
        reason: REASON,
        actor: approver,
      }),
    );
    versions.set(active.policy_version_id, active.version);
    return { id: active.policy_version_id, number: Number(active.policy_version.slice(1)) };
  }
  const versions = new Map<string, number>();
  const retire = (id: string) =>
    inTx((tx) =>
      a().risk.commands.retirePolicyVersion(tx, {
        versionId: id,
        expectedVersion: versions.get(id) ?? 0,
        reason: REASON,
        actor: approver,
      }),
    );

  beforeAll(async () => {
    api = await startIdentityApi({
      declared: createDeclaredPolicies([...SERVICE_POLICY_DEFINITIONS]),
      serviceExecution: { policy: 'real', acceptPlaceholderValues: false },
    });
    world = new SupplyWorld(a());
    await world.start();
    const company = await world.company();
    technician = company.tech;
    technicianId = randomUUID();
    await world.sql(
      "INSERT INTO supply.technicians (id, contractor_id, user_id, status) VALUES ($1, $2, $3, 'ACTIVE')",
      [technicianId, company.id, technician.userId],
    );
    owner = await homeowner(a());
    const property = await createPropertyCall(a(), owner.principal, owner.householdId);
    propertyId = String(property.data.property_id);
    await grantHousehold(a(), propertyId, owner.householdId);
  }, 180_000);
  afterAll(async () => {
    await api?.close();
  });

  const call = (operationId: string, path: string, principal: Principal, body: unknown) =>
    a().call({
      operationId,
      method: 'POST',
      path: `/api/v1${path}`,
      principal,
      key: randomUUID(),
      body,
    });
  const workOrderOf = (response: { body: unknown }) =>
    (response.body as { data: { work_order: { id: string; version: number } } }).data.work_order;

  /** An accepted work order in the area `scope`; its scope is confirmed at `minor` cents. */
  async function confirmAt(scope: unknown, minor: number, tradeCode = 'PLUMBING') {
    const requestId = randomUUID();
    await world.sql(
      `INSERT INTO fulfillment.service_requests
         (id, requested_at, requester_user_id, property_id, diagnostic_case_id, trade_code, postal_code, state, geography_scope)
       VALUES ($1, now(), $2, $3, $4, $6, '77406', 'ASSIGNED', $5::jsonb)`,
      [
        requestId,
        owner.userId,
        propertyId,
        randomUUID(),
        scope === null ? null : JSON.stringify(scope),
        tradeCode,
      ],
    );
    const candidateId = randomUUID();
    await world.sql(
      `INSERT INTO fulfillment.match_candidates (id, service_request_id, technician_id, eligibility_result, eligibility_evaluated_at)
       VALUES ($1, $2, $3, 'ELIGIBLE', now() - interval '1 minute')`,
      [candidateId, requestId, technicianId],
    );
    const assignmentId = randomUUID();
    await world.sql(
      `INSERT INTO fulfillment.assignments (id, match_candidate_id, service_request_id, technician_id, assigned_at)
       VALUES ($1, $2, $3, $4, now())`,
      [assignmentId, candidateId, requestId, technicianId],
    );
    const made = workOrderOf(
      await call('createWorkOrder', '/manage/work-orders', world.reviewer.principal, {
        assignment_id: assignmentId,
      }),
    );
    const accepted = workOrderOf(
      await call(
        'acceptWorkOrder',
        `/technician/work-orders/${made.id}/accept`,
        technician.principal,
        { expected_version: made.version },
      ),
    );
    const amount = { amount_minor: minor, currency: 'USD' };
    const response = await call(
      'confirmScopeV2',
      `/technician/work-orders/${made.id}/scope/confirm/v2`,
      technician.principal,
      {
        expected_version: accepted.version,
        work_description: 'Clear the line.',
        price: { lines: [{ kind: 'LABOR', amount }], total: amount },
      },
    );
    const code = (response.body as { error?: { code: string } }).error?.code ?? 'ACCEPTED';
    return { id: made.id, code };
  }
  const alerts = () =>
    world.sql(
      'SELECT job_id, entity_id::text, status FROM platform.job_failures WHERE job_type = $1 ORDER BY job_id',
      [MINIMUM_PRICE_ALERT.jobType],
    );
  const confirmAudit = async (id: string) =>
    JSON.stringify(
      await world.sql(
        "SELECT after_summary FROM platform.audit_events WHERE action = 'work-order.scope.confirm' AND resource_id = $1",
        [id],
      ),
    );

  const record = (number: number, workOrderId: string, status = 'open') => ({
    job_id: minimumPriceAlertId(number),
    entity_id: workOrderId,
    status,
  });
  const WAITS = {
    minimumAmountMinor: { kind: 'unresolved', decision: 'OD-W6-05' },
    currency: 'USD',
    placeholder: false,
  };
  const approved = (minor: number) => ({
    minimumAmountMinor: minor,
    currency: 'USD',
    placeholder: false,
  });

  test('nothing approved: no minimum applies, whether or not the area is known', async () => {
    for (const scope of [TEXAS, null, { geography: {} }]) {
      expect((await confirmAt(scope, 1)).code).toBe('ACCEPTED');
    }
    expect(await alerts()).toEqual([]);
  });

  test('Production refuses to approve or activate a placeholder and an amount that waits for a decision', async () => {
    for (const values of [{ ...SAMPLE_MINIMUM_PRICE }, WAITS]) {
      for (const step of [{ approve: 'production' }, { activate: 'production' }] as const) {
        await expect(version(values, {}, step)).rejects.toMatchObject({
          code: 'POLICY_TEST_VALUES_NOT_PERMITTED',
        });
      }
    }
  });

  test('either one, active all the same, sets no minimum: the price passes, the audit says why and staff see one open record of the version', async () => {
    let expected: unknown[] = [];
    for (const values of [WAITS, { ...SAMPLE_MINIMUM_PRICE }]) {
      const active = await version(values, {});
      const first = await confirmAt(TEXAS, 1);
      const second = await confirmAt(null, 1);
      expect([first.code, second.code]).toEqual(['ACCEPTED', 'ACCEPTED']);
      const audit = await confirmAudit(second.id);
      expect(audit).toContain('PLACEHOLDER_NOT_APPLIED');
      expect(audit).toContain(`"policy_version":${String(active.number)}`);
      expect(await alerts()).toEqual([...expected, record(active.number, first.id)]);
      await retire(active.id);
      // the version is gone: the next accepted price closes its record
      expect((await confirmAt(TEXAS, 1)).code).toBe('ACCEPTED');
      expected = [...expected, record(active.number, first.id, 'resolved')];
      expect(await alerts()).toEqual(expected);
    }
  });

  test('a placeholder for Texas hides no wider approved minimum, and a price elsewhere does not close its record', async () => {
    const before = await alerts();
    const texas = await version({ ...SAMPLE_MINIMUM_PRICE }, TEXAS);
    // no minimum is approved anywhere, so an unknown area has none either
    expect((await confirmAt(null, 1)).code).toBe('ACCEPTED');
    const canada = await version(approved(3_000), CANADA);
    // a minimum exists and nobody can say whether it is the one of this job
    expect((await confirmAt(null, 9_999)).code).toBe('SERVICE_MINIMUM_PRICE_NOT_USABLE');
    const first = await confirmAt(TEXAS, 1);
    expect(first.code).toBe('ACCEPTED');
    expect((await confirmAt(CANADA, 2_999)).code).toBe('SERVICE_PRICE_BELOW_MINIMUM');
    expect((await confirmAt(CANADA, 3_000)).code).toBe('ACCEPTED');
    expect(await alerts()).toEqual([...before, record(texas.number, first.id)]);

    const country = await version(approved(MINIMUM), { geography: { country: 'US' } });
    expect((await confirmAt(TEXAS, MINIMUM - 1)).code).toBe('SERVICE_PRICE_BELOW_MINIMUM');
    const exact = await confirmAt(TEXAS, MINIMUM);
    expect(exact.code).toBe('ACCEPTED');
    const audit = await confirmAudit(exact.id);
    expect(audit).toContain('"APPLIED"');
    expect(audit).toContain(`"policy_version":${String(country.number)}`);
    // the placeholder is still active, so its one record stays open until it is retired
    expect(await alerts()).toEqual([...before, record(texas.number, first.id)]);
    await retire(texas.id);
    expect((await confirmAt(CANADA, 3_000)).code).toBe('ACCEPTED');
    expect(await alerts()).toEqual([...before, record(texas.number, first.id, 'resolved')]);
    await retire(canada.id);
    await retire(country.id);
  });

  test('C-10: a minimum for one trade binds that trade only, before the one for every trade, and a placeholder of it hides none', async () => {
    const unique = randomUUID().slice(0, 8).toUpperCase();
    const [plumbing, electrical] = [`PLUMBING_${unique}`, `ELECTRICAL_${unique}`];
    const tradeId = async (code: string) =>
      String(
        (
          await world.sql('INSERT INTO supply.trades (trade_code) VALUES ($1) RETURNING id', [code])
        )[0]?.id,
      );
    const forPlumbing = { ...TEXAS, trade: await tradeId(plumbing) };
    await tradeId(electrical);
    const everyTrade = await version(approved(MINIMUM), TEXAS);
    const sample = await version({ ...SAMPLE_MINIMUM_PRICE }, forPlumbing);
    expect((await confirmAt(TEXAS, MINIMUM - 1, plumbing)).code).toBe(
      'SERVICE_PRICE_BELOW_MINIMUM',
    );
    // the same scope: the new version closes the sample at its start
    const one = await version(approved(MINIMUM * 2), forPlumbing);
    expect((await confirmAt(TEXAS, MINIMUM * 2 - 1, plumbing)).code).toBe(
      'SERVICE_PRICE_BELOW_MINIMUM',
    );
    const exact = await confirmAt(TEXAS, MINIMUM * 2, plumbing);
    expect(exact.code).toBe('ACCEPTED');
    expect(await confirmAudit(exact.id)).toContain(`"policy_version":${String(one.number)}`);
    expect((await confirmAt(TEXAS, MINIMUM, electrical)).code).toBe('ACCEPTED');
    expect((await confirmAt(TEXAS, MINIMUM - 1, electrical)).code).toBe(
      'SERVICE_PRICE_BELOW_MINIMUM',
    );
    // a code Supply does not hold: a minimum for a trade is in force, and nobody can say whose job it is
    expect((await confirmAt(TEXAS, 99_999, 'NO_SUCH_TRADE')).code).toBe(
      'SERVICE_MINIMUM_PRICE_NOT_USABLE',
    );
    // retired, the trade keeps its minimum for the jobs already booked
    await world.sql('UPDATE supply.trades SET retired_at = now() WHERE trade_code = $1', [
      plumbing,
    ]);
    expect((await confirmAt(TEXAS, MINIMUM, plumbing)).code).toBe('SERVICE_PRICE_BELOW_MINIMUM');
    await retire(one.id);
    expect((await confirmAt(TEXAS, MINIMUM, plumbing)).code).toBe('ACCEPTED');
    expect((await confirmAt(TEXAS, MINIMUM, 'NO_SUCH_TRADE')).code).toBe('ACCEPTED');
    await retire(everyTrade.id);
    expect(sample.number).toBeLessThan(one.number);
  });
});
