import { randomUUID } from 'node:crypto';

import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { runWithContext } from '@fixora/platform-observability';
import { createMemoryObjectStore } from '@fixora/platform-storage/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import type { ServiceApplication } from '../../contracts/application.js';
import { useTestDatabase } from '../../infrastructure/repositories/service.test-support.js';
import {
  type MinimumPriceValues,
  type Party,
  type World,
  composeFor,
  newWorld,
  op,
  seedAssignment,
  user,
} from './application.test-support.js';

/**
 * G-SVC-006-1 (OD-W6-05; owner decision of 2026-12-24: a quote below the minimum is blocked and the
 * technician sees why) through the composed application on real PostgreSQL. The amounts are test
 * data. A refused price leaves no scope version, change, state move or audit row.
 */
const MINIMUM = 5_000;
const usd = (minor: number) => ({ amount_minor: minor, currency: 'USD' });
const labor = (minor: number) => ({
  lines: [{ kind: 'LABOR', amount: usd(minor) }],
  total: usd(minor),
});
const minimum = (fields: Partial<MinimumPriceValues> = {}): MinimumPriceValues => ({
  minimumAmountMinor: MINIMUM,
  currency: 'USD',
  placeholder: false,
  ...fields,
});
const NOT_USABLE = { code: 'SERVICE_MINIMUM_PRICE_NOT_USABLE', details: { ops_review: true } };
const below = (amount = MINIMUM, placeholder = false) => ({
  code: 'SERVICE_PRICE_BELOW_MINIMUM',
  details: { minimum: usd(amount), placeholder },
});

async function outcomeOf(work: Promise<unknown>): Promise<{ code: string; details?: unknown }> {
  try {
    await work;
    return { code: 'ACCEPTED' };
  } catch (error) {
    const e = error as { code?: unknown; details?: unknown };
    if (typeof e.code === 'string') return { code: e.code, details: e.details };
    throw error;
  }
}

