import { randomUUID } from 'node:crypto';

import type { Money } from '@fixora/money';
import {
  PROVIDER_OUTCOME_UNKNOWN,
  PROVIDER_REJECTED,
  PROVIDER_UNAVAILABLE,
} from '@fixora/platform-adapters';
import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { isAppError } from '@fixora/platform-errors';
import { runWithContext } from '@fixora/platform-observability';
import {
  readPaymentWebhook,
  registerPaymentProviders,
  settleCallFromWebhook,
} from '@fixora/platform-payments';
import {
  type ScriptedPaymentProvider,
  createScriptedPaymentProvider,
  paymentWebhookData,
  recordTestWebhookReceipt,
  scriptedFailure,
  succeed,
  verifiedPaymentWebhook,
} from '@fixora/platform-payments/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { useTestDatabase } from '../../infrastructure/repositories/commerce.test-support.js';
import {
  type Job,
  type World,
  STAFF,
  TEST_FEE_BPS,
  approveChange,
  composeFor,
  followUpOf,
  newWorld,
  person,
  seedJob,
  seedProfile,
  usd,
  type TestApplication as CommerceApplication,
} from './application.test-support.js';

/**
 * FIX-HO-013 H-5: `hold_raise` of the payer's status read against what `AdjustAuthorization` then
 * does. A real PostgreSQL and the scripted provider. Every state is read first and the command is
 * tried at the version that read gave, so a statement that promises too much or too little fails.
 */
const RAISED = usd(15_000n);

