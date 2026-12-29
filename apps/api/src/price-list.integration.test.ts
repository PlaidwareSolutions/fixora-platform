import { randomUUID } from 'node:crypto';

import { createDeclaredPolicies } from '@fixora/domain-trust-risk';
import { runWithContext } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { SERVICE_POLICY_DEFINITIONS } from './service-policy-definitions.js';
import { DEMO_PRICE_LIST, demoPriceValues } from './test-support/demo-price-list.js';
import { createPropertyCall, grantHousehold, homeowner } from './test-support/home-api.js';
import { type IdentityApi, type Principal, startIdentityApi } from './test-support/identity-api.js';
import { type Person, SupplyWorld } from './test-support/supply-world.js';

/**
 * FIX-MGMT-008, the demo price list over the REAL routes, authorizer, Trust & Risk, Supply and Service
 * Execution, as Staging composes them: two staff members take each trade's price from draft to active,
 * it binds the technician's price of that trade to the cent, an earlier price comes back as a new
 * version, and nothing of it touches a price already agreed or a payment. The amounts are examples.
 */
const POLICY = 'service.minimum-job-price';
const REASON = 'Demo price list';

/** `true` while a version is made as an earlier release made it: that one had no check of the values. */
let earlierRelease = false;
const DEFINITIONS = SERVICE_POLICY_DEFINITIONS.map(({ wrongValues, ...entry }) =>
  wrongValues === undefined
    ? entry
    : {
        ...entry,
        wrongValues: (values: Readonly<Record<string, unknown>>) =>
          earlierRelease ? [] : wrongValues(values),
      },
);

interface Version {
  readonly policy_version_id: string;
  readonly policy_version: string;
  readonly state: string;
  readonly version: number;
}
type Step = 'validate' | 'approve' | 'activate' | 'retire';

