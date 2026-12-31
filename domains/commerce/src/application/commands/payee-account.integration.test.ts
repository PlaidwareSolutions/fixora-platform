import { randomUUID } from 'node:crypto';

import { PROVIDER_REJECTED, PROVIDER_UNAVAILABLE } from '@fixora/platform-adapters';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import { type Database, type Transaction, isInsideTransaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { runWithContext } from '@fixora/platform-observability';
import {
  type MarketplacePayoutProvider,
  readPaymentCall,
  registerPaymentProviders,
} from '@fixora/platform-payments';
import {
  type ScriptedPaymentProvider,
  ageTestPaymentCall,
  createScriptedPaymentProvider,
  fail,
  lapseTestPaymentCall,
  scriptedFailure,
  setTestPaymentCall,
  succeed,
} from '@fixora/platform-payments/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import type { CommerceApplication, RecoverPayeeAccountInput } from '../../contracts/application.js';
import {
  appRejection,
  seedReleaseOf,
  useTestDatabase,
} from '../../infrastructure/repositories/commerce.test-support.js';
import {
  type CommandHooks,
  SEEN_BEFORE,
  SETTLED_MEANWHILE,
  type World,
  STAFF,
  composeFor,
  endOf,
  newWorld,
  person,
  twoPeople,
} from './application.test-support.js';

/**
 * G-COM-002-11 (b) (ADR-0019, amendment 2026-12-24, part B; `docs/implementation/G-COM-002-9-plan.md`)
 * on a real PostgreSQL with the scripted provider: a staff member looks for, confirms or asks again for
 * a contractor company's account whose answer was lost. The steps it shares with `RecoverCustomerRecord`
 * are held by that command's suite.
 */
const MADE_AT = new Date('2026-12-24T09:59:58.000Z');
const VALID_UNTIL = new Date('2026-12-24T10:30:00.000Z');
const ADDRESS = 'https://provider.example/onboard/again';
const HOUR = 60 * 60;
const STARTER = randomUUID();

describe('G-COM-002-11: RecoverPayeeAccount', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const db = handle.db;
  const inContext = <T>(work: () => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, work);
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    inContext(() => handle.inTx(work));
  let world: World;
  let fake: ScriptedPaymentProvider;
  let app: CommerceApplication;
  let insideAtCall: boolean[];
  /** What happens elsewhere while the next provider call is on its way. */
  let duringCall: (() => Promise<void>) | undefined;
  /** What happens elsewhere right after the command's own n-th transaction from now has committed. */
  let afterTransaction: { left: number; readonly work: () => Promise<unknown> } | undefined;
  /** What happens elsewhere before the command's transaction that closes this item commits. */
  let beforeClosing: { readonly itemId: string; readonly work: () => Promise<void> } | undefined;

  beforeEach(() => {
    world = newWorld();
    fake = createScriptedPaymentProvider();
    insideAtCall = [];
    duringCall = undefined;
    afterTransaction = undefined;
    beforeClosing = undefined;
    const observed = (name: 'onboardPayee' | 'findPayees') => {
      const method = fake.payouts[name].bind(fake.payouts) as (...a: unknown[]) => unknown;
      return async (...args: unknown[]) => {
        insideAtCall.push(isInsideTransaction());
        const meanwhile = duringCall;
        duringCall = undefined;
        await meanwhile?.();
        return method(...args);
      };
    };
    const payouts = Object.freeze({
      ...fake.payouts,
      provider: fake.payouts.provider,
      onboardPayee: observed('onboardPayee'),
      findPayees: observed('findPayees'),
    }) as unknown as MarketplacePayoutProvider;
    const transaction: Database['transaction'] = async (work) => {
      const value = await db().transaction(async (tx) => {
        const done = await work(tx);
        if (beforeClosing !== undefined) {
          const { rows: closed } = await tx.query(
            "SELECT 1 FROM commerce.reconciliation_items WHERE id = $1 AND status = 'RESOLVED'",
            [beforeClosing.itemId],
          );
          if (closed.length > 0) {
            const { work: elsewhere } = beforeClosing;
            beforeClosing = undefined;
            await elsewhere();
          }
        }
        return done;
      });
      if (afterTransaction !== undefined && (afterTransaction.left -= 1) === 0) {
        const { work: elsewhere } = afterTransaction;
        afterTransaction = undefined;
        await elsewhere();
      }
      return value;
    };
    const database: Database = Object.freeze({ ...db(), transaction });
    app = composeFor(
      database,
      world,
      registerPaymentProviders({ gateway: fake.gateway, payouts }),
      {
        payeeCompanies: { contractorExists: () => Promise.resolve(true) },
      },
    );
  });

  const rows = async <R>(sql: string, params: readonly unknown[] = []): Promise<R[]> =>
    inTx(async (tx: Transaction) => (await tx.query(sql, params as never)).rows as R[]);
  const hooksOf = (itemId: string): CommandHooks => ({
    duringCall: (work) => {
      duringCall = work;
    },
    afterNextCommit: (work) => {
      afterTransaction = { left: 1, work };
    },
    beforeClosing: (work) => {
      beforeClosing = { itemId, work };
    },
  });
  const isWaiting = async () =>
    (
      await rows(
        "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%payee_onboarding_intents%'",
      )
    ).length > 0;

  const items = (company: string) =>
    rows<{
      id: string;
      kind: string;
      status: string;
      version: number;
      resolved_by_user_id: string | null;
    }>(
      `SELECT i.id, i.kind, i.status, i.version, i.resolved_by_user_id
         FROM commerce.reconciliation_items i
         JOIN commerce.reconciliation_item_operations o ON o.reconciliation_item_id = i.id
         JOIN commerce.payee_onboarding_intents a ON a.operation_id = o.operation_id
        WHERE a.payee_organization_id = $1 ORDER BY i.detected_at, i.created_at, i.id`,
      [company],
    );
  const stored = async (company: string) =>
    (
      await rows<{ reference: string }>(
        'SELECT provider_payee_reference AS reference FROM commerce.payee_provider_references WHERE payee_organization_id = $1',
        [company],
      )
    ).map((row) => row.reference);
  const asks = (company: string) =>
    rows<{ operation_id: string; resolution: string | null }>(
      'SELECT operation_id, resolution FROM commerce.payee_onboarding_intents WHERE payee_organization_id = $1 ORDER BY asked_at, created_at',
      [company],
    );
  const start = (company: string) =>
    inContext(() =>
      app.payeeOnboarding.start({
        actor: person(STARTER),
        payeeOrganizationId: company,
        reason: 'the company asked to be paid',
      }),
    );
  const account = (reference: string) =>
    succeed({
      payeeReference: reference,
      onboarding: { url: ADDRESS, expiresAt: VALID_UNTIL },
      occurredAt: MADE_AT,
    });
  const listed = (...references: string[]) =>
    succeed(references.map((reference) => ({ reference, occurredAt: MADE_AT })));

  /** A company whose account's answer was lost, and the item a person then has. */
  async function held() {
    const company = randomUUID();
    fake.scripts.onboardPayee.script(fail(new Error('the answer was lost')));
    await appRejection(start(company));
    const [item] = await items(company);
    const [ask] = await asks(company);
    if (item === undefined || ask === undefined) throw new Error('the company is not held');
    insideAtCall = [];
    const recover = (action: string, more: Partial<RecoverPayeeAccountInput> = {}) =>
      inContext(() =>
        app.payeeAccounts.recover({
          actor: person(STAFF),
          reconciliationItemId: item.id,
          action,
          reason: 'the company called',
          expectedVersion: 1,
          ...more,
        }),
      );
    return {
      company,
      itemId: item.id,
      operationId: ask.operation_id,
      recover,
      reference: `acct_${randomUUID()}`,
    };
  }
  type Held = Awaited<ReturnType<typeof held>>;
  /** Nothing changed: the company is still held by the same open item. */
  async function unchanged({ company, itemId }: Held) {
    expect(await items(company)).toEqual([expect.objectContaining({ id: itemId, status: 'OPEN' })]);
    expect((await asks(company)).map((ask) => ask.resolution)).toEqual([null]);
    expect(await stored(company)).toEqual([]);
  }
  async function settled({ company, reference }: Held) {
    expect(await items(company)).toEqual([
      expect.objectContaining({ status: 'RESOLVED', resolved_by_user_id: STAFF }),
    ]);
    expect((await asks(company)).map((ask) => ask.resolution)).toEqual(['RECORDED']);
    expect(await stored(company)).toEqual([reference]);
  }
  const close = (reconciliationItemId: string, version: number, by = STAFF) =>
    inTx((tx) =>
      app.commands.resolveUnmatchedReconciliationItem(tx, {
        actor: person(by),
        reconciliationItemId,
        reason: 'looked at the provider',
        expectedVersion: version,
      }),
    );

  /** What the audit says the staff member did about the company, in order. */
  const audited = async (company: string) =>
    (await readAuditEvents(db(), { actorId: STAFF }))
      .filter((row) => row.resource_id === company)
      .map((row) => row.action);
  /** The result of the request, as each conflict's audit row says it. */
  const conflictSays = async (company: string) =>
    (await readAuditEvents(db(), { actorId: STAFF }))
      .filter((row) => row.resource_id === company && row.action === 'payee.onboarding.conflict')
      .map((row) => (row.after_summary as { resolution: string | null }).resolution);
  const callOf = async (operationId: string) =>
    (await inTx((tx) => readPaymentCall(tx, operationId)))?.status;
  /** An account that Fixora holds although no provider call is recorded for it. */
  const storeWithoutCall = (company: string, reference: string) =>
    rows(
      `INSERT INTO commerce.payee_provider_references
         (payee_organization_id, provider, provider_payee_reference, recorded_at)
       VALUES ($1, $2, $3, now()) RETURNING id`,
      [company, fake.providers.provider, reference],
    );

  test('the item is announced, and the staff list names its company', async () => {
    const one = await held();
    expect(world.recorded.map(({ facts }) => facts)).toEqual([
      // FIX-CON-013 Part 3: the request itself, before the provider was asked
      [
        expect.objectContaining({
          kind: 'PAYEE_SETUP_REQUESTED',
          payeeOrganizationId: one.company,
        }),
      ],
      [{ kind: 'RECONCILIATION_ITEM_OPENED', reconciliationItemId: one.itemId }],
    ]);
    const { items: shown } = await app.queries.listReconciliationItems('OPEN');
    expect(shown.find((item) => item.id === one.itemId)).toMatchObject({
      payment_id: null,
      payout_id: null,
      payee_organization_id: one.company,
    });
  });

  test('look, then confirm: the account is stored, the item closes under the person, no address is shown', async () => {
    const one = await held();
    fake.scripts.findPayees.script(listed(one.reference), listed(one.reference));
    const looked = await one.recover('LOOK');
    expect(looked).toEqual({
      payee_organization_id: one.company,
      reconciliation_item_id: one.itemId,
      result: 'FOUND',
      provider_created_at: MADE_AT.toISOString(),
      onboarding: null,
    });
    await unchanged(one);
    expect(
      await one.recover('CONFIRM', { providerCreatedAt: looked.provider_created_at }),
    ).toMatchObject({ result: 'RECORDED', onboarding: null });
    await settled(one);
    expect(insideAtCall).toEqual([false, false]);
    expect(fake.scripts.onboardPayee.callCount).toBe(1);
    const audit = (await readAuditEvents(db(), { actorId: STAFF })).filter(
      (row) => row.resource_id === one.company,
    );
    expect(audit.map((row) => row.action)).toEqual([
      'payee.onboarding.look',
      'payee.onboarding.confirm',
      'payee.onboarding.record',
    ]);
    expect(JSON.stringify(audit)).toContain('the company called');
    expect(JSON.stringify([audit, looked])).not.toContain('acct_');
  });

  describe('the company has its account by now, and this older request is still open', () => {
    const own = () => `acct_own_${randomUUID()}`;
    const recordHeld = async (itemId: string) =>
      (await app.queries.listReconciliationItems('OPEN')).items.find((item) => item.id === itemId)
        ?.record_held;

    test('closing its item ends it at once, without another start of the setup', async () => {
      const one = await held();
      expect(await recordHeld(one.itemId)).toBe(false);
      // no account yet: closing would leave the company held with nothing showing it
      expect((await appRejection(close(one.itemId, 1))).details).toEqual({ reason: 'INTENT_OPEN' });
      const first = own();
      await storeWithoutCall(one.company, first);
      expect(await recordHeld(one.itemId)).toBe(true);
      await close(one.itemId, 1);
      expect((await asks(one.company)).map((ask) => ask.resolution)).toEqual(['RECORDED']);
      expect(await items(one.company)).toEqual([
        expect.objectContaining({ id: one.itemId, status: 'RESOLVED', resolved_by_user_id: STAFF }),
      ]);
      expect(await stored(one.company)).toEqual([first]);
      expect(await audited(one.company)).toContain('payee.onboarding.close');
      expect(fake.scripts.onboardPayee.callCount).toBe(1);
    });

    test('not while its answer may still come', async () => {
      const one = await held();
      const first = own();
      let meanwhile: unknown;
      duringCall = async () => {
        await storeWithoutCall(one.company, first);
        meanwhile = (await appRejection(close(one.itemId, 1))).details;
      };
      fake.scripts.onboardPayee.script(account(one.reference));
      await one.recover('REPEAT');
      expect(meanwhile).toEqual({ reason: 'ANSWER_EXPECTED' });
      expect(await stored(one.company)).toEqual([first]);
      // once it came, a person can close all there is
      for (const item of await items(one.company)) {
        if (item.status === 'OPEN') await close(item.id, item.version);
      }
      expect((await asks(one.company)).map((ask) => ask.resolution)).toEqual(['RECORDED']);
    });

    test('two people close it at once: one does, and it ends once', async () => {
      const one = await held();
      await storeWithoutCall(one.company, own());
      const both = await Promise.allSettled([
        close(one.itemId, 1),
        close(one.itemId, 1, randomUUID()),
      ]);
      expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
      expect((await asks(one.company)).map((ask) => ask.resolution)).toEqual(['RECORDED']);
    });
  });

  test('ask again: the identical request goes out under the same id; its address is answered once and kept nowhere', async () => {
    const one = await held();
    fake.scripts.onboardPayee.script(account(one.reference));
    expect(await one.recover('REPEAT')).toMatchObject({
      result: 'RECORDED',
      onboarding: { url: ADDRESS, valid_until: VALID_UNTIL.toISOString() },
    });
    await settled(one);
    const sent = fake.sentInputs('onboardPayee');
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
    expect(insideAtCall).toEqual([false]);
    expect(JSON.stringify(await readAuditEvents(db(), { actorId: STAFF }))).not.toContain(ADDRESS);
    expect((await appRejection(start(one.company))).code).toBe('COMMERCE_PAYEE_ALREADY_ONBOARDED');
  });

  test('whoever released or repeated a payout of the company does not repair its account; another person does (OD-COM-002-06)', async () => {
    const one = await held();
    const [releaser, repeater, another] = [randomUUID(), randomUUID(), randomUUID()];
    await inTx((tx) => seedReleaseOf(tx, one.company, releaser, repeater, fake.providers.provider));
    fake.scripts.findPayees.script(listed(one.reference), listed(one.reference));
    // a look shows no address, so it stays open to them
    const looked = await one.recover('LOOK', { actor: person(releaser) });
    const asks = fake.scripts.onboardPayee.callCount;
    for (const actor of [person(releaser), person(repeater)]) {
      for (const [action, more] of [
        ['CONFIRM', { providerCreatedAt: looked.provider_created_at }],
        ['REPEAT', {}],
      ] as const) {
        expect(await appRejection(one.recover(action, { actor, ...more }))).toMatchObject({
          code: 'COMMERCE_PRECONDITION_NOT_MET',
          details: { precondition: 'PAYOUT_SENT_BY_YOU' },
        });
      }
    }
    expect(fake.scripts.onboardPayee.callCount).toBe(asks);
    await unchanged(one);
    expect(
      await one.recover('CONFIRM', {
        actor: person(another),
        providerCreatedAt: looked.provider_created_at,
      }),
    ).toMatchObject({ result: 'RECORDED' });
  });

  test('who confirms or asks again is kept as a person who set the company up; who only looks is not (OD-COM-002-06)', async () => {
    const isKept = async (company: string, userId: string) =>
      (
        await rows(
          'SELECT 1 FROM commerce.payee_setup_people WHERE payee_organization_id = $1 AND user_id = $2',
          [company, userId],
        )
      ).length === 1;
    const one = await held();
    const [looks, confirms, asksAgain] = [randomUUID(), randomUUID(), randomUUID()];
    fake.scripts.findPayees.script(listed(one.reference), listed(one.reference));
    const looked = await one.recover('LOOK', { actor: person(looks) });
    await one.recover('CONFIRM', {
      actor: person(confirms),
      providerCreatedAt: looked.provider_created_at,
    });
    expect(await isKept(one.company, looks)).toBe(false);
    expect(await isKept(one.company, confirms)).toBe(true);
    // FIX-CON-013 Part 3: the start and the confirmation are announced to the company, a look is not
    const announced = world.recorded.flatMap(({ actor, facts }) =>
      facts.some((fact) => fact.kind === 'PAYEE_SETUP_REQUESTED') ? [actor.id] : [],
    );
    expect(announced).toEqual([expect.any(String), confirms]);
    const two = await held();
    fake.scripts.onboardPayee.script(account(two.reference));
    await two.recover('REPEAT', { actor: person(asksAgain) });
    expect(await isKept(two.company, asksAgain)).toBe(true);
  });

  test('ask again is refused after 23 hours, and nothing is sent', async () => {
    const one = await held();
    await inTx((tx) => ageTestPaymentCall(tx, one.operationId, 23 * HOUR + 1));
    expect(await appRejection(one.recover('REPEAT'))).toMatchObject({
      details: { precondition: 'REPEAT_WINDOW_OVER' },
    });
    expect(fake.scripts.onboardPayee.callCount).toBe(1);
    // and the audit does not say that it was asked again
    expect(
      (await readAuditEvents(db(), { actorId: STAFF })).filter(
        (row) => row.resource_id === one.company,
      ),
    ).toEqual([]);
    await unchanged(one);
  });

  test.each([
    ['its answer is lost too', 'STILL_UNCLEAR', () => fail(new Error('lost again'))],
    [
      'it is not taken',
      'REPEAT_NOT_TAKEN',
      () => scriptedFailure(PROVIDER_UNAVAILABLE, 'onboardPayee'),
    ],
    ['it is refused', 'REPEAT_REFUSED', () => scriptedFailure(PROVIDER_REJECTED, 'onboardPayee')],
  ])(
    'ask again when %s: the first request stays unclear, and no address is shown',
    async (_, result, answer) => {
      const one = await held();
      fake.scripts.onboardPayee.script(answer());
      expect(await one.recover('REPEAT')).toMatchObject({ result, onboarding: null });
      await unchanged(one);
    },
  );

  test.each([
    ['none', 'NONE', () => listed()],
    ['two', 'SEVERAL', () => listed('acct_a', 'acct_b')],
  ])('confirming with %s found changes nothing', async (_, result, list) => {
    const one = await held();
    fake.scripts.findPayees.script(list());
    expect(
      await one.recover('CONFIRM', { providerCreatedAt: MADE_AT.toISOString() }),
    ).toMatchObject({ result });
    await unchanged(one);
  });

  test('an account that another company already has is not stored, and its own late answer goes to a person', async () => {
    const holder = await held();
    fake.scripts.onboardPayee.script(account(holder.reference));
    await holder.recover('REPEAT');
    const one = await held();
    const confirm = () => one.recover('CONFIRM', { providerCreatedAt: MADE_AT.toISOString() });
    fake.scripts.findPayees.script(listed(holder.reference));
    expect(await confirm()).toMatchObject({ result: 'TAKEN' });
    await unchanged(one);
    await inTx((tx) =>
      setTestPaymentCall(tx, one.operationId, { ANSWERED_BY_A_READ: holder.reference }),
    );
    fake.scripts.findPayees.script(listed(holder.reference));
    expect(await confirm()).toMatchObject({ result: 'CONFLICT' });
    expect((await items(one.company)).map(({ kind, status }) => ({ kind, status }))).toEqual([
      { kind: 'PROVIDER_OUTCOME_UNKNOWN', status: 'RESOLVED' },
      { kind: 'PROVIDER_ANSWER_CONFLICT', status: 'OPEN' },
    ]);
    expect(await stored(one.company)).toEqual([]);
    await settled(holder);
  });

  test('an account stored for another company without a provider call is taken, also when it was stored just before the confirmation', async () => {
    const one = await held();
    fake.scripts.findPayees.script(...Array.from({ length: 3 }, () => listed(one.reference)));
    const confirm = () => one.recover('CONFIRM', { providerCreatedAt: MADE_AT.toISOString() });
    // after the search, before the call record is settled
    afterTransaction = { left: 3, work: () => storeWithoutCall(randomUUID(), one.reference) };
    expect(await confirm()).toMatchObject({ result: 'TAKEN' });
    expect(await one.recover('LOOK')).toMatchObject({ result: 'TAKEN', provider_created_at: null });
    expect(await confirm()).toMatchObject({ result: 'TAKEN' });
    await unchanged(one);
    expect(await callOf(one.operationId)).toBe('UNKNOWN');
  });

  test('a company that already has another account, stored without a provider call: it is never replaced, and the request stays unsettled', async () => {
    const one = await held();
    const other = `acct_${randomUUID()}`;
    await storeWithoutCall(one.company, other);
    fake.scripts.findPayees.script(listed(one.reference), listed(one.reference));
    expect(await one.recover('LOOK')).toMatchObject({ result: 'TAKEN' });
    expect(
      await one.recover('CONFIRM', { providerCreatedAt: MADE_AT.toISOString() }),
    ).toMatchObject({ result: 'TAKEN' });
    expect(await callOf(one.operationId)).toBe('UNKNOWN');
    expect((await asks(one.company)).map((ask) => ask.resolution)).toEqual([null]);
    expect(await stored(one.company)).toEqual([other]);
  });

  test('asking again sends nothing while the company already has an account, stored without a provider call', async () => {
    const one = await held();
    const other = `acct_${randomUUID()}`;
    await storeWithoutCall(one.company, other);
    expect(await one.recover('REPEAT')).toMatchObject({ result: 'TAKEN', onboarding: null });
    expect(fake.scripts.onboardPayee.callCount).toBe(1);
    expect(await callOf(one.operationId)).toBe('UNKNOWN');
    expect((await asks(one.company)).map((ask) => ask.resolution)).toEqual([null]);
    expect((await items(one.company)).map(({ status }) => status)).toEqual(['OPEN']);
    expect(await stored(one.company)).toEqual([other]);
  });

  test('two people find the same conflict: it is audited once', async () => {
    const holder = await held();
    fake.scripts.onboardPayee.script(account(holder.reference));
    await holder.recover('REPEAT');
    const one = await held();
    await inTx((tx) =>
      setTestPaymentCall(tx, one.operationId, { ANSWERED_BY_A_READ: holder.reference }),
    );
    let second: string | undefined;
    afterTransaction = {
      left: 1,
      work: async () => {
        second = (await one.recover('CONFIRM')).result;
      },
    };
    expect(await one.recover('CONFIRM')).toMatchObject({ result: 'CONFLICT' });
    expect(second).toBe('CONFLICT');
    expect(await audited(one.company)).toEqual([
      'payee.onboarding.confirm',
      'payee.onboarding.confirm',
      'payee.onboarding.conflict',
    ]);
    expect(await conflictSays(one.company)).toEqual([null]);
  });

  test('the very account that was found is already stored for this company: confirming ends the request', async () => {
    const one = await held();
    await storeWithoutCall(one.company, one.reference);
    fake.scripts.findPayees.script(listed(one.reference));
    expect(
      await one.recover('CONFIRM', { providerCreatedAt: MADE_AT.toISOString() }),
    ).toMatchObject({ result: 'RECORDED' });
    await settled(one);
  });

  test("a repeat's own answer names an account stored without a provider call: a person is told, no address is shown", async () => {
    const one = await held();
    await storeWithoutCall(randomUUID(), one.reference);
    fake.scripts.onboardPayee.script(account(one.reference));
    expect(await one.recover('REPEAT')).toMatchObject({ result: 'CONFLICT', onboarding: null });
    expect((await items(one.company)).map(({ kind, status }) => ({ kind, status }))).toEqual([
      { kind: 'PROVIDER_OUTCOME_UNKNOWN', status: 'RESOLVED' },
      { kind: 'PROVIDER_ANSWER_CONFLICT', status: 'OPEN' },
    ]);
    expect(await stored(one.company)).toEqual([]);
  });

  test('an answer that arrived meanwhile is stored after 23 hours too: confirming then needs no time', async () => {
    const one = await held();
    await inTx((tx) => ageTestPaymentCall(tx, one.operationId, 23 * HOUR + 1));
    expect(await appRejection(one.recover('CONFIRM'))).toMatchObject({
      details: { fields: ['provider_created_at'] },
    });
    await inTx((tx) =>
      setTestPaymentCall(tx, one.operationId, { ANSWERED_BY_A_READ: one.reference }),
    );
    expect(await one.recover('LOOK')).toMatchObject({ result: 'ANSWERED' });
    expect(await one.recover('CONFIRM')).toMatchObject({ result: 'RECORDED', onboarding: null });
    await settled(one);
    expect(fake.scripts.findPayees.callCount).toBe(0);
    expect(fake.scripts.onboardPayee.callCount).toBe(1);
  });

  test('the first request turns out not to have been taken while a person has the item: closing the item ends it, and the company is asked for anew', async () => {
    const company = randomUUID();
    // its lease ends while it is on its way, a person gets the item, and then it was not taken
    duringCall = async () => {
      const [ask] = await asks(company);
      await inTx((tx) => lapseTestPaymentCall(tx, ask?.operation_id ?? ''));
      await appRejection(start(company));
    };
    fake.scripts.onboardPayee.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'onboardPayee'));
    await appRejection(start(company));
    const [item] = await items(company);
    expect(item).toMatchObject({ kind: 'PROVIDER_OUTCOME_UNKNOWN', status: 'OPEN' });
    const itemId = item?.id ?? '';
    const [ask] = await asks(company);
    const recover = (action: string) =>
      inContext(() =>
        app.payeeAccounts.recover({
          actor: person(STAFF),
          reconciliationItemId: itemId,
          action,
          reason: 'the company called',
          expectedVersion: 1,
        }),
      );
    expect(await recover('LOOK')).toMatchObject({ result: 'NOT_TAKEN' });
    expect((await appRejection(start(company))).code).toBe('COMMERCE_PAYEE_ONBOARDING_HELD');
    // while the same request may be sent again, that is the way on, and the item stays
    expect(await appRejection(close(itemId, 1))).toMatchObject({
      details: { reason: 'INTENT_OPEN' },
    });
    fake.scripts.onboardPayee.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'onboardPayee'));
    expect(await recover('REPEAT')).toMatchObject({ result: 'NOT_TAKEN' });
    await inTx((tx) => ageTestPaymentCall(tx, ask?.operation_id ?? '', 23 * HOUR + 1));
    expect(await appRejection(recover('REPEAT'))).toMatchObject({
      details: { precondition: 'REPEAT_WINDOW_OVER' },
    });
    expect((await close(itemId, 1)).data.reconciliation_item.status).toBe('RESOLVED');
    expect((await asks(company)).map((one) => one.resolution)).toEqual(['NOT_APPLIED']);
    expect(await audited(company)).toEqual([
      'payee.onboarding.look',
      'payee.onboarding.repeat',
      'payee.onboarding.close',
    ]);
    const reference = `acct_${randomUUID()}`;
    fake.scripts.onboardPayee.script(account(reference));
    await start(company);
    expect(await stored(company)).toEqual([reference]);
    const sent = fake.sentInputs('onboardPayee');
    expect(sent).toHaveLength(3);
    expect(sent[1]).toEqual(sent[0]);
    expect(sent[2]).not.toEqual(sent[0]);
  });

  test("the company's request was ended just before its next try: nothing goes out under it", async () => {
    const company = randomUUID();
    fake.scripts.onboardPayee.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'onboardPayee'));
    await appRejection(start(company));
    afterTransaction = {
      left: 1,
      work: () =>
        rows(
          `UPDATE commerce.payee_onboarding_intents
              SET resolution = 'NOT_APPLIED', resolved_at = asked_at WHERE payee_organization_id = $1`,
          [company],
        ),
    };
    expect((await appRejection(start(company))).code).toBe('COMMERCE_PAYEE_ONBOARDING_UNAVAILABLE');
    expect(afterTransaction).toBeUndefined();
    expect(fake.scripts.onboardPayee.callCount).toBe(1);
  });

  test('another account was stored just before this one: it is never replaced, and a person is told', async () => {
    const one = await held();
    await inTx((tx) =>
      setTestPaymentCall(tx, one.operationId, { ANSWERED_BY_A_READ: one.reference }),
    );
    const other = `acct_${randomUUID()}`;
    fake.scripts.findPayees.script(listed(one.reference));
    afterTransaction = {
      left: 4,
      work: () =>
        inTx(async (tx) => {
          await tx.query(
            `INSERT INTO commerce.payee_provider_references
               (payee_organization_id, provider, provider_payee_reference, recorded_at)
             VALUES ($1, $2, $3, now())`,
            [one.company, fake.providers.provider, other],
          );
          await tx.query(
            `UPDATE commerce.payee_onboarding_intents
                SET resolution = 'RECORDED', resolved_at = asked_at WHERE operation_id = $1`,
            [one.operationId],
          );
        }),
    };
    expect(
      await one.recover('CONFIRM', { providerCreatedAt: MADE_AT.toISOString() }),
    ).toMatchObject({ result: 'CONFLICT' });
    expect((await items(one.company)).map(({ kind, status }) => ({ kind, status }))).toEqual([
      { kind: 'PROVIDER_OUTCOME_UNKNOWN', status: 'RESOLVED' },
      { kind: 'PROVIDER_ANSWER_CONFLICT', status: 'OPEN' },
    ]);
    expect(await stored(one.company)).toEqual([other]);
    expect(await conflictSays(one.company)).toEqual(['RECORDED']);
  });

  test('two different answers: neither is stored, this item closes and a new one is announced', async () => {
    const one = await held();
    world.recorded.length = 0;
    duringCall = () =>
      inTx((tx) => setTestPaymentCall(tx, one.operationId, { ANSWERED_BY_A_READ: 'acct_other' }));
    fake.scripts.onboardPayee.script(account(one.reference));
    expect(await one.recover('REPEAT')).toMatchObject({ result: 'CONFLICT', onboarding: null });
    const after = await items(one.company);
    expect(after.map(({ kind, status }) => ({ kind, status }))).toEqual([
      { kind: 'PROVIDER_OUTCOME_UNKNOWN', status: 'RESOLVED' },
      { kind: 'PROVIDER_ANSWER_CONFLICT', status: 'OPEN' },
    ]);
    expect(await stored(one.company)).toEqual([]);
    expect(JSON.stringify(world.recorded)).toContain(after[1]?.id);
    expect(await audited(one.company)).toEqual([
      'payee.onboarding.repeat',
      'payee.onboarding.conflict',
    ]);
    expect((await appRejection(start(one.company))).code).toBe('COMMERCE_PAYEE_ONBOARDING_HELD');
    expect(
      await appRejection(one.recover('LOOK', { reconciliationItemId: after[1]?.id })),
    ).toMatchObject({ details: { reason: 'NOT_RECOVERABLE' } });
  });

  test("the lost answer arrives while a person's confirmation is being stored, and names another account: the conflict stays open", async () => {
    const company = randomUUID();
    let confirmation: Promise<{ readonly result: string }> | undefined;
    let answerApplied = (): void => undefined;
    const applied = new Promise<void>((resolve) => {
      answerApplied = resolve;
    });
    // the first request is still on its way when its lease ends, and a person gets the item
    duringCall = async () => {
      const [ask] = await asks(company);
      await inTx((tx) => lapseTestPaymentCall(tx, ask?.operation_id ?? ''));
      await appRejection(start(company));
      const [item] = await items(company);
      expect(item).toMatchObject({ kind: 'PROVIDER_OUTCOME_UNKNOWN', status: 'OPEN' });
      fake.scripts.findPayees.script(listed(`acct_${randomUUID()}`));
      await new Promise<void>((settledAtCall) => {
        // the call record holds the confirmed account; Commerce has not stored it yet
        afterTransaction = {
          left: 4,
          work: async () => {
            settledAtCall();
            await applied;
          },
        };
        confirmation = inContext(() =>
          app.payeeAccounts.recover({
            actor: person(STAFF),
            reconciliationItemId: item?.id,
            action: 'CONFIRM',
            reason: 'the company called',
            expectedVersion: 1,
            providerCreatedAt: MADE_AT.toISOString(),
          }),
        );
      });
    };
    fake.scripts.onboardPayee.script(account(`acct_${randomUUID()}`));
    expect((await appRejection(start(company))).code).toBe('COMMERCE_PAYEE_ONBOARDING_HELD');
    answerApplied();
    expect(await confirmation).toMatchObject({ result: 'CONFLICT', onboarding: null });
    expect((await items(company)).map(({ kind, status }) => ({ kind, status }))).toEqual([
      { kind: 'PROVIDER_OUTCOME_UNKNOWN', status: 'RESOLVED' },
      { kind: 'PROVIDER_ANSWER_CONFLICT', status: 'OPEN' },
    ]);
    expect(await stored(company)).toEqual([]);
    expect((await appRejection(start(company))).code).toBe('COMMERCE_PAYEE_ONBOARDING_HELD');
  });

  test.each([
    ['while the provider is asked', 'IN_PROGRESS'],
    // the call record has the answer, but never the address (ADR-0019 PC-8)
    ['after their own checks, once the first has finished', 'RECORDED'],
    ['while the first is storing the answer', SETTLED_MEANWHILE],
    ['after the first has finished', SEEN_BEFORE],
  ] as const)(
    'two people ask again, the second %s: one request, one account, one address',
    async (when, told) => {
      const one = await held();
      fake.scripts.onboardPayee.script(account(one.reference));
      const addresses: unknown[] = [];
      const ask = async () => {
        const answer = await one.recover('REPEAT');
        if (answer.onboarding !== null) addresses.push(answer.onboarding);
        return answer;
      };
      expect(await twoPeople(when, ask, hooksOf(one.itemId), isWaiting)).toEqual([
        'RECORDED',
        told,
      ]);
      // the lost first request, and one more
      expect(fake.scripts.onboardPayee.callCount).toBe(2);
      expect(addresses).toEqual([{ url: ADDRESS, valid_until: VALID_UNTIL.toISOString() }]);
      await settled(one);
    },
  );

  test('two people ask again at the same moment, eight times: every order is one of those four', async () => {
    for (let round = 0; round < 8; round += 1) {
      const one = await held();
      const before = fake.scripts.onboardPayee.callCount;
      fake.scripts.onboardPayee.script(account(one.reference));
      const both = await Promise.all([endOf(one.recover('REPEAT')), endOf(one.recover('REPEAT'))]);
      expect(both).toContain('RECORDED');
      both.splice(both.indexOf('RECORDED'), 1);
      expect(['IN_PROGRESS', 'RECORDED', SETTLED_MEANWHILE, SEEN_BEFORE]).toContainEqual(both[0]);
      expect(both).toHaveLength(1);
      expect(fake.scripts.onboardPayee.callCount - before).toBe(1);
      await settled(one);
    }
  });

  test('every refusal comes before any provider call and writes nothing', async () => {
    const one = await held();
    const member = randomUUID();
    world.memberships.set(member, [one.company]);
    // an item no onboarding request owns
    const other = randomUUID();
    await rows(
      `INSERT INTO commerce.reconciliation_items
         (id, kind, status, currency, difference_minor, provider_event_id, detected_at, version)
       SELECT $1, kind, status, currency, difference_minor, provider_event_id, detected_at, 1
         FROM commerce.reconciliation_items WHERE id = $2 RETURNING id`,
      [other, one.itemId],
    );
    const refusals: readonly [Partial<RecoverPayeeAccountInput>, object][] = [
      [{ actor: person(member) }, { code: 'COMMERCE_ACTOR_NOT_PERMITTED' }],
      [{ action: 'DELETE' }, { details: { fields: ['action'] } }],
      [{ reason: ' ' }, { code: 'COMMERCE_REQUEST_INVALID' }],
      [{ expectedVersion: undefined }, { details: { fields: ['expected_version'] } }],
      [{ expectedVersion: 2 }, { details: { current_version: 1 } }],
      [{ action: 'CONFIRM' }, { details: { fields: ['provider_created_at'] } }],
      [{ reconciliationItemId: randomUUID() }, { code: 'COMMERCE_RECONCILIATION_ITEM_NOT_FOUND' }],
      [{ reconciliationItemId: other }, { code: 'COMMERCE_RECONCILIATION_ITEM_NOT_FOUND' }],
    ];
    for (const [change, refusal] of refusals) {
      expect(await appRejection(one.recover('LOOK', change))).toMatchObject(refusal);
    }
    expect(fake.scripts.findPayees.callCount).toBe(0);
    expect(fake.scripts.onboardPayee.callCount).toBe(1);
    expect(await readAuditEvents(db(), { actorId: member })).toEqual([]);
    await unchanged(one);
  });

  test('closing by hand: refused while the request is open and to a member of the company, allowed once it ended', async () => {
    const one = await held();
    expect(await appRejection(close(one.itemId, 1))).toMatchObject({
      details: { reason: 'INTENT_OPEN' },
    });
    await unchanged(one);
    // the lost answer came after all, and it was a refusal
    await rows(
      `UPDATE commerce.payee_onboarding_intents SET resolution = 'NOT_APPLIED', resolved_at = asked_at
        WHERE operation_id = $1`,
      [one.operationId],
    );
    expect((await appRejection(start(one.company))).code).toBe('COMMERCE_PAYEE_ONBOARDING_HELD');
    const member = randomUUID();
    world.memberships.set(member, [one.company]);
    expect((await appRejection(close(one.itemId, 1, member))).code).toBe(
      'COMMERCE_ACTOR_NOT_PERMITTED',
    );
    expect((await close(one.itemId, 1)).data.reconciliation_item).toMatchObject({
      status: 'RESOLVED',
      resolved_by_user_id: STAFF,
    });
    // the company may be onboarded again, under a new request
    fake.scripts.onboardPayee.script(account(one.reference));
    await start(one.company);
    expect(await stored(one.company)).toEqual([one.reference]);
  });
});
