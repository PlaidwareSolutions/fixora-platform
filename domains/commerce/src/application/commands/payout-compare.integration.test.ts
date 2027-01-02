import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { basisPoints } from '@fixora/money';
import { PROVIDER_UNAVAILABLE } from '@fixora/platform-adapters';
import type { Database, Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { runWithContext } from '@fixora/platform-observability';
import type { PayoutListItem } from '@fixora/platform-payments';
import {
  type ScriptedPaymentProvider,
  createScriptedPaymentProvider,
  scriptedFailure,
  setTestPaymentCall,
  succeed,
} from '@fixora/platform-payments/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import type { CommerceApplication } from '../../contracts/application.js';
import type { Payout } from '../../domain/aggregates/model.js';
import { testChange } from '../../domain/state-machines/minted.test-support.js';
import {
  appRejection,
  createCapturedPayment,
  useTestDatabase,
} from '../../infrastructure/repositories/commerce.test-support.js';
import {
  consumedFactRepository,
  paymentRepository,
  payoutRepository,
  providerEventRepository,
} from '../../infrastructure/repositories/repositories.js';
import { payoutComparisonRepository } from '../../infrastructure/repositories/payout-comparison-repository.js';
import {
  OTHER_STAFF,
  SETTLER,
  STAFF,
  TEST_FEE_BPS,
  type World,
  closeAlert,
  composeFor,
  newWorld,
  person,
  seedPayeeReference,
  usd,
} from './application.test-support.js';

/**
 * FIX-COM-005 box 4, row 17: the provider's whole list of payouts of a company against what Fixora knows, on a
 * real PostgreSQL with the scripted provider. The rule version below is a test value.
 */
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

interface Paid {
  readonly payout: Payout;
  readonly account: string;
  readonly operationId: string;
  readonly reference: string;
}

describe('the provider made a payout that it never reported', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      handle.inTx(work),
    );
  let world: World;
  let fake: ScriptedPaymentProvider;
  let app: CommerceApplication;

  beforeEach(async () => {
    world = newWorld();
    world.policies.set('commerce.payout-release', {
      version: 1,
      values: { requireCustomerSignoff: false, reviewPeriodSeconds: 0 },
    });
    fake = createScriptedPaymentProvider();
    app = composeFor(handle.db(), world, fake.providers);
    // the companies of the tests before this one are not due
    await rows(
      `INSERT INTO commerce.payout_list_checks (payee_provider_reference_id, whole, started_at)
       SELECT id, true, '2100-01-01' FROM commerce.payee_provider_references`,
    );
  });

  const rows = async <R>(sql: string, params: readonly unknown[] = []): Promise<R[]> =>
    inTx(async (tx) => (await tx.query(sql, params as never)).rows as R[]);
  const po = () => `po_${randomUUID().slice(0, 12)}`;
  const answers = (status: 'SUCCEEDED' | 'DECLINED', providerReference: string) => {
    fake.scripts.createPayout.script(
      succeed({ status, providerReference, amount: usd(8_700n), occurredAt: world.now }),
    );
  };
  const payoutNow = async (id: string) => {
    const found = await inTx((tx) => payoutRepository.loadPayout(tx, id));
    if (found === undefined) throw new Error('no payout');
    return found;
  };
  type Command = 'evaluatePayoutEligibility' | 'releasePayout' | 'retryFailedPayout';
  const staff = async (command: Command, id: string, actor: string) => {
    const { version } = await payoutNow(id);
    return inTx((tx) =>
      app.commands[command](tx, {
        actor: person(actor),
        payoutId: id,
        expectedVersion: version,
        reason: 'test',
      }),
    );
  };

  /** A payout that staff released and the provider answered: made, or declined. */
  async function paid(status: 'SUCCEEDED' | 'DECLINED' | 'NO_ANSWER' = 'SUCCEEDED'): Promise<Paid> {
    const payout = await inTx(async (tx) => {
      const { payment, authorization, capture } = await createCapturedPayment(tx, usd(10_000n));
      const { split, rootVersion } = await paymentRepository.recordFeeSplit(
        tx,
        payment.id,
        payment.version,
        {
          paymentCaptureId: capture.id,
          paymentAuthorizationId: authorization.id,
          scopeVersionId: authorization.scopeVersionId,
          basis: authorization.amount,
          rate: basisPoints(TEST_FEE_BPS),
          policyName: 'commerce.platform-fee',
          policyVersion: 1,
          computedAt: world.now,
        },
      );
      const { processingFee } = await paymentRepository.recordProcessingFee(
        tx,
        payment.id,
        rootVersion,
        { paymentCaptureId: capture.id, amount: usd(300n), recordedAt: world.now },
      );
      let current = await paymentRepository.loadPayment(tx, payment.id);
      for (const state of [
        'AUTHORIZATION_PENDING',
        'AUTHORIZED',
        'CAPTURE_PENDING',
        'CAPTURED',
      ] as const) {
        if (current === undefined) throw new Error('no payment');
        const { id, version, state: from } = current;
        current = await paymentRepository.savePayment(tx, testChange({ id, version, from, state }));
      }
      await consumedFactRepository.recordServiceFact(tx, {
        kind: 'WORK_COMPLETED',
        subjectId: randomUUID(),
        workOrderId: payment.workOrderId,
        eventId: randomUUID(),
        occurredAt: new Date(world.now.getTime() - HOUR),
      });
      await seedPayeeReference(tx, payment, fake.providers.provider);
      world.risk.set(payment.payeeOrganizationId, 'CLEAR');
      return payoutRepository.createPayout(tx, {
        payeeAmountId: split.payeeAmount.id,
        processingFeeId: processingFee.id,
        paymentId: payment.id,
        paymentCaptureId: capture.id,
        payeeOrganizationId: payment.payeeOrganizationId,
        payeeShare: split.payeeAmount.amount,
        processingFee: processingFee.amount,
        provider: fake.providers.provider,
      });
    });
    await staff('evaluatePayoutEligibility', payout.id, STAFF);
    const { followUp } = await staff('releasePayout', payout.id, OTHER_STAFF);
    if (followUp === undefined) throw new Error('nothing to send');
    const reference = po();
    if (status === 'NO_ANSWER') {
      fake.scripts.createPayout.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'createPayout'));
    } else {
      answers(status, reference);
    }
    await app.payoutCalls.advance(followUp);
    const account = `acct_${payout.payeeOrganizationId.slice(0, 12)}`;
    return { payout, account, operationId: followUp.operationId, reference };
  }

  const at = (ms: number) => new Date(world.now.getTime() + ms);
  const listed = (
    providerReference: string,
    operationId: string | null,
    change: Partial<PayoutListItem> = {},
  ): PayoutListItem => ({
    providerReference,
    operationId,
    status: 'SUCCEEDED',
    amount: usd(8_700n),
    occurredAt: world.now,
    ...change,
  });
  const shows = (...payouts: readonly PayoutListItem[]) => {
    fake.scripts.listPayouts.reset();
    fake.scripts.listPayouts.script(succeed({ complete: true, payouts }));
  };
  const compare = (after = 2 * HOUR) => app.jobs.comparePayouts({ now: at(after) });
  const itemsOf = (reference: string) =>
    rows<{ id: string; kind: string; status: string; payout_id: string | null; version: number }>(
      `SELECT i.id, i.kind, i.status, i.payout_id, i.version FROM commerce.reconciliation_items i
         JOIN commerce.found_payouts f ON f.reconciliation_item_id = i.id
        WHERE f.provider_reference = $1`,
      [reference],
    );
  const why = async (call: Promise<unknown>): Promise<unknown> => {
    const { details } = await appRejection(call);
    return details?.precondition ?? details?.reason;
  };
  const close = async (reference: string, userId: string, payout?: Payout) => {
    const [item] = await itemsOf(reference);
    if (item === undefined) throw new Error('nothing was told');
    await inTx((tx) =>
      closeAlert(app, tx, {
        actor: person(userId),
        reconciliationItemId: item.id,
        reason: 'looked at the provider',
        expectedVersion: item.version,
        ...(payout !== undefined && { paymentId: payout.paymentId }),
      }),
    );
  };

  /** The database breaks off at the `nth` statement of this kind, once. */
  const refusing = (statement: string, nth: number): Database => {
    let seen = 0;
    return Object.freeze({
      ...handle.db(),
      transaction: <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
        handle.db().transaction((tx) =>
          work({
            ...tx,
            query: (sql: string, params?: readonly unknown[]) => {
              if (sql.includes(statement)) seen += 1;
              else return tx.query(sql, params as never);
              return seen === nth
                ? Promise.reject(new Error('the database broke off'))
                : tx.query(sql, params as never);
            },
          } as Transaction),
        ),
    });
  };

  test('one that names a request which was already paid: one alert on that payout, once, and nothing moves', async () => {
    const { payout, account, operationId, reference } = await paid();
    const [before, second] = [await payoutNow(payout.id), po()];
    shows(listed(reference, operationId), listed(second, operationId));
    expect(await compare()).toEqual({
      examined: 1,
      outcomes: { payout_found: 1, payout_list_compared: 1 },
      recordIds: [],
      more: false,
      interrupted: false,
    });
    const [query] = fake.sentInputs('listPayouts');
    expect(query).toEqual({ payeeReference: account, notBefore: at(-5 * 60_000) });
    expect(await itemsOf(second)).toEqual([
      expect.objectContaining({
        kind: 'PROVIDER_ANSWER_CONFLICT',
        status: 'OPEN',
        payout_id: payout.id,
      }),
    ]);
    expect(await payoutNow(payout.id)).toEqual(before);
    // read as the provider's own report of a paid one
    expect(
      await inTx((tx) => providerEventRepository.listPayoutRequestReports(tx, payout.id, [])),
    ).toContainEqual({
      operationId,
      providerReference: second,
      subject: 'PAYOUT_PAID',
      outcome: 'CONFIRMED',
      namesTwo: false,
    });
    // a day later the same list tells nobody again, also once the alert is closed
    expect((await compare(3 * HOUR)).examined).toBe(0);
    await close(second, randomUUID(), payout);
    shows(listed(reference, operationId), listed(second, operationId));
    expect((await compare(DAY + 3 * HOUR)).outcomes).toEqual({ payout_list_compared: 1 });
    expect(await itemsOf(second)).toHaveLength(1);
    expect(fake.scripts.createPayout.callCount).toBe(1);
  });

  test.each(['another one', 'that very one'])(
    'a declined payout whose list shows %s paid: no retry and no closing, until two people settled it by the provider’s own record',
    async (which) => {
      const { payout, operationId, reference } = await paid('DECLINED');
      const second = which === 'another one' ? po() : reference;
      const list = [
        ...(second === reference ? [] : [listed(reference, operationId, { status: 'DECLINED' })]),
        listed(second, operationId),
      ];
      shows(...list);
      await compare();
      const retry = () => staff('retryFailedPayout', payout.id, randomUUID());
      expect(await why(retry())).toBe('EARLIER_ANSWER_IN_CONFLICT');
      expect(await why(close(second, randomUUID(), payout))).toBe('PAYOUT_STUCK');
      const settle = async (
        action: 'READ' | 'CONFIRM',
        userId: string,
        providerReadId?: string,
      ) => {
        const { version } = await payoutNow(payout.id);
        return inTx((tx) =>
          app.commands.reconcilePayout(tx, {
            actor: person(userId),
            payoutId: payout.id,
            operationId,
            action,
            reason: 'the list shows another payout',
            expectedVersion: version,
            ...(providerReadId !== undefined && { providerReadId }),
          }),
        );
      };
      await inTx((tx) => setTestPaymentCall(tx, operationId, 'LONG_AGO'));
      const { followUp } = await settle('READ', STAFF);
      if (followUp === undefined) throw new Error('nothing to ask');
      shows(...list);
      await app.payoutCalls.advance(followUp, { resolverUserId: STAFF });
      const [request] = (await app.queries.getPayoutAsStaff(payout.id)).release_requests;
      expect(request?.provider_read).toMatchObject({ found: 'PAID' });
      await settle('CONFIRM', OTHER_STAFF, request?.provider_read?.id);
      expect((await payoutNow(payout.id)).state).toBe('PAID');
      // the confirmation ends the alert too
      expect(await itemsOf(second)).toEqual([expect.objectContaining({ status: 'RESOLVED' })]);
      expect(fake.scripts.createPayout.callCount).toBe(1);
    },
  );

  test('one that names nothing: an alert without a payment, with the company; it holds the retry until two people closed it, and neither of them retries', async () => {
    const { payout } = await paid('DECLINED');
    const second = po();
    shows(listed(second, null, { amount: usd(4_200n), status: 'PENDING' }));
    await compare();
    const [item] = await itemsOf(second);
    expect(item).toMatchObject({ kind: 'UNMATCHED_PAYOUT', payout_id: null });
    const all = JSON.stringify(await app.queries.listReconciliationItems('OPEN'));
    expect(all).toContain(second);
    expect(all).toContain(payout.payeeOrganizationId);
    expect(await why(staff('retryFailedPayout', payout.id, randomUUID()))).toBe(
      'PAYOUT_REPORT_UNMATCHED',
    );
    const closer = randomUUID();
    await close(second, closer);
    expect(await why(staff('retryFailedPayout', payout.id, closer))).toBe('SECOND_PERSON_NEEDED');
    expect(await why(staff('retryFailedPayout', payout.id, SETTLER))).toBe('SECOND_PERSON_NEEDED');
    await expect(staff('retryFailedPayout', payout.id, randomUUID())).resolves.toBeDefined();
  });

  test.each([
    ['the request of another company', async () => (await paid()).operationId],
    ['a request nobody knows', () => Promise.resolve(randomUUID())],
  ])('its own data names %s: that is not believed', async (_name, named) => {
    const other = await named();
    const { reference, operationId, account } = await paid();
    const second = po();
    fake.scripts.listPayouts.reset();
    // each company of this test gets the same answer; only the second one holds the payout
    await rows(
      `INSERT INTO commerce.payout_list_checks (payee_provider_reference_id, whole, started_at)
       SELECT id, true, '2100-01-01' FROM commerce.payee_provider_references
        WHERE provider_payee_reference <> $1`,
      [account],
    );
    shows(listed(reference, operationId), listed(second, other));
    await compare();
    expect(await itemsOf(second)).toEqual([
      expect.objectContaining({ kind: 'UNMATCHED_PAYOUT', payout_id: null }),
    ]);
  });

  test('not told: a failed one, one of the last hour, money that is no payment, and one that a report names', async () => {
    const { payout, reference, operationId } = await paid();
    const reported = po();
    await inTx(async (tx) => {
      const event = await providerEventRepository.recordProviderEvent(tx, {
        provider: fake.providers.provider,
        providerEventId: `evt_${randomUUID()}`,
        eventKind: 'PAYOUT_PAID_CONFIRMED',
        providerObjectReference: reported,
        paymentId: payout.paymentId,
        payoutId: payout.id,
        occurredAt: world.now,
        receivedAt: world.now,
      });
      await providerEventRepository.recordProviderEventFact(tx, {
        providerEventId: event.id,
        subject: 'PAYOUT_PAID',
        outcome: 'CONFIRMED',
        amount: usd(8_700n),
        echoedOperationId: null,
        namedRequest: null,
        payeeProviderReferenceId: null,
        ask: { kind: 'HELD' },
        dispute: null,
        needsConfirmation: false,
        disposition: 'HELD',
        reconciliationItemId: null,
        recordedAt: world.now,
      });
    });
    const late = po();
    shows(
      listed(reference, operationId),
      listed(po(), operationId, { status: 'DECLINED' }),
      listed(late, operationId, { occurredAt: at(HOUR + 1) }),
      listed(po(), null, { amount: null }),
      listed(reported, null),
    );
    expect((await compare()).outcomes).toEqual({ payout_list_compared: 1 });
    // the late one is seen the next day
    shows(listed(late, operationId, { occurredAt: at(HOUR + 1) }));
    expect((await compare(DAY + 3 * HOUR)).outcomes).toMatchObject({ payout_found: 1 });
  });

  test('a request that still waits for its outcome keeps its own alert; the next look comes back to it', async () => {
    const { operationId } = await paid('NO_ANSWER');
    const second = po();
    shows(listed(second, operationId));
    expect((await compare()).outcomes).toEqual({ payout_list_compared: 1, payout_waits: 1 });
    expect(await itemsOf(second)).toEqual([]);
  });

  test('a list that was not read proves nothing: it is read again after an hour, and after three days staff are told', async () => {
    const { reference, operationId } = await paid();
    fake.scripts.listPayouts.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'listPayouts'));
    expect((await compare()).outcomes).toEqual({ payout_list_not_whole: 1 });
    expect((await compare(2.5 * HOUR)).examined).toBe(0);
    fake.scripts.listPayouts.reset();
    fake.scripts.listPayouts.script(succeed({ complete: false }));
    expect((await compare(3 * DAY + HOUR)).outcomes).toEqual({
      payout_list_not_whole: 1,
      payouts_not_compared: 1,
    });
    shows(listed(reference, operationId));
    expect((await compare(3 * DAY + 3 * HOUR)).outcomes).toEqual({ payout_list_compared: 1 });
  });

  /** The first of those that staff are told of, with room for one, and how many there are. */
  const longestUnread = (after: number) =>
    inTx((tx) =>
      payoutComparisonRepository.listNotCompared(tx, {
        provider: fake.providers.provider,
        coverMs: 35 * DAY + HOUR,
        wholeBefore: at(after),
        limit: 1,
      }),
    );
  /** What the query of the runbook shows at that time, in its order. */
  const asTheRunbookLooks = (after: number) => {
    const page = readFileSync(
      new URL('../../../../../docs/runbooks/payment-provider-outage.md', import.meta.url),
      'utf8',
    );
    const query = /```sql\n(SELECT md5[^;]+);/.exec(page)?.[1] ?? '';
    return rows<{ record_id: string; payee_organization_id: string }>(
      query.replaceAll('now()', `'${at(after).toISOString()}'::timestamptz`),
    );
  };

  test('G-COM-005-55: a company that was never read counts from its first request, not as the oldest of all', async () => {
    const read = await paid();
    shows(listed(read.reference, read.operationId));
    expect((await compare(2 * HOUR)).outcomes).toEqual({ payout_list_compared: 1 });
    world.now = at(DAY);
    const never = await paid();
    const shown = await asTheRunbookLooks(4 * DAY);
    expect(shown.map((row) => row.payee_organization_id)).toEqual([
      read.payout.payeeOrganizationId,
      never.payout.payeeOrganizationId,
    ]);
    expect(await longestUnread(DAY)).toEqual({ recordIds: [shown[0]?.record_id], total: 2 });
  });

  test('G-COM-005-55: of more companies than have a record of their own all are counted, and it says that there are more', async () => {
    for (let n = 0; n < 21; n += 1) await paid();
    const told = async (after: number) => {
      fake.scripts.listPayouts.reset();
      fake.scripts.listPayouts.script(succeed({ complete: true, payouts: [] }));
      for (let n = 0; n < 20; n += 1) {
        fake.scripts.listPayouts.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'listPayouts'));
      }
      return compare(after);
    };
    fake.scripts.listPayouts.reset();
    const all = await app.jobs.comparePayouts({ now: at(3 * DAY + HOUR), shouldStop: () => true });
    expect(all.outcomes).toEqual({ payouts_not_compared: 21 });
    expect([new Set(all.recordIds).size, all.more]).toEqual([20, true]);
    // one was read: each of the others has a record
    const rest = await told(3 * DAY + HOUR);
    expect(rest.outcomes).toMatchObject({ payouts_not_compared: 20 });
    expect([rest.recordIds.length, rest.more]).toEqual([20, false]);
  });

  test('G-COM-005-55: each company whose list is not read has a record of its own, which names nobody', async () => {
    const second = await paid();
    world.now = new Date(world.now.getTime() - 60_000);
    const first = await paid();
    world.now = new Date(world.now.getTime() + 60_000);
    const unread = () => {
      fake.scripts.listPayouts.reset();
      for (let n = 0; n < 2; n += 1) {
        fake.scripts.listPayouts.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'listPayouts'));
      }
    };
    unread();
    expect((await compare()).recordIds).toEqual([]);
    unread();
    const both = await compare(3 * DAY + HOUR);
    expect(both.outcomes).toMatchObject({ payouts_not_compared: 2 });
    expect(new Set(both.recordIds).size).toBe(2);
    // nothing of a company is the id that staff see
    const known = await rows<{ id: string; payee_organization_id: string }>(
      'SELECT id, payee_organization_id FROM commerce.payee_provider_references',
    );
    expect(known.map(({ payee_organization_id }) => payee_organization_id)).toEqual(
      expect.arrayContaining([first.payout.payeeOrganizationId, second.payout.payeeOrganizationId]),
    );
    const named = known.flatMap(({ id, payee_organization_id }) => [id, payee_organization_id]);
    expect(named.filter((id) => both.recordIds.includes(id))).toEqual([]);

    // with more than there is room for, the one that was not read for the longest time has the record
    const {
      recordIds: [longest],
      total,
    } = await longestUnread(HOUR);
    expect(total).toBe(2);

    // the runbook's own query says which company a record is about
    const mine = (await asTheRunbookLooks(3 * DAY + HOUR)).filter((row) =>
      both.recordIds.includes(row.record_id),
    );
    expect(mine.map((row) => row.payee_organization_id).sort()).toEqual(
      [first.payout.payeeOrganizationId, second.payout.payeeOrganizationId].sort(),
    );

    expect(mine.find((row) => row.record_id === longest)?.payee_organization_id).toBe(
      first.payout.payeeOrganizationId,
    );

    // one is read again: the other one keeps the record it had
    fake.scripts.listPayouts.reset();
    fake.scripts.listPayouts.script(
      succeed({ complete: true, payouts: [] }),
      scriptedFailure(PROVIDER_UNAVAILABLE, 'listPayouts'),
    );
    const one = await compare(3 * DAY + 3 * HOUR);
    expect(one.recordIds).toHaveLength(1);
    expect(both.recordIds).toContain(one.recordIds[0]);
  });

  test('a second payout two hours after a whole look, 34 days after the request, is still found; a whole look from 35 days and an hour on ends it', async () => {
    const { reference, operationId } = await paid();
    const made = { occurredAt: at(34 * DAY + 2 * HOUR) };
    const second = po();
    shows(listed(reference, operationId));
    expect((await compare(34 * DAY)).examined).toBe(1);
    shows(listed(reference, operationId), listed(second, operationId, made));
    expect((await compare(35 * DAY + 60_000)).outcomes).toMatchObject({ payout_found: 1 });
    // this look saw nothing of its last hour, so it was not the last one
    shows(listed(reference, operationId));
    expect((await compare(36 * DAY + 2 * 60_000)).examined).toBe(1);
    expect((await compare(38 * DAY)).examined).toBe(0);
  });

  /** A payout the provider declined, and the clock of its days. */
  async function declinedOnce() {
    const { payout, operationId } = await paid('DECLINED');
    const start = world.now.getTime();
    const on = (ms: number) => new Date(start + ms);
    return {
      operationId,
      on,
      look: (ms: number) => app.jobs.comparePayouts({ now: on(ms) }),
      begins: () =>
        (fake.sentInputs('listPayouts').at(-1) as { readonly notBefore: Date }).notBefore,
      askAgain: async (ms: number) => {
        world.now = on(ms);
        const { followUp } = await staff('retryFailedPayout', payout.id, randomUUID());
        if (followUp === undefined) throw new Error('nothing to send');
        answers('DECLINED', po());
        await app.payoutCalls.advance(followUp);
      },
    };
  }

  test('a later request does not hide what was made before it: its list still begins at the one before', async () => {
    const { operationId, on, look, begins, askAgain } = await declinedOnce();
    shows();
    await look(34 * DAY);
    // the second payout for the first request, between that look and the next request
    const [second, occurredAt] = [po(), on(34 * DAY + 5 * HOUR)];
    await askAgain(34 * DAY + 20 * HOUR);
    shows(listed(second, operationId, { occurredAt }));
    expect((await look(35 * DAY + 2 * HOUR)).outcomes).toMatchObject({ payout_found: 1 });
    expect(begins().getTime()).toBeLessThan(occurredAt.getTime());
  });

  test('a request after a pause: the list begins where the last whole look ended', async () => {
    const { on, look, begins, askAgain } = await declinedOnce();
    shows();
    await look(36 * DAY);
    await askAgain(75 * DAY);
    shows();
    expect((await look(76 * DAY)).examined).toBe(1);
    expect(begins()).toEqual(on(36 * DAY - HOUR - 5 * 60_000));
  });

  test('a list that is never read: the company stays due and staff stay told, however long; it then begins at most 90 days back', async () => {
    const { reference, operationId } = await paid();
    for (const day of [34, 36, 100]) {
      fake.scripts.listPayouts.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'listPayouts'));
      expect((await compare(day * DAY)).outcomes).toEqual({
        payout_list_not_whole: 1,
        payouts_not_compared: 1,
      });
    }
    expect(fake.sentInputs('listPayouts').at(-1)).toMatchObject({
      notBefore: at(10 * DAY - 5 * 60_000),
    });
    shows(listed(reference, operationId));
    expect((await compare(101 * DAY)).outcomes).toEqual({ payout_list_compared: 1 });
    expect((await compare(102 * DAY)).examined).toBe(0);
  });

  test('the worker ends before a look does: the try is kept, so the next one waits an hour and lets the others go first', async () => {
    const { reference, operationId } = await paid();
    const ends = composeFor(
      refusing('INSERT INTO commerce.payout_list_checks', 2),
      world,
      fake.providers,
    );
    shows(listed(reference, operationId));
    const { outcomes } = await ends.jobs.comparePayouts({ now: at(2 * HOUR) });
    expect(outcomes).toEqual({ payout_compare_failed: 1 });
    expect((await compare(2.5 * HOUR)).examined).toBe(0);
    shows(listed(reference, operationId));
    expect((await compare(3.5 * HOUR)).outcomes).toEqual({ payout_list_compared: 1 });
  });

  test('the look breaks off while somebody is told: the others are told, and the list is read again soon', async () => {
    const { reference, operationId } = await paid();
    const [first, second] = [po(), po()];
    const list = [listed(reference, operationId), listed(first, null), listed(second, null)];
    const breaks = composeFor(
      refusing('INSERT INTO commerce.found_payouts', 1),
      world,
      fake.providers,
    );
    shows(...list);
    const { outcomes } = await breaks.jobs.comparePayouts({ now: at(2 * HOUR) });
    expect(outcomes).toEqual({ payout_compare_failed: 1, payout_found: 1 });
    shows(...list);
    expect((await compare(4 * HOUR)).outcomes).toMatchObject({ payout_found: 1 });
    expect(await itemsOf(first)).toHaveLength(1);
    expect(await itemsOf(second)).toHaveLength(1);
  });

  test('two workers at once tell once', async () => {
    const { operationId } = await paid();
    const second = po();
    fake.scripts.listPayouts.reset();
    fake.scripts.listPayouts.script(
      ...[1, 2].map(() => succeed({ complete: true, payouts: [listed(second, operationId)] })),
    );
    await Promise.all([compare(), compare()]);
    expect(await itemsOf(second)).toHaveLength(1);
  });
});