describe('FIX-HO-013 H-5: the status read states what a raise would do', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      handle.inTx(work),
    );
  let world: World;
  let fake: ScriptedPaymentProvider;
  let app: CommerceApplication;
  let job: Job;

  beforeEach(() => {
    world = newWorld();
    world.now = new Date();
    world.policies.set('commerce.platform-fee', {
      version: 1,
      values: { feeRateBps: TEST_FEE_BPS },
    });
    fake = createScriptedPaymentProvider();
    app = composeFor(handle.db(), world, fake.providers);
    job = seedJob(world);
  });

  const read = async (as = job.payerUserId, from = app) => {
    const { payment } = await from.queries.getPaymentStatus(
      { kind: 'payer', userId: as },
      job.workOrderId,
    );
    if (payment === null) throw new Error('the work order has a payment');
    return payment;
  };
  const ask = async (as = job.payerUserId) => {
    const { id, version } = await read();
    return inTx((tx) =>
      app.commands.adjustAuthorization(tx, {
        actor: person(as),
        paymentId: id,
        expectedVersion: version,
      }),
    );
  };
  const answered = (amount: Money, reference = `pi_${randomUUID()}`) =>
    succeed({
      status: 'SUCCEEDED',
      providerReference: reference,
      amount,
      occurredAt: new Date(),
    } as never);

  const declined = () =>
    succeed({ status: 'DECLINED', reason: 'CARD_DECLINED', occurredAt: new Date() } as never);

  /** A payment that is created and not held yet. */
  async function created(): Promise<void> {
    await inTx((tx) => seedProfile(tx, job, fake.providers.provider));
    await inTx((tx) =>
      app.commands.createPayment(tx, {
        actor: person(job.payerUserId),
        workOrderId: job.workOrderId,
      }),
    );
  }
  /** The same, with the approved price held on the card. */
  async function held(reference?: string): Promise<void> {
    await created();
    const { id, version } = await read();
    const asked = await inTx((tx) =>
      app.commands.authorizePayment(tx, {
        actor: person(job.payerUserId),
        paymentId: id,
        expectedVersion: version,
        paymentMethodReference: 'pm_test_1',
      }),
    );
    fake.scripts.authorize.script(answered(job.price, reference));
    expect((await app.providerCalls.advance(followUpOf(asked))).kind).toBe('APPLIED');
  }
  /** The command, refused, with the reason it gives. */
  async function refusal(): Promise<unknown> {
    const error: unknown = await ask().then(
      () => undefined,
      (thrown: unknown) => thrown,
    );
    if (!isAppError(error)) throw new Error('the raise was not refused', { cause: error });
    return error.details?.precondition ?? error.details?.rule ?? error.details?.reason;
  }

  test('nothing is held yet, or the approved price is held: null, and the command refuses', async () => {
    await created();
    expect((await read()).hold_raise).toBeNull();
    await expect(ask()).rejects.toMatchObject({ code: 'COMMERCE_OPERATION_NOT_ALLOWED_IN_STATE' });

    job = seedJob(world);
    await held();
    expect((await read()).hold_raise).toBeNull();
    expect(await refusal()).toBe('SCOPE_VERSION_ALREADY_HELD');
  });

  test.each([
    ['equal', (price: Money) => price],
    ['lower', () => usd(100n)],
  ])(
    'OD-COM-003-02: an approved price that is %s offers nothing, and the command refuses',
    async (_, to) => {
      await held();
      approveChange(world, job, to(job.price));
      expect((await read()).hold_raise).toBeNull();
      expect(await refusal()).toBe('HOLD_NOT_RAISED');
    },
  );

  describe('G-COM-005-33: extra work was approved in another tab after the page was read', () => {
    const seenNow = () => world.scopes.get(job.workOrderId)?.current?.scopeVersionId;
    const authorize = async (scopeVersionId: unknown) => {
      const { id, version } = await read();
      return inTx((tx) =>
        app.commands.authorizePayment(tx, {
          actor: person(job.payerUserId),
          paymentId: id,
          expectedVersion: version,
          scopeVersionId,
          paymentMethodReference: 'pm_test_1',
        }),
      );
    };
    const raise = async (scopeVersionId: unknown) => {
      const { id, version } = await read();
      return inTx((tx) =>
        app.commands.adjustAuthorization(tx, {
          actor: person(job.payerUserId),
          paymentId: id,
          expectedVersion: version,
          scopeVersionId,
        }),
      );
    };

    test('the payment did not change, so its version says nothing: the hold is refused, and asked again for what is shown now it is made', async () => {
      await created();
      const before = await read();
      const seen = seenNow();
      approveChange(world, job, RAISED);
      expect(await read()).toEqual(before);
      await expect(authorize(seen)).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
      expect(await read()).toEqual(before);

      fake.scripts.authorize.script(answered(RAISED));
      await app.providerCalls.advance(followUpOf(await authorize(seenNow())));
      expect(fake.sentInputs('authorize')).toMatchObject([{ amount: RAISED }]);
    });

    test('the same for raising the hold', async () => {
      await held();
      approveChange(world, job, RAISED);
      const seen = seenNow();
      const before = await read();
      approveChange(world, job, usd(20_000n));
      await expect(raise(seen)).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
      expect(await read()).toEqual(before);
      expect(fake.sentInputs('adjustAuthorization')).toHaveLength(0);
      await expect(raise(seenNow())).resolves.toBeDefined();
    });

    test('what was seen is a scope version, or the request is not valid', async () => {
      await created();
      await expect(authorize('150')).rejects.toMatchObject({ code: 'COMMERCE_REQUEST_INVALID' });
      // `null` is what the retired first versions say: nothing was seen
      await expect(authorize(null)).rejects.toMatchObject({ code: 'COMMERCE_REQUEST_INVALID' });
      expect(fake.sentInputs('authorize')).toHaveLength(0);
    });

    test('the same for raising the hold: nothing seen, nothing asked', async () => {
      await held();
      approveChange(world, job, RAISED);
      await expect(raise(null)).rejects.toMatchObject({ code: 'COMMERCE_REQUEST_INVALID' });
      expect(fake.sentInputs('adjustAuthorization')).toHaveLength(0);
    });
  });

  test('NEEDED, WAITING while asked, and null once the new total is held', async () => {
    const reference = `pi_${randomUUID()}`;
    await held(reference);
    approveChange(world, job, RAISED);
    const needed = await read();
    expect(needed.hold_raise).toBe('NEEDED');
    // reading changes nothing: a reload gives the same version, so the same request key
    expect(await read()).toEqual(needed);

    const asked = await ask();
    const waiting = await read();
    expect(waiting.hold_raise).toBe('WAITING');
    expect(waiting.version).toBeGreaterThan(needed.version);
    expect(await refusal()).toBe('EARLIER_REQUEST_UNDECIDED');

    // the provider raises the hold under the reference it has
    fake.scripts.adjustAuthorization.script(answered(RAISED, reference));
    expect((await app.providerCalls.advance(followUpOf(asked))).kind).toBe('APPLIED');
    expect((await read()).hold_raise).toBeNull();
    expect(fake.sentInputs('adjustAuthorization')).toHaveLength(1);
    expect(fake.sentInputs('capture')).toHaveLength(0);
    // it is the same hold, raised: no earlier one is left beside it
    const raised = await app.queries.getPaymentAsStaff(needed.id);
    expect(raised.intents.map((i) => i.replaces_hold)).toEqual([undefined, undefined]);
    expect(raised.authorizations.map((a) => a.replaces_hold)).toEqual([undefined, undefined]);
  });

  test('NOT_RAISED after a decline: the earlier hold stays, nothing is charged, and it may be asked again', async () => {
    await held();
    approveChange(world, job, RAISED);
    fake.scripts.adjustAuthorization.script(declined());
    await app.providerCalls.advance(followUpOf(await ask()));

    const after = await read();
    expect(after).toMatchObject({ state: 'AUTHORIZED', hold_raise: 'NOT_RAISED' });
    const payment = await app.queries.getPayment(
      { kind: 'payer', userId: job.payerUserId },
      after.id,
    );
    expect(payment.authorizations).toHaveLength(1);
    expect(payment.capture).toBeNull();

    const again = await ask();
    expect((await read()).hold_raise).toBe('WAITING');
    // after a declined raise a new hold is asked for instead (ADR-0023 RH-11)
    fake.scripts.replaceAuthorization.script(answered(RAISED));
    expect((await app.providerCalls.advance(followUpOf(again))).kind).toBe('APPLIED');
    expect((await read()).hold_raise).toBeNull();
  });

  test('a further approved change after a declined raise is a new question: NEEDED', async () => {
    await held();
    approveChange(world, job, RAISED);
    fake.scripts.adjustAuthorization.script(declined());
    await app.providerCalls.advance(followUpOf(await ask()));
    approveChange(world, job, usd(18_000n));
    expect((await read()).hold_raise).toBe('NEEDED');
    expect((await ask()).followUp).toBeDefined();
  });

  test.each([
    ['the provider was not reached', PROVIDER_UNAVAILABLE],
    ['the answer was lost', PROVIDER_OUTCOME_UNKNOWN],
    ['the provider refused the request', PROVIDER_REJECTED],
  ])(
    '%s: never NEEDED again by itself, and the statement is what the command does',
    async (_, how) => {
      await held();
      approveChange(world, job, RAISED);
      fake.scripts.adjustAuthorization.script(scriptedFailure(how, 'adjustAuthorization'));
      await app.providerCalls.advance(followUpOf(await ask()));
      const { hold_raise } = await read();
      if (how === PROVIDER_REJECTED) {
        expect(hold_raise).toBe('NOT_RAISED');
        expect((await ask()).followUp).toBeDefined();
      } else {
        expect(hold_raise).toBe('CHECKING');
        expect(await refusal()).toBe('EARLIER_REQUEST_UNDECIDED');
      }
    },
  );

  test('G-HO-013-H5-2: a provider that raises no hold: staff are told, and neither total is charged', async () => {
    await held();
    approveChange(world, job, RAISED);
    fake.scripts.adjustAuthorization.script(
      scriptedFailure(PROVIDER_REJECTED, 'adjustAuthorization'),
    );
    await app.providerCalls.advance(followUpOf(await ask()));
    const { id, version, state, hold_raise } = await read();
    // the payer reads that nothing confirms the new total, and where to get help
    expect({ state, hold_raise }).toEqual({ state: 'AUTHORIZED', hold_raise: 'NOT_RAISED' });
    const staff = await app.queries.getPaymentAsStaff(id);
    expect(staff.reconciliation_items).toMatchObject([
      { kind: 'PROVIDER_NOT_APPLIED', status: 'OPEN' },
    ]);
    expect(staff.authorizations).toHaveLength(1);
    await expect(
      inTx((tx) =>
        app.commands.capturePayment(tx, {
          actor: person(STAFF),
          paymentId: id,
          expectedVersion: version,
          reason: 'the work is done',
        }),
      ),
    ).rejects.toMatchObject({ details: { precondition: 'HOLD_NOT_CURRENT' } });
    expect(fake.sentInputs('capture')).toHaveLength(0);
  });

  test.each([
    ['less than the approved price', usd(14_999n)],
    ['more than the approved price', usd(15_001n)],
  ])(
    'G-COM-005-15: raised to %s: a person looks at it, then the raise is asked for again and the price is held',
    async (_, amount) => {
      await held();
      approveChange(world, job, RAISED);
      fake.scripts.adjustAuthorization.script(answered(amount));
      expect((await app.providerCalls.advance(followUpOf(await ask()))).kind).not.toBe('APPLIED');
      const { id, hold_raise } = await read();
      expect(hold_raise).toBe('CHECKING');
      expect(await refusal()).toBe('EARLIER_REQUEST_UNDECIDED');
      const staff = await app.queries.getPaymentAsStaff(id);
      // neither amount is taken as held, and nothing is charged beside it
      expect(staff.authorizations).toHaveLength(1);
      expect(staff.reconciliation_items).toMatchObject([
        { kind: 'PROVIDER_FACT_REFUSED', status: 'OPEN' },
      ]);
      const [item] = staff.reconciliation_items;

      await app.jobs.reconcilePayments({
        now: new Date(Date.now() + 3_600_000),
        marginMs: 0,
        batch: 1000,
      });
      await inTx((tx) =>
        app.commands.resolveReconciliationItem(tx, {
          actor: person(STAFF),
          paymentId: id,
          reconciliationItemId: item?.id,
          reason: 'checked at the provider',
          expectedVersion: item?.version,
        }),
      );
      expect((await read()).hold_raise).toBe('NOT_RAISED');
      const again = await ask();
      fake.scripts.adjustAuthorization.script(answered(RAISED));
      expect((await app.providerCalls.advance(followUpOf(again))).kind).toBe('APPLIED');
      expect((await read()).hold_raise).toBeNull();
      expect(fake.sentInputs('capture')).toHaveLength(0);
    },
  );

  test('CHECKING until a person has checked it: the second send declined says nothing about the first', async () => {
    await held();
    approveChange(world, job, RAISED);
    fake.scripts.adjustAuthorization.script(
      scriptedFailure(PROVIDER_UNAVAILABLE, 'adjustAuthorization'),
    );
    const first = followUpOf(await ask());
    await app.providerCalls.advance(first);
    const { id } = await read();
    const staff = { actor: person(STAFF), paymentId: id };
    const openItem = async () => {
      const item = (await app.queries.getPaymentAsStaff(id)).reconciliation_items.find(
        (i) => i.status === 'OPEN',
      );
      if (item === undefined) throw new Error('an unclear raise reaches a person');
      return item;
    };
    const close = async () => {
      const item = await openItem();
      return inTx((tx) =>
        app.commands.resolveReconciliationItem(tx, {
          ...staff,
          reconciliationItemId: item.id,
          reason: 'checked at the provider',
          expectedVersion: item.version,
        }),
      );
    };
    // G-COM-005 (#847): a request that is not decided cannot be closed out of sight
    await expect(close()).rejects.toMatchObject({ details: { reason: 'INTENT_OPEN' } });

    fake.scripts.adjustAuthorization.script(declined());
    const again = await inTx((tx) =>
      app.commands.reconcilePayment(tx, {
        ...staff,
        operationId: first.operationId,
        action: 'SEND_AGAIN',
        reason: 'look at the provider',
      }),
    );
    await app.providerCalls.advance(followUpOf(again));
    expect((await read()).hold_raise).toBe('CHECKING');
    expect(await refusal()).toBe('EARLIER_REQUEST_UNDECIDED');

    await app.jobs.reconcilePayments({
      now: new Date(Date.now() + 3_600_000),
      marginMs: 0,
      batch: 1000,
    });
    await close();
    expect((await read()).hold_raise).toBe('NOT_RAISED');
    expect((await ask()).followUp).toBeDefined();
  });

  test.each([
    ['declined too: it ended with nobody told', 'DECLINED', 'NOT_RAISED'],
    ['raised after all: the two answers conflict and an item is open', 'SUCCEEDED', 'CHECKING'],
  ] as const)(
    'a decline is reported while the call is out: WAITING, because no person was told; the call then answers %s',
    async (_, status, then) => {
      await held();
      approveChange(world, job, RAISED);
      const reference = `x_${randomUUID().slice(0, 8)}`;
      let sent: () => void = () => undefined;
      let release: () => void = () => undefined;
      const sending = new Promise<void>((resolve) => {
        sent = resolve;
      });
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      const slow = composeFor(
        handle.db(),
        world,
        registerPaymentProviders({
          gateway: {
            ...fake.gateway,
            adjustAuthorization: async () => {
              sent();
              await released;
              return {
                status,
                providerReference: reference,
                amount: status === 'SUCCEEDED' ? RAISED : null,
                occurredAt: new Date(),
              };
            },
          },
          payouts: fake.payouts,
        }),
      );
      const followUp = followUpOf(await ask());
      const advancing = slow.providerCalls.advance(followUp);
      await sending;

      const eventId = `evt_${randomUUID()}`;
      const verified = await verifiedPaymentWebhook(
        eventId,
        paymentWebhookData({
          subject: 'AUTHORIZATION_ADJUSTMENT',
          outcome: 'DECLINED',
          providerReference: reference,
          amount: null,
          operationId: followUp.operationId,
          occurredAt: new Date(),
        }),
      );
      const delivery = await inTx(async (tx) => {
        await recordTestWebhookReceipt(tx, fake.providers.provider, eventId);
        const reported = await readPaymentWebhook(tx, verified, fake.providers.provider);
        await app.providerWebhooks.record(tx, reported);
        return reported;
      });
      await settleCallFromWebhook(handle.db(), delivery);

      const { id, hold_raise } = await read();
      const openItems = async () =>
        (await app.queries.getPaymentAsStaff(id)).reconciliation_items.filter(
          (item) => item.status === 'OPEN',
        );
      expect(await openItems()).toHaveLength(0);
      expect(hold_raise).toBe('WAITING');
      expect(await refusal()).toBe('EARLIER_REQUEST_UNDECIDED');

      release();
      await advancing;
      expect((await read()).hold_raise).toBe(then);
      expect(await openItems()).toHaveLength(then === 'CHECKING' ? 1 : 0);
    },
  );

  test('a price that cannot be read as approved offers nothing; a failed read is a failure, never "nothing"', async () => {
    await held();
    approveChange(world, job, RAISED);
    const scope = world.scopes.get(job.workOrderId);
    if (scope === undefined) throw new Error('the scope is set');
    world.scopes.set(job.workOrderId, { ...scope, changePending: true });
    expect((await read()).hold_raise).toBeNull();
    await expect(ask()).rejects.toMatchObject({ code: 'COMMERCE_APPROVED_PRICE_UNAVAILABLE' });
    world.scopes.set(job.workOrderId, { ...scope, workOrderState: 'CANCELLED' });
    expect((await read()).hold_raise).toBeNull();
    await expect(ask()).rejects.toMatchObject({ code: 'COMMERCE_APPROVED_PRICE_UNAVAILABLE' });
    // the first read of the scope answers, the raise's own read of the price fails
    world.scopes.set(job.workOrderId, scope);
    const get = world.scopes.get.bind(world.scopes);
    let reads = 0;
    world.scopes.get = (key) => {
      reads += 1;
      if (reads > 1) throw new Error('Service Execution is unavailable');
      return get(key);
    };
    await expect(read()).rejects.toMatchObject({ code: 'COMMERCE_PORT_UNAVAILABLE' });
  });

  test('no provider in this deployment: null', async () => {
    await held();
    approveChange(world, job, RAISED);
    expect(
      (await read(job.payerUserId, composeFor(handle.db(), world, undefined))).hold_raise,
    ).toBeNull();
  });

  test('another member of the household reads nothing and may not ask', async () => {
    await held();
    approveChange(world, job, RAISED);
    const other = randomUUID();
    await expect(read(other)).rejects.toMatchObject({ code: 'COMMERCE_ACTOR_NOT_PERMITTED' });
    await expect(ask(other)).rejects.toMatchObject({ code: 'COMMERCE_ACTOR_NOT_PERMITTED' });
    expect((await read()).hold_raise).toBe('NEEDED');
  });
});