describe('G-SVC-006-1: a price below the minimum job price is refused', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const db = handle.db;
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      handle.inTx(work),
    );
  let world: World;
  let app: ServiceApplication;
  let party: Party;
  let id: string;
  const compose = (options: Parameters<typeof composeFor>[2] = {}) => {
    app = composeFor(db(), world, options);
  };
  const input = (price?: unknown, operationId = op()) => ({
    actor: user(party.technicianUserId),
    operationId,
    workOrderId: id,
    workDescription: 'Replace the fan motor.',
    price,
  });
  const confirm = (price: unknown, operationId?: string) =>
    inTx((tx) => app.commands.confirmScope(tx, input(price, operationId)));
  const change = (price: unknown, operationId?: string) =>
    inTx((tx) => app.commands.requestScopeChange(tx, input(price, operationId)));
  const versions = async () =>
    (await app.queries.getScopeHistory({ kind: 'TECHNICIAN', userId: party.technicianUserId }, id))
      .versions.length;
  const state = async () =>
    (await app.queries.getWorkOrder({ kind: 'TECHNICIAN', userId: party.technicianUserId }, id))
      .state;
  /** Confirms at `minor` and starts, so a scope change may be asked for. */
  const started = async (minor: number) => {
    await confirm(labor(minor));
    await inTx((tx) => app.commands.startWork(tx, input()));
  };

  beforeEach(async () => {
    world = newWorld(createMemoryObjectStore({ ttlSeconds: 900 }));
    world.minimumPrice = minimum();
    compose();
    party = seedAssignment(world, { appointmentState: 'ARRIVED' });
    id = (
      await inTx((tx) =>
        app.commands.createWorkOrder(tx, {
          actor: user(op()),
          operationId: op(),
          assignmentId: party.assignmentId,
        }),
      )
    ).aggregateId;
    await inTx((tx) => app.commands.acceptWorkOrder(tx, input()));
  });

  test('one cent below is refused with the minimum and writes nothing', async () => {
    const before = await state();
    expect(await outcomeOf(confirm(labor(MINIMUM - 1)))).toEqual(below());
    expect([await versions(), await state()]).toEqual([0, before]);
    const rows = await readAuditEvents(db(), { actorId: party.technicianUserId });
    expect(rows.map((r) => r.action)).not.toContain('work-order.scope.confirm');
  });

  test('exactly the minimum is accepted, and the audit names the version that judged it', async () => {
    expect(await outcomeOf(confirm(labor(MINIMUM)))).toEqual({ code: 'ACCEPTED' });
    expect(await versions()).toBe(1);
    const rows = await readAuditEvents(db(), { actorId: party.technicianUserId });
    const row = rows.find((r) => r.action === 'work-order.scope.confirm');
    expect(JSON.stringify(row)).toContain('service.minimum-job-price');
    // the amount stays out of the audit summary (FIX-SVC-006 D-11)
    // a random id can hold the same digits by chance, so ids are taken out first
    expect(
      JSON.stringify(row).replace(
        /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32,}/gi,
        '<id>',
      ),
    ).not.toContain(String(MINIMUM));
  });

  test.each([MINIMUM + 1, Number.MAX_SAFE_INTEGER])('%i is accepted', async (minor) => {
    expect(await outcomeOf(confirm(labor(minor)))).toEqual({ code: 'ACCEPTED' });
  });

  test('the total counts, not one line: two lines reach the minimum together, exactly and one cent short', async () => {
    const two = (materials: number) => ({
      lines: [
        { kind: 'LABOR', amount: usd(3_333) },
        { kind: 'MATERIALS', amount: usd(materials) },
      ],
      total: usd(3_333 + materials),
    });
    expect(await outcomeOf(confirm(two(1_666)))).toEqual(below());
    expect(await outcomeOf(confirm(two(1_667)))).toEqual({ code: 'ACCEPTED' });
  });

  test.each([true, false, 'absent'] as const)(
    'with no approved amount no minimum applies, in Production too, and the audit says so (placeholders accepted: %s)',
    async (acceptPlaceholderValues) => {
      world.minimumPrice = null;
      compose({ acceptPlaceholderValues });
      expect(await outcomeOf(confirm(labor(1)))).toEqual({ code: 'ACCEPTED' });
      expect(await versions()).toBe(1);
      const rows = await readAuditEvents(db(), { actorId: party.technicianUserId });
      expect(JSON.stringify(rows.find((r) => r.action === 'work-order.scope.confirm'))).toMatch(
        /"policy_version":null/,
      );
      await inTx((tx) => app.commands.startWork(tx, input()));
      expect(await outcomeOf(change(labor(1)))).toEqual({ code: 'ACCEPTED' });
    },
  );

  test.each([
    ['zero', { minimumAmountMinor: 0 }],
    ['a negative amount', { minimumAmountMinor: -1 }],
    ['another currency than the price', { currency: 'EUR' }],
  ])('%s is no usable minimum and refuses', async (_name, fields) => {
    world.minimumPrice = minimum(fields);
    expect(await outcomeOf(confirm(labor(MINIMUM)))).toEqual(NOT_USABLE);
  });

  test('a placeholder acts outside Production and says that it is one', async () => {
    world.minimumPrice = minimum({ placeholder: true });
    expect(await outcomeOf(confirm(labor(MINIMUM - 1)))).toEqual(below(MINIMUM, true));
    expect(world.priceAlerts).toEqual([]);
  });

  test.each([false, 'absent'] as const)(
    'in Production a placeholder is no minimum: the price passes, the audit says why and staff are told (placeholders accepted: %s)',
    async (acceptPlaceholderValues) => {
      world.minimumPrice = minimum({ placeholder: true });
      compose({ acceptPlaceholderValues });
      expect(await outcomeOf(confirm(labor(1)))).toEqual({ code: 'ACCEPTED' });
      const rows = await readAuditEvents(db(), { actorId: party.technicianUserId });
      const row = JSON.stringify(rows.find((r) => r.action === 'work-order.scope.confirm'));
      expect(row).toMatch(/"minimum_price":"PLACEHOLDER_NOT_APPLIED"/);
      expect(row).toMatch(/"policy_version":1/);
      expect(world.priceAlerts).toEqual([`open v1 ${id}`]);
      // an approved amount acts there, and the alert is closed
      world.minimumPrice = minimum();
      world.minimumPolicyVersion = 2;
      await inTx((tx) => app.commands.startWork(tx, input()));
      expect(await outcomeOf(change(labor(MINIMUM - 1)))).toEqual(below());
      expect(await outcomeOf(change(labor(MINIMUM)))).toEqual({ code: 'ACCEPTED' });
      expect(world.priceAlerts).toEqual([`open v1 ${id}`, 'close v1']);
    },
  );

  test('the area of the job reaches the policy for both commands', async () => {
    await started(MINIMUM);
    await change(labor(MINIMUM));
    expect(world.priceDecisions.map((d) => d.scope)).toEqual([
      { geography: { country: 'US', state: 'US-TX' } },
      { geography: { country: 'US', state: 'US-TX' } },
    ]);
  });

  test('the price never reaches the policy: a recorded decision holds ids and a flag', async () => {
    await confirm(labor(7_777));
    expect(world.priceDecisions.map((d) => d.context)).toEqual([
      { work_order_id: id, placeholder_accepted: true },
    ]);
  });

  test('a repeated request is not judged again; a refused one may be sent again with a corrected price', async () => {
    const accepted = op();
    await confirm(labor(MINIMUM), accepted);
    world.minimumPrice = minimum({ minimumAmountMinor: MINIMUM * 2 });
    const decided = world.priceDecisions.length;
    expect(await outcomeOf(confirm(labor(MINIMUM), accepted))).toEqual({ code: 'ACCEPTED' });
    expect([world.priceDecisions.length, await versions()]).toEqual([decided, 1]);
  });

  test('after a refusal the corrected price is accepted, also under the same operation', async () => {
    const same = op();
    expect(await outcomeOf(confirm(labor(MINIMUM - 1), same))).toEqual(below());
    expect(await outcomeOf(confirm(labor(MINIMUM), same))).toEqual({ code: 'ACCEPTED' });
    expect(await versions()).toBe(1);
  });

  test('a later, lower price is judged too: below the minimum the change is refused, at the minimum it is proposed', async () => {
    await started(MINIMUM * 3);
    expect(await outcomeOf(change(labor(MINIMUM - 1)))).toEqual(below());
    expect([await versions(), await state()]).toEqual([1, 'IN_PROGRESS']);
    expect(await outcomeOf(change(labor(MINIMUM)))).toEqual({ code: 'ACCEPTED' });
    expect([await versions(), await state()]).toEqual([2, 'SCOPE_CHANGE_PENDING']);
  });

  test('open owner question: a job approved below a minimum set later cannot be changed at its old price or in between', async () => {
    world.minimumPrice = null;
    await started(4_000);
    world.minimumPrice = minimum();
    for (const minor of [4_000, 4_500]) {
      expect(await outcomeOf(change(labor(minor)))).toEqual(below());
    }
    expect(await outcomeOf(change(labor(MINIMUM)))).toEqual({ code: 'ACCEPTED' });
  });

  test('a minimum raised later binds the next price, never a price already accepted or proposed', async () => {
    await started(MINIMUM);
    const asked = await change(labor(MINIMUM + 1));
    world.minimumPrice = minimum({ minimumAmountMinor: MINIMUM * 2 });
    const pending = (
      asked.data as unknown as {
        scope_change: { id: string; version: number; proposed_scope_version_id: string };
      }
    ).scope_change;
    await inTx((tx) =>
      app.commands.approveScopeChange(tx, {
        actor: user(party.homeownerUserId),
        operationId: op(),
        workOrderId: id,
        scopeChangeId: pending.id,
        expectedChangeVersion: pending.version,
        proposedScopeVersionId: pending.proposed_scope_version_id,
      }),
    );
    expect(await state()).toBe('IN_PROGRESS');
    expect(await outcomeOf(change(labor(MINIMUM * 2 - 1)))).toEqual(below(MINIMUM * 2));
  });

  test('a missing price and a caller who may not act are refused before the minimum is read', async () => {
    expect(await outcomeOf(confirm(undefined))).toMatchObject({
      code: 'SERVICE_PRECONDITION_NOT_MET',
      details: { precondition: 'PRICE_REQUIRED' },
    });
    const stranger = { ...input(labor(1)), actor: user(op()) };
    expect((await outcomeOf(inTx((tx) => app.commands.confirmScope(tx, stranger)))).code).not.toBe(
      'SERVICE_PRICE_BELOW_MINIMUM',
    );
    expect(world.priceDecisions).toEqual([]);
  });
});
