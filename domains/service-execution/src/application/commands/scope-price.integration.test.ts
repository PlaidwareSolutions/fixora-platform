import { randomUUID } from 'node:crypto';

import { money } from '@fixora/money';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { runWithContext } from '@fixora/platform-observability';
import { createMemoryObjectStore } from '@fixora/platform-storage/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { ServiceApplication } from '../../contracts/application.js';
import { createServiceExecutionFacade } from '../../contracts/public.js';
import { useTestDatabase } from '../../infrastructure/repositories/service.test-support.js';
import {
  type Party,
  type World,
  composeFor,
  newWorld,
  op,
  seedAssignment,
  user,
} from './application.test-support.js';

/**
 * FIX-SVC-006 through the composed application on real PostgreSQL (plan section 4; OD-W6-04
 * option A): the technician enters a price with the confirmed scope and with each scope change; it
 * is read back unchanged by every scope query; the homeowner sees both prices and the change between
 * them; approving the version approves exactly its price; a stale approval conflicts and writes
 * nothing; a proposal after a priced version must carry a price; Commerce's facade read returns the
 * current authorised version's price as `Money`.
 */
const usd = (minor: number) => ({ amount_minor: minor, currency: 'USD' });
const FIRST = {
  lines: [
    { kind: 'LABOR', amount: usd(8000) },
    { kind: 'MATERIALS', amount: usd(4550) },
  ],
  total: usd(12550),
};
const CHANGED = {
  lines: [
    { kind: 'LABOR', amount: usd(10000) },
    { kind: 'MATERIALS', amount: usd(4550) },
  ],
  total: usd(14550),
};

async function refusalOf(promise: Promise<unknown>): Promise<{ code: string; details: unknown }> {
  try {
    await promise;
  } catch (error) {
    const e = error as { code?: unknown; details?: unknown };
    if (typeof e.code === 'string') return { code: e.code, details: e.details };
    throw error;
  }
  throw new Error('expected a refusal');
}