describe('FIX-MGMT-008: the demo price list', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let world: SupplyWorld;
  let author: Person;
  let second: Person;
  let technician: Person;
  let technicianId = '';
  let owner: { principal: Principal; userId: string; householdId: string };
  let propertyId = '';
  const trades = new Map<string, string>();

  const post = async (who: Principal, operationId: string, path: string, body: unknown) => {
    const response = await a().call({
      operationId,
      method: 'POST',
      path: `/api/v1${path}`,
      principal: who,
      key: randomUUID(),
      body,
    });
    const answer = response.body as { data?: unknown; error?: { code: string; details?: unknown } };
    return { status: response.status, data: answer.data, error: answer.error };
  };
  const draft = async (tradeCode: string, values: unknown) =>
    (
      await post(
        author.principal,
        'createPolicyVersion',
        `/manage/policies/${encodeURIComponent(POLICY)}/versions`,
        { scope: { trade: trades.get(tradeCode) }, values },
      )
    ).data as Version;
  const step = (who: Person, name: Step, version: Version) =>
    post(
      who.principal,
      `${name}PolicyVersion`,
      `/manage/policy-versions/${version.policy_version_id}/${name}`,
      { expected_version: version.version, ...(name === 'validate' ? {} : { reason: REASON }) },
    );
  const passed = async (who: Person, name: Step, version: Version): Promise<Version> => {
    const answer = await step(who, name, version);
    expect(answer.status, JSON.stringify(answer.error)).toBe(200);
    return answer.data as Version;
  };
  /** Draft and ready by one person, approved and started by the other. */
  async function start(tradeCode: string, minor: number): Promise<Version> {
    const made = await draft(tradeCode, demoPriceValues(minor));
    const ready = await passed(author, 'validate', made);
    return passed(second, 'activate', await passed(second, 'approve', ready));
  }

  beforeAll(async () => {
    api = await startIdentityApi({
      environment: 'staging',
      declared: createDeclaredPolicies(DEFINITIONS),
      serviceExecution: { policy: 'real' },
    });
    world = new SupplyWorld(a());
    await world.start();
    author = await world.staffUser();
    second = await world.staffUser();
    const company = await world.company();
    technician = company.tech;
    technicianId = randomUUID();
    await world.sql(
      "INSERT INTO supply.technicians (id, contractor_id, user_id, status) VALUES ($1, $2, $3, 'ACTIVE')",
      [technicianId, company.id, technician.userId],
    );
    for (const { tradeCode } of DEMO_PRICE_LIST) {
      await world.sql('INSERT INTO supply.trades (trade_code) VALUES ($1) ON CONFLICT DO NOTHING', [
        tradeCode,
      ]);
      const [row] = await world.sql('SELECT id FROM supply.trades WHERE trade_code = $1', [
        tradeCode,
      ]);
      trades.set(tradeCode, String(row?.id));
    }
    owner = await homeowner(a());
    const property = await createPropertyCall(a(), owner.principal, owner.householdId);
    propertyId = String(property.data.property_id);
    await grantHousehold(a(), propertyId, owner.householdId);
  }, 180_000);
  afterAll(async () => {
    await api?.close();
  });

  /** The technician gives a price of `minor` cents for a new job of the trade. */
  async function priceJob(tradeCode: string, minor: number) {
    const [requestId, candidateId, assignmentId] = [randomUUID(), randomUUID(), randomUUID()];
    await world.sql(
      `INSERT INTO fulfillment.service_requests
         (id, requested_at, requester_user_id, property_id, diagnostic_case_id, trade_code, postal_code, state, geography_scope)
       VALUES ($1, now(), $2, $3, $4, $5, '77406', 'ASSIGNED', $6::jsonb)`,
      [
        requestId,
        owner.userId,
        propertyId,
        randomUUID(),
        tradeCode,
        JSON.stringify({ geography: { country: 'US', state: 'US-TX' } }),
      ],
    );
    await world.sql(
      `INSERT INTO fulfillment.match_candidates (id, service_request_id, technician_id, eligibility_result, eligibility_evaluated_at)
       VALUES ($1, $2, $3, 'ELIGIBLE', now() - interval '1 minute')`,
      [candidateId, requestId, technicianId],
    );
    await world.sql(
      `INSERT INTO fulfillment.assignments (id, match_candidate_id, service_request_id, technician_id, assigned_at)
       VALUES ($1, $2, $3, $4, now())`,
      [assignmentId, candidateId, requestId, technicianId],
    );
    interface Made {
      work_order: { id: string; version: number };
    }
    const made = (
      await post(world.reviewer.principal, 'createWorkOrder', '/manage/work-orders', {
        assignment_id: assignmentId,
      })
    ).data as Made;
    const path = `/technician/work-orders/${made.work_order.id}`;
    const accepted = (
      await post(technician.principal, 'acceptWorkOrder', `${path}/accept`, {
        expected_version: made.work_order.version,
      })
    ).data as Made;
    const amount = { amount_minor: minor, currency: 'USD' };
    const answer = await post(technician.principal, 'confirmScopeV2', `${path}/scope/confirm/v2`, {
      expected_version: accepted.work_order.version,
      work_description: 'Clear the line.',
      price: { lines: [{ kind: 'LABOR', amount }], total: amount },
    });
    return answer.error ?? { code: 'ACCEPTED' };
  }

  test('zero, less than zero and a currency without prices never leave the draft (value-not-allowed)', async () => {
    for (const [values, parameter] of [
      [demoPriceValues(0), 'minimumAmountMinor'],
      [demoPriceValues(-9_500), 'minimumAmountMinor'],
      [{ ...demoPriceValues(9_500), currency: 'dollars' }, 'currency'],
      [{ ...demoPriceValues(9_500), currency: 'EUR' }, 'currency'],
    ] as const) {
      const made = await draft('PLUMBING', values);
      const refused = await step(author, 'validate', made);
      expect(refused.status).toBe(422);
      expect(refused.error).toMatchObject({
        code: 'POLICY_VERSION_VALUES_INVALID',
        details: { reason: 'value-not-allowed', parameters: [parameter] },
      });
      const [stored] = await world.sql(
        'SELECT state, version FROM risk.policy_versions WHERE id = $1',
        [made.policy_version_id],
      );
      expect(stored).toMatchObject({ state: 'DRAFT', version: made.version });
      await passed(author, 'retire', made);
    }
  });

  test('one from an earlier release is not approved or started either, blocks no price, and can be stopped', async () => {
    const asBefore = async <T>(work: () => Promise<T>): Promise<T> => {
      earlierRelease = true;
      try {
        return await work();
      } finally {
        earlierRelease = false;
      }
    };
    for (const [values, parameter] of [
      [demoPriceValues(0), 'minimumAmountMinor'],
      [{ ...demoPriceValues(9_500), currency: 'EUR' }, 'currency'],
    ] as const) {
      const refusal = {
        status: 422,
        error: {
          code: 'POLICY_VERSION_VALUES_INVALID',
          details: { reason: 'value-not-allowed', parameters: [parameter] },
        },
      };
      const ready = await asBefore(async () =>
        passed(author, 'validate', await draft('PLUMBING', values)),
      );
      expect(await step(second, 'approve', ready)).toMatchObject(refusal);
      const approved = await asBefore(() => passed(second, 'approve', ready));
      expect(await step(second, 'activate', approved)).toMatchObject(refusal);
      const [stored] = await world.sql(
        'SELECT state, version FROM risk.policy_versions WHERE id = $1',
        [approved.policy_version_id],
      );
      expect(stored).toMatchObject({ state: 'APPROVED', version: approved.version });
      expect((await priceJob('PLUMBING', 9_500)).code).toBe('ACCEPTED');

      // one already in use blocks every price until it is stopped, and stopping it still works
      const active = await asBefore(() => passed(second, 'activate', approved));
      expect((await priceJob('PLUMBING', 9_500)).code).not.toBe('ACCEPTED');
      expect((await passed(second, 'retire', active)).state).toBe('RETIRED');
      expect((await priceJob('PLUMBING', 9_500)).code).toBe('ACCEPTED');
    }
  });

  test('two people start the three prices; the author cannot approve; each trade is held to its own, to the cent', async () => {
    for (const { tradeCode, minimumAmountMinor: minor } of DEMO_PRICE_LIST) {
      const made = await draft(tradeCode, demoPriceValues(minor));
      const ready = await passed(author, 'validate', made);
      const own = await step(author, 'approve', ready);
      expect(own.error?.code).toBe('POLICY_APPROVAL_SEPARATION_REQUIRED');
      const approved = await passed(second, 'approve', ready);
      // approved is not in use
      expect((await priceJob(tradeCode, minor - 1)).code).toBe('ACCEPTED');
      expect((await passed(second, 'activate', approved)).state).toBe('ACTIVE');
    }
    for (const { tradeCode, minimumAmountMinor: minor } of DEMO_PRICE_LIST) {
      expect(await priceJob(tradeCode, minor - 1), tradeCode).toMatchObject({
        code: 'SERVICE_PRICE_BELOW_MINIMUM',
        details: { minimum: { amount_minor: minor, currency: 'USD' }, placeholder: true },
      });
      expect((await priceJob(tradeCode, minor)).code, tradeCode).toBe('ACCEPTED');
    }
  });

  test('a higher price and then the earlier one again: new versions both, and no agreed price or payment changes', async () => {
    const agreed = () =>
      world.sql(
        'SELECT to_jsonb(p) AS price FROM service.scope_version_prices p ORDER BY to_jsonb(p)::text',
      );
    const payments = async () =>
      (await world.sql('SELECT count(*)::int AS n FROM commerce.payments'))[0]?.n;
    const before = await agreed();
    expect(before.length).toBeGreaterThan(0);

    const higher = await start('PLUMBING', 13_000);
    expect((await priceJob('PLUMBING', 9_500)).code).toBe('SERVICE_PRICE_BELOW_MINIMUM');
    const again = await start('PLUMBING', 9_500);
    expect(again.policy_version).not.toBe(higher.policy_version);
    expect(await agreed()).toEqual(before);
    expect(await payments()).toBe(0);
    expect((await priceJob('PLUMBING', 9_499)).code).toBe('SERVICE_PRICE_BELOW_MINIMUM');
    expect((await priceJob('PLUMBING', 9_500)).code).toBe('ACCEPTED');
    // the other trades keep theirs
    expect((await priceJob('HVAC', 11_999)).code).toBe('SERVICE_PRICE_BELOW_MINIMUM');
  });

  test('stopping a price changes no agreed price and creates no payment; the trade then has no lowest price', async () => {
    const agreed = () =>
      world.sql(
        'SELECT to_jsonb(p) AS price FROM service.scope_version_prices p ORDER BY to_jsonb(p)::text',
      );
    const active = await start('ELECTRICAL', 11_500);
    expect((await priceJob('ELECTRICAL', 11_500)).code).toBe('ACCEPTED');
    expect((await priceJob('ELECTRICAL', 11_499)).code).toBe('SERVICE_PRICE_BELOW_MINIMUM');
    const before = await agreed();
    expect(before.length).toBeGreaterThan(0);

    expect((await passed(second, 'retire', active)).state).toBe('RETIRED');
    expect(await agreed()).toEqual(before);
    const [payments] = await world.sql('SELECT count(*)::int AS n FROM commerce.payments');
    expect(payments?.n).toBe(0);
    expect((await priceJob('ELECTRICAL', 1)).code).toBe('ACCEPTED');
  });

  test('Production refuses to approve or to start any price of the list', async () => {
    for (const { tradeCode, minimumAmountMinor: minor } of DEMO_PRICE_LIST) {
      const ready = await passed(
        author,
        'validate',
        await draft(tradeCode, demoPriceValues(minor)),
      );
      const inTx = (work: 'approve' | 'activate', version: Version) =>
        runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
          a().database.transaction((tx) => {
            const input = {
              versionId: version.policy_version_id,
              expectedVersion: version.version,
              reason: REASON,
              environment: 'production' as const,
              actor: { type: 'user' as const, id: second.userId },
            };
            const { commands } = a().risk;
            return work === 'approve'
              ? commands.approvePolicyVersion(tx, { ...input, approverIsSoleHolder: false })
              : commands.activatePolicyVersion(tx, input);
          }),
        );
      const refusal = { code: 'POLICY_TEST_VALUES_NOT_PERMITTED' };
      await expect(inTx('approve', ready)).rejects.toMatchObject(refusal);
      const approved = await passed(second, 'approve', ready);
      await expect(inTx('activate', approved)).rejects.toMatchObject(refusal);
      await passed(second, 'retire', approved);
    }
  });
});