describe('FIX-SVC-006: the price on the technician-confirmed scope version', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const db = handle.db;
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      handle.inTx(work),
    );
  // review m2: Commerce reads through the cross-domain facade (contracts/public.ts), on its own transaction
  const facade = () => createServiceExecutionFacade({ database: db() });
  let world: World;
  let app: ServiceApplication;
  const fresh = () => {
    world = newWorld(createMemoryObjectStore({ ttlSeconds: 900 }));
    app = composeFor(db(), world);
  };
  const STAFF = op();
  /** The technician's command input; the price and text are unknown at the boundary. */
  const asTech = (party: Party, workOrderId: string, extra: Record<string, unknown> = {}) =>
    ({
      actor: user(party.technicianUserId),
      operationId: op(),
      workOrderId,
      workDescription: undefined,
      ...extra,
    }) as {
      actor: ReturnType<typeof user>;
      operationId: string;
      workOrderId: string;
      workDescription: unknown;
    };
  const homeowner = (party: Party) => ({
    kind: 'HOMEOWNER' as const,
    userId: party.homeownerUserId,
  });
  const technician = (party: Party) => ({
    kind: 'TECHNICIAN' as const,
    userId: party.technicianUserId,
  });

  async function reviewing(party: Party): Promise<string> {
    const id = (
      await inTx((tx) =>
        app.commands.createWorkOrder(tx, {
          actor: user(STAFF),
          operationId: op(),
          assignmentId: party.assignmentId,
        }),
      )
    ).aggregateId;
    await inTx((tx) => app.commands.acceptWorkOrder(tx, asTech(party, id)));
    return id;
  }

  async function startedWithPrice(party: Party): Promise<string> {
    const id = await reviewing(party);
    await inTx((tx) =>
      app.commands.confirmScope(
        tx,
        asTech(party, id, { workDescription: 'Replace the fan motor.', price: FIRST }),
      ),
    );
    await inTx((tx) => app.commands.startWork(tx, asTech(party, id)));
    return id;
  }

  /** What a refused command must leave untouched. */
  const scopeFingerprint = async (party: Party, id: string) =>
    JSON.stringify([
      await app.queries.getScopeHistory(technician(party), id),
      await app.queries.getWorkOrder(technician(party), id),
    ]);

  test('the confirmed price is written with the version and read back unchanged by every scope read', async () => {
    fresh();
    const party = seedAssignment(world, { appointmentState: 'ARRIVED' });
    const id = await reviewing(party);
    // Commerce's facade read before confirmation: no authorised version yet
    expect(await facade().getApprovedScopeVersion(id)).toMatchObject({ current: null });
    const confirmed = await inTx((tx) =>
      app.commands.confirmScope(
        tx,
        asTech(party, id, { workDescription: 'Replace the fan motor.', price: FIRST }),
      ),
    );
    const expected = { total: usd(12550), lines: FIRST.lines };
    expect(confirmed.data.scope_version).toMatchObject({ price: expected });
    for (const viewer of [technician(party), homeowner(party)]) {
      const current = await app.queries.getCurrentScope(viewer, id);
      expect(current.current?.price).toEqual(expected);
      const history = await app.queries.getScopeHistory(viewer, id);
      expect(history.versions.map((v) => v.price)).toEqual([expected]);
    }
    const lookup = await facade().getApprovedScopeVersion(id);
    expect(lookup).toMatchObject({
      workOrderId: id,
      serviceRequestId: party.requestId,
      assignmentId: party.assignmentId,
      changePending: false,
      current: { versionNumber: 1 },
    });
    expect(lookup?.current?.price?.total).toEqual(money(12550n, 'USD'));
    expect(lookup?.current?.price?.lines.map((l) => [l.kind, l.amount.amountMinor])).toEqual([
      ['LABOR', 8000n],
      ['MATERIALS', 4550n],
    ]);
    expect(await facade().getApprovedScopeVersion(randomUUID())).toBeUndefined();
    expect(await facade().getApprovedScopeVersion('not-a-uuid')).toBeUndefined();
  });

  test('FIX-TECH-021 review MAJOR-1 (OD-SVC-006-03 option C): only the request creator, the technician and the facade read the price; any other household reader, and a creator whose fact cannot be read, read none', async () => {
    fresh();
    const party = seedAssignment(world, { appointmentState: 'ARRIVED' });
    const id = await startedWithPrice(party);
    await inTx((tx) =>
      app.commands.requestScopeChange(
        tx,
        asTech(party, id, { workDescription: 'And the capacitor.', price: CHANGED }),
      ),
    );
    const read = async (viewer: Parameters<typeof app.queries.getCurrentScope>[0]) => {
      const current = await app.queries.getCurrentScope(viewer, id);
      const history = await app.queries.getScopeHistory(viewer, id);
      const status = await app.queries.getCustomerApprovalStatus(viewer, id);
      return {
        current: current.current?.price ?? null,
        history: history.versions.map((v) => v.price),
        pending:
          status.pending === null
            ? null
            : [
                status.pending.base_price,
                status.pending.proposed_price,
                status.pending.price_change,
              ],
        text: history.versions.map((v) => v.work_description),
      };
    };
    const creator = await read(homeowner(party));
    expect(creator.current).toEqual({ total: usd(12550), lines: FIRST.lines });
    expect(creator.history.every((p) => p !== null)).toBe(true);
    expect(creator.pending?.every((p) => p !== null)).toBe(true);
    const tech = await read(technician(party));
    expect(tech.current).toEqual(creator.current);
    expect(tech.history).toEqual(creator.history);
    // another household reader (an owner or a member who did not create the request): the words, no price
    const other = await read({ kind: 'HOMEOWNER', userId: op() });
    expect(other).toEqual({
      current: null,
      history: [null, null],
      pending: [null, null, null],
      text: creator.text,
    });
    // the creator's fact cannot be read: the scope reads withhold the price, never show it (the
    // approval status answers the retryable port error, as FIX-HO-012's decision rights do)
    world.failFulfillment = true;
    const current = await app.queries.getCurrentScope(homeowner(party), id);
    const history = await app.queries.getScopeHistory(homeowner(party), id);
    world.failFulfillment = false;
    expect(current.current?.price).toBeNull();
    expect(history.versions.map((v) => v.price)).toEqual([null, null]);
    // Commerce's facade read is unchanged
    expect((await facade().getApprovedScopeVersion(id))?.current?.price?.total).toEqual(
      money(12550n, 'USD'),
    );
  });

  test('the audit rows say whether a price was entered and in which currency, never the amount (D-11)', async () => {
    fresh();
    const party = seedAssignment(world, { appointmentState: 'ARRIVED' });
    const id = await startedWithPrice(party);
    await inTx((tx) =>
      app.commands.requestScopeChange(
        tx,
        asTech(party, id, { workDescription: 'And the capacitor.', price: CHANGED }),
      ),
    );
    const rows = (await readAuditEvents(db(), { actorId: party.technicianUserId })).filter((r) =>
      ['work-order.scope.confirm', 'work-order.scope-change.request'].includes(r.action),
    );
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      const text = JSON.stringify(row);
      expect(text).toContain('"priced":true');
      expect(text).toContain('"price_currency":"USD"');
      // The row carries random identifiers, and a UUID can contain these digits by chance, so the
      // amount is looked for as a value of its own: not inside a run of hex digits or dashes.
      for (const amount of ['12550', '14550', '8000', '10000', '4550']) {
        expect(text).not.toMatch(new RegExp(`(?<![0-9a-f-])${amount}(?![0-9a-f-])`, 'i'));
      }
    }
  });

  test('a scope change proposes a new version with its own price; the homeowner sees both and the change', async () => {
    fresh();
    const party = seedAssignment(world, { appointmentState: 'ARRIVED' });
    const id = await startedWithPrice(party);
    const requested = await inTx((tx) =>
      app.commands.requestScopeChange(
        tx,
        asTech(party, id, { workDescription: 'And the capacitor.', price: CHANGED }),
      ),
    );
    const change = requested.data.scope_change as {
      id: string;
      version: number;
      proposed_scope_version_id: string;
    };
    const status = await app.queries.getCustomerApprovalStatus(homeowner(party), id);
    expect(status.pending).toMatchObject({
      base_price: { total: usd(12550) },
      proposed_price: { total: usd(14550) },
      price_change: usd(2000),
    });
    // the pending proposal's price is not approved: Commerce still reads the confirmed price
    const pending = await facade().getApprovedScopeVersion(id);
    expect(pending?.changePending).toBe(true);
    expect(pending?.current?.price?.total).toEqual(money(12550n, 'USD'));
    // approving the version approves exactly its price
    await inTx((tx) =>
      app.commands.approveScopeChange(tx, {
        actor: user(party.homeownerUserId),
        operationId: op(),
        workOrderId: id,
        scopeChangeId: change.id,
        expectedChangeVersion: change.version,
        proposedScopeVersionId: change.proposed_scope_version_id,
      }),
    );
    const approved = await facade().getApprovedScopeVersion(id);
    expect(approved).toMatchObject({
      changePending: false,
      current: { scopeVersionId: change.proposed_scope_version_id, versionNumber: 2 },
    });
    expect(approved?.current?.price?.total).toEqual(money(14550n, 'USD'));
    // the confirmed version kept its own price: nothing edited it
    const history = await app.queries.getScopeHistory(homeowner(party), id);
    expect(history.versions.map((v) => v.price?.total)).toEqual([usd(12550), usd(14550)]);
  });

  test('a lower price is a signed change; an equal price a change of zero', async () => {
    fresh();
    const party = seedAssignment(world, { appointmentState: 'ARRIVED' });
    const id = await startedWithPrice(party);
    await inTx((tx) =>
      app.commands.requestScopeChange(
        tx,
        asTech(party, id, {
          workDescription: 'Fan motor only, customer supplies the part.',
          price: { lines: [{ kind: 'LABOR', amount: usd(8000) }], total: usd(8000) },
        }),
      ),
    );
    const status = await app.queries.getCustomerApprovalStatus(homeowner(party), id);
    expect(status.pending?.price_change).toEqual({ amount_minor: -4550, currency: 'USD' });
  });

  test('an approval naming a version other than the pending proposal is stale and writes nothing (invariant 4)', async () => {
    fresh();
    const party = seedAssignment(world, { appointmentState: 'ARRIVED' });
    const id = await startedWithPrice(party);
    const requested = await inTx((tx) =>
      app.commands.requestScopeChange(
        tx,
        asTech(party, id, { workDescription: 'And the capacitor.', price: CHANGED }),
      ),
    );
    const change = requested.data.scope_change as { id: string; version: number };
    const confirmedId = (await app.queries.getScopeHistory(homeowner(party), id)).versions[0]?.id;
    const before = await scopeFingerprint(party, id);
    for (const proposedScopeVersionId of [confirmedId, randomUUID()]) {
      const refused = await refusalOf(
        inTx((tx) =>
          app.commands.approveScopeChange(tx, {
            actor: user(party.homeownerUserId),
            operationId: op(),
            workOrderId: id,
            scopeChangeId: change.id,
            expectedChangeVersion: change.version,
            proposedScopeVersionId,
          }),
        ),
      );
      expect(refused.code).toBe('SERVICE_SCOPE_VERSION_STALE');
    }
    const staleVersion = await refusalOf(
      inTx((tx) =>
        app.commands.approveScopeChange(tx, {
          actor: user(party.homeownerUserId),
          operationId: op(),
          workOrderId: id,
          scopeChangeId: change.id,
          expectedChangeVersion: change.version + 1,
          proposedScopeVersionId: (
            requested.data.scope_change as { proposed_scope_version_id: string }
          ).proposed_scope_version_id,
        }),
      ),
    );
    expect(['VERSION_CONFLICT', 'SERVICE_SCOPE_VERSION_STALE']).toContain(staleVersion.code);
    expect(await scopeFingerprint(party, id)).toBe(before);
    expect((await facade().getApprovedScopeVersion(id))?.current?.price?.total).toEqual(
      money(12550n, 'USD'),
    );
  });

  test('after a priced version, a proposal without a price is PRICE_REQUIRED and writes nothing (D-4)', async () => {
    fresh();
    const party = seedAssignment(world, { appointmentState: 'ARRIVED' });
    const id = await startedWithPrice(party);
    const before = await scopeFingerprint(party, id);
    expect(
      await refusalOf(
        inTx((tx) =>
          app.commands.requestScopeChange(tx, asTech(party, id, { workDescription: 'More work.' })),
        ),
      ),
    ).toEqual({
      code: 'SERVICE_PRECONDITION_NOT_MET',
      details: { precondition: 'PRICE_REQUIRED' },
    });
    expect(await scopeFingerprint(party, id)).toBe(before);
  });

  test('FIX-TECH-021 D-1 (OD-SVC-006-02 B): a confirmation without a price is PRICE_REQUIRED on an unpriced work order too, and writes nothing', async () => {
    fresh();
    const party = seedAssignment(world, { appointmentState: 'ARRIVED' });
    const id = await reviewing(party);
    const before = await scopeFingerprint(party, id);
    const handedOver = world.recorded.length;
    expect(
      await refusalOf(
        inTx((tx) =>
          app.commands.confirmScope(tx, asTech(party, id, { workDescription: 'Inspect only.' })),
        ),
      ),
    ).toEqual({
      code: 'SERVICE_PRECONDITION_NOT_MET',
      details: { precondition: 'PRICE_REQUIRED' },
    });
    // nothing written: no version, no state move, nothing handed to the outbox
    expect(await scopeFingerprint(party, id)).toBe(before);
    expect(world.recorded.length).toBe(handedOver);
    expect(await facade().getApprovedScopeVersion(id)).toMatchObject({ current: null });
    // the read says so: no unpriced confirmation is offered, a priced one is
    expect(await app.queries.getCurrentScope(technician(party), id)).toMatchObject({
      can_confirm_scope: false,
      can_confirm_scope_with_price: true,
    });
  });

  test('an invalid price is SERVICE_REQUEST_INVALID naming the fields, and writes nothing (D-3)', async () => {
    fresh();
    const party = seedAssignment(world, { appointmentState: 'ARRIVED' });
    const id = await reviewing(party);
    const before = await scopeFingerprint(party, id);
    const cases: readonly (readonly [unknown, readonly string[]])[] = [
      [{ ...FIRST, total: usd(12549) }, ['price.total']],
      [{ lines: [{ kind: 'LABOR', amount: usd(0) }], total: usd(0) }, ['price.lines[0].amount']],
      [
        {
          lines: [{ kind: 'LABOR', amount: { amount_minor: 125.5, currency: 'USD' } }],
          total: usd(1),
        },
        ['price.lines[0].amount'],
      ],
      [{ lines: [{ kind: 'FEE', amount: usd(100) }], total: usd(100) }, ['price.lines[0].kind']],
      [
        {
          lines: [{ kind: 'LABOR', amount: { amount_minor: 100, currency: 'EUR' } }],
          total: usd(100),
        },
        ['price.lines[0].amount'],
      ],
      [{ total: usd(100) }, ['price']],
      // review m4: the contract field is not nullable
      [null, ['price']],
      ['125.50', ['price']],
    ];
    for (const [price, fields] of cases) {
      expect(
        await refusalOf(
          inTx((tx) =>
            app.commands.confirmScope(tx, asTech(party, id, { workDescription: 'x', price })),
          ),
        ),
        JSON.stringify(price),
      ).toEqual({ code: 'SERVICE_REQUEST_INVALID', details: { fields } });
    }
    expect(await scopeFingerprint(party, id)).toBe(before);
  });

  test('a technician who may not act is refused before the price is read (lesson 1)', async () => {
    fresh();
    const party = seedAssignment(world, { appointmentState: 'ARRIVED' });
    const id = await reviewing(party);
    const stranger = seedAssignment(world);
    const refused = await refusalOf(
      inTx((tx) =>
        app.commands.confirmScope(tx, {
          actor: user(stranger.technicianUserId),
          operationId: op(),
          workOrderId: id,
          workDescription: 'x',
          price: 'not a price',
        }),
      ),
    );
    expect(refused.code).toBe('SERVICE_ACTOR_NOT_PERMITTED');
  });
});
