import { randomUUID } from 'node:crypto';

import type { Money } from '@fixora/money';
import { PROVIDER_REJECTED, PROVIDER_UNAVAILABLE } from '@fixora/platform-adapters';
import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { runWithContext } from '@fixora/platform-observability';
import {
  type PayeeStatus,
  type PayeeStatusAnswer,
  registerPaymentProviders,
} from '@fixora/platform-payments';
import {
  type ScriptedPaymentProvider,
  createScriptedPaymentProvider,
  scriptedFailure,
  succeed,
} from '@fixora/platform-payments/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

import type { CommerceApplication } from '../../contracts/application.js';
import {
  appRejection,
  useTestDatabase,
} from '../../infrastructure/repositories/commerce.test-support.js';
import { reconciliationRepository } from '../../infrastructure/repositories/records-repositories.js';
import { payeeStatusRepository } from '../../infrastructure/repositories/payee-status-repository.js';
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
  seedPayeeReference,
  seedProfile,
  usd,
} from './application.test-support.js';
import { PAYEE_QUESTION_WAIT_MS, PAYEE_READING_MAX_AGE_MS } from './payee-status.js';

/**
 * G-COM-002-7 on a real PostgreSQL with the scripted provider: no card is asked for and no money is held
 * for a company whose account the provider does not call active; a person is told, once; and nothing that
 * already exists waits for the company. Payouts: `payee-status-payouts.integration.test.ts`.
 */
const AT = new Date('2026-12-28T09:59:58.000Z');
type Status = PayeeStatus;
const NOT_ACTIVE: readonly Status[] = ['PENDING', 'RESTRICTED', 'AUTOMATIC_PAYOUTS'];

describe('G-COM-002-7: a company is charged for only while the provider says it is active', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const db = handle.db;
  const inContext = <T>(work: () => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, work);
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    inContext(() => handle.inTx(work));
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
    world.policies.set('commerce.refund', { version: 1, values: { staffRefundsAllowed: true } });
    fake = createScriptedPaymentProvider();
    app = composeFor(db(), world, fake.providers);
    job = seedJob(world);
  });

  const rows = async <R>(sql: string, params: readonly unknown[] = []): Promise<R[]> =>
    inTx(async (tx) => (await tx.query(sql, params as never)).rows as R[]);
  const says = (...statuses: readonly Status[]) => {
    fake.scripts.getPayeeStatus.script(
      ...statuses.map((status) => succeed({ status, occurredAt: AT })),
    );
  };
  const silent = (times = 1) => {
    fake.scripts.getPayeeStatus.script(
      ...Array.from({ length: times }, () =>
        scriptedFailure(PROVIDER_UNAVAILABLE, 'getPayeeStatus'),
      ),
    );
  };
  const asked = () => fake.scripts.getPayeeStatus.callCount;
  const account = (status: Status | null, of = job) =>
    inTx((tx) => seedPayeeReference(tx, of, fake.providers.provider, status));
  /** An answer from `minutes` ago. */
  const answeredAgo = async (status: Status, ms: number) => {
    const id = await account(null);
    await inTx(async (tx) =>
      payeeStatusRepository.recordReading(tx, {
        payeeProviderReferenceId: id,
        status,
        askedAt: new Date((await payeeStatusRepository.startReading(tx)).getTime() - ms),
      }),
    );
  };
  /** As if the provider had never answered; the table itself refuses this. */
  const forget = () =>
    inTx(async (tx) => {
      await tx.query('SET LOCAL session_replication_role = replica');
      await tx.query(
        `DELETE FROM commerce.payee_status_readings r USING commerce.payee_provider_references p
          WHERE p.id = r.payee_provider_reference_id AND p.payee_organization_id = $1`,
        [job.payeeOrganizationId],
      );
      await tx.query('SET LOCAL session_replication_role = origin');
    });
  const readings = (of = job) =>
    rows<{ status: string }>(
      `SELECT r.status FROM commerce.payee_status_readings r
         JOIN commerce.payee_provider_references p ON p.id = r.payee_provider_reference_id
        WHERE p.payee_organization_id = $1 ORDER BY r.asked_at, r.id`,
      [of.payeeOrganizationId],
    ).then((found) => found.map((row) => row.status));
  const items = (of = job) =>
    rows<{ id: string; kind: string; status: string; version: number }>(
      `SELECT i.id, i.kind, i.status, i.version::int AS version FROM commerce.reconciliation_items i
         JOIN commerce.payee_status_items s ON s.reconciliation_item_id = i.id
        WHERE s.payee_organization_id = $1 ORDER BY i.detected_at, i.id`,
      [of.payeeOrganizationId],
    );

  const create = async (): Promise<string> =>
    (
      await inTx((tx) =>
        app.commands.createPayment(tx, {
          actor: person(job.payerUserId),
          workOrderId: job.workOrderId,
        }),
      )
    ).data.payment.id;
  const view = (paymentId: string) => app.queries.getPaymentAsStaff(paymentId);
  const askFirst = (paymentId: string, as = job.payerUserId) =>
    inContext(() => app.payeeStatus.askBeforeFirstHold({ actor: person(as), paymentId }));
  const authorize = async (paymentId: string) => {
    const { version } = await view(paymentId);
    return inTx((tx) =>
      app.commands.authorizePayment(tx, {
        actor: person(job.payerUserId),
        paymentId,
        expectedVersion: version,
        paymentMethodReference: 'pm_test',
      }),
    );
  };
  const prepare = (paymentId: string) =>
    inContext(() => app.paymentEntry.prepare({ actor: person(job.payerUserId), paymentId }));
  const answered = (amount: Money, providerReference = `pi_${randomUUID()}`, more: object = {}) =>
    succeed({
      status: 'SUCCEEDED',
      providerReference,
      amount,
      occurredAt: new Date(),
      ...more,
    } as never);
  /** A payment ready for its first hold, of a company about which nothing was answered yet. */
  const ready = async (): Promise<string> => {
    await inTx((tx) => seedProfile(tx, job, fake.providers.provider));
    await forget();
    return create();
  };
  const held = async (): Promise<string> => {
    const paymentId = await ready();
    says('ACTIVE');
    await askFirst(paymentId);
    const result = await authorize(paymentId);
    fake.scripts.authorize.script(answered(job.price));
    expect((await app.providerCalls.advance(followUpOf(result))).kind).toBe('APPLIED');
    return paymentId;
  };
  /** Not one row more, not one state changed, nothing sent. */
  const nothingAsked = async (paymentId: string) => {
    expect((await view(paymentId)).state).toBe('CREATED');
    expect(
      await rows('SELECT 1 FROM commerce.provider_call_intents WHERE payment_id = $1', [paymentId]),
    ).toEqual([]);
    expect(fake.scripts.authorize.callCount).toBe(0);
  };

  describe('the card entry', () => {
    test.each([...NOT_ACTIVE, 'no answer', 'no account'] as const)(
      '%s: refused, nothing asked for, one item tells a person',
      async (said) => {
        if (said !== 'no account') await account(null);
        if (said === 'no answer') silent();
        else if (said !== 'no account') says(said);
        const paymentId = await create();
        expect((await appRejection(prepare(paymentId))).code).toBe('COMMERCE_PAYEE_NOT_READY');
        expect(fake.scripts.createCustomerReference.callCount).toBe(0);
        expect(fake.scripts.createPaymentEntry.callCount).toBe(0);
        expect(asked()).toBe(said === 'no account' ? 0 : 1);
        expect(await items()).toMatchObject([{ kind: 'PAYEE_NOT_READY', status: 'OPEN' }]);
        await nothingAsked(paymentId);
      },
    );

    test('ACTIVE: the card is asked for and nobody is told', async () => {
      await account(null);
      says('ACTIVE');
      fake.scripts.createCustomerReference.script(
        succeed({ customerReference: 'cus_1', occurredAt: AT }),
      );
      fake.scripts.createPaymentEntry.script(
        succeed({
          kind: 'PROVIDER_HOSTED_FIELDS',
          entryReference: 'seti_1',
          clientToken: 'seti_1_secret_test',
          accountReference: 'acct_payee',
          expiresAt: new Date('2026-12-28T11:00:00.000Z'),
        } as never),
      );
      await expect(prepare(await create())).resolves.toMatchObject({
        entry: { kind: 'PROVIDER_HOSTED_FIELDS' },
      });
      expect(await readings()).toEqual(['ACTIVE']);
      expect(await items()).toEqual([]);
    });
  });

  describe('the first hold', () => {
    test.each([...NOT_ACTIVE, 'no answer'] as const)(
      '%s: refused before anything is saved; held once the provider says ACTIVE',
      async (said) => {
        const paymentId = await ready();
        if (said === 'no answer') silent();
        else says(said);
        await askFirst(paymentId);
        expect((await appRejection(authorize(paymentId))).code).toBe('COMMERCE_PAYEE_NOT_READY');
        await nothingAsked(paymentId);
        expect(await items()).toHaveLength(1);

        says('ACTIVE');
        await askFirst(paymentId);
        expect((await authorize(paymentId)).data.payment.state).toBe('AUTHORIZATION_PENDING');
      },
    );

    test('the command alone does not trust an account that was never asked about', async () => {
      const paymentId = await ready();
      expect((await appRejection(authorize(paymentId))).code).toBe('COMMERCE_PAYEE_NOT_READY');
      await nothingAsked(paymentId);
    });

    test('a short outage is bridged by a recent ACTIVE, never by an old one', async () => {
      const paymentId = await ready();
      await answeredAgo('ACTIVE', PAYEE_READING_MAX_AGE_MS + 1_000);
      silent(2);
      await askFirst(paymentId);
      expect((await appRejection(authorize(paymentId))).code).toBe('COMMERCE_PAYEE_NOT_READY');

      await answeredAgo('ACTIVE', PAYEE_READING_MAX_AGE_MS - 60_000);
      await askFirst(paymentId);
      expect((await authorize(paymentId)).data.payment.state).toBe('AUTHORIZATION_PENDING');
      expect(await readings()).toEqual(['ACTIVE', 'ACTIVE']);
    });

    test('a provider that hangs is waited for only shortly; a late answer is stored for the next time', async () => {
      const paymentId = await ready();
      let answer: (value: PayeeStatusAnswer) => void = () => undefined;
      app = composeFor(
        db(),
        world,
        registerPaymentProviders({
          gateway: fake.providers.gateway,
          payouts: {
            ...fake.providers.payouts,
            getPayeeStatus: () => new Promise((resolve) => (answer = resolve)),
          },
        }),
      );
      const started = Date.now();
      await askFirst(paymentId);
      expect(Date.now() - started).toBeLessThan(PAYEE_QUESTION_WAIT_MS + 4_000);
      expect((await appRejection(authorize(paymentId))).code).toBe('COMMERCE_PAYEE_NOT_READY');
      answer({ status: 'ACTIVE', occurredAt: AT });
      await vi.waitFor(async () => {
        expect(await readings()).toEqual(['ACTIVE']);
      }, 5_000);
      // now a recent answer exists, and the provider still hangs
      await askFirst(paymentId);
      expect((await authorize(paymentId)).data.payment.state).toBe('AUTHORIZATION_PENDING');
    }, 30_000);

    test('an old ACTIVE does not come back when the later answer has run out too', async () => {
      const paymentId = await ready();
      await answeredAgo('ACTIVE', PAYEE_READING_MAX_AGE_MS + 60_000);
      await answeredAgo('RESTRICTED', PAYEE_READING_MAX_AGE_MS + 1_000);
      expect((await appRejection(authorize(paymentId))).code).toBe('COMMERCE_PAYEE_NOT_READY');
    });

    test('the answer asked for last counts, whichever is stored last', async () => {
      const paymentId = await ready();
      await answeredAgo('RESTRICTED', 1_000);
      await answeredAgo('ACTIVE', 60_000);
      expect((await appRejection(authorize(paymentId))).code).toBe('COMMERCE_PAYEE_NOT_READY');
    });

    test('of two answers asked for at once, the one that allows nothing counts', async () => {
      const id = await account(null);
      const askedAt = await inTx((tx) => payeeStatusRepository.startReading(tx));
      for (const status of ['ACTIVE', 'PENDING', 'ACTIVE'] as const) {
        await inTx((tx) =>
          payeeStatusRepository.recordReading(tx, {
            payeeProviderReferenceId: id,
            status,
            askedAt,
          }),
        );
      }
      expect(
        await inTx((tx) => payeeStatusRepository.latestStatus(tx, id, PAYEE_READING_MAX_AGE_MS)),
      ).toBe('PENDING');
    });

    test('nothing is asked for another person, an unknown payment, or one past its first hold', async () => {
      const paymentId = await held();
      const before = asked();
      await askFirst(paymentId);
      await askFirst(randomUUID());
      await askFirst('not-an-id');
      job = seedJob(world);
      await askFirst(await ready(), randomUUID());
      expect(asked()).toBe(before);
      expect(await items()).toEqual([]);
    });
  });

  describe('a person is told', () => {
    test('once per company, however often and for however many payments', async () => {
      const first = await ready();
      says('RESTRICTED', 'RESTRICTED', 'RESTRICTED');
      await Promise.all([askFirst(first), askFirst(first), askFirst(first)]);
      const second: Job = { ...seedJob(world), payeeOrganizationId: job.payeeOrganizationId };
      world.parties.set(second.serviceRequestId, {
        serviceRequestId: second.serviceRequestId,
        payerUserId: second.payerUserId,
        payeeOrganizationId: second.payeeOrganizationId,
        assignmentStanding: 'LIVE',
        assignmentEndedAt: null,
      });
      job = second;
      says('RESTRICTED');
      await askFirst(await create());
      expect(await items()).toHaveLength(1);
      expect(
        world.recorded
          .flatMap((entry) => entry.facts)
          .filter((fact) => fact.kind === 'RECONCILIATION_ITEM_OPENED'),
      ).toHaveLength(1);
    });

    test('the list names the company; staff close it, its own members may not; the next stop opens another', async () => {
      // the list gives the oldest first
      world.now = new Date('2020-01-01T00:00:00.000Z');
      const paymentId = await ready();
      says('RESTRICTED', 'RESTRICTED');
      await askFirst(paymentId);
      const [item] = await items();
      if (item === undefined) throw new Error('no item');
      const listed = await inTx((tx) =>
        reconciliationRepository.listOpenReconciliationItems(tx, 50),
      );
      expect(listed.find((one) => one.item.id === item.id)).toMatchObject({
        item: { kind: 'PAYEE_NOT_READY', paymentId: null, payoutId: null },
        payeeOrganizationId: job.payeeOrganizationId,
      });
      const close = (userId: string) =>
        inTx((tx) =>
          app.commands.resolveUnmatchedReconciliationItem(tx, {
            actor: person(userId),
            reconciliationItemId: item.id,
            expectedVersion: item.version,
            reason: 'the company was asked to finish its setup',
          }),
        );
      const member = randomUUID();
      world.memberships.set(member, [job.payeeOrganizationId]);
      expect((await appRejection(close(member))).code).toBe('COMMERCE_ACTOR_NOT_PERMITTED');
      await close(STAFF);
      expect(await items()).toMatchObject([{ status: 'RESOLVED' }]);
      // closing it says nothing about the account
      expect((await appRejection(authorize(paymentId))).code).toBe('COMMERCE_PAYEE_NOT_READY');
      await askFirst(paymentId);
      expect((await items()).map((one) => one.status).sort()).toEqual(['OPEN', 'RESOLVED']);
    });
  });

  describe('what exists already never waits for the company', () => {
    describe.each(['RESTRICTED', 'no answer'] as const)('%s', (now) => {
      /** From here on the company is not active, and asking about it would be noticed. */
      const turns = async () => {
        await forget();
        if (now === 'RESTRICTED') await account('RESTRICTED');
        return asked();
      };
      const untouched = async (before: number) => {
        expect(asked()).toBe(before);
        expect(await items()).toEqual([]);
      };
      const charge = async (paymentId: string) => {
        const { version } = await view(paymentId);
        const result = await inTx((tx) =>
          app.commands.capturePayment(tx, {
            actor: person(STAFF),
            paymentId,
            expectedVersion: version,
            reason: 'the work is done',
          }),
        );
        fake.scripts.capture.script(answered(job.price, `ch_${randomUUID()}`));
        expect((await app.providerCalls.advance(followUpOf(result))).kind).toBe('APPLIED');
      };

      test('a hold already asked for is still sent', async () => {
        const paymentId = await ready();
        await account('ACTIVE');
        const result = await authorize(paymentId);
        const before = await turns();
        fake.scripts.authorize.script(answered(job.price));
        expect((await app.providerCalls.advance(followUpOf(result))).kind).toBe('APPLIED');
        expect((await view(paymentId)).state).toBe('AUTHORIZED');
        await untouched(before);
      });

      test('the charge of a held amount', async () => {
        const paymentId = await held();
        const before = await turns();
        await charge(paymentId);
        expect((await view(paymentId)).state).toBe('CAPTURED');
        await untouched(before);
      });

      test('a raise of the hold', async () => {
        const paymentId = await held();
        const before = await turns();
        const raised = usd(15_000n);
        approveChange(world, job, raised);
        const { version } = await view(paymentId);
        const result = await inTx((tx) =>
          app.commands.adjustAuthorization(tx, {
            actor: person(job.payerUserId),
            paymentId,
            expectedVersion: version,
          }),
        );
        fake.scripts.adjustAuthorization.script(answered(raised));
        expect((await app.providerCalls.advance(followUpOf(result))).kind).toBe('APPLIED');
        await untouched(before);
      });

      test('a refund', async () => {
        const paymentId = await held();
        await charge(paymentId);
        const before = await turns();
        const { version } = await view(paymentId);
        const result = await inTx((tx) =>
          app.commands.refundPayment(tx, {
            actor: person(STAFF),
            paymentId,
            expectedVersion: version,
            amount: { amount_minor: 500, currency: 'USD' },
            reason: 'agreed with the homeowner',
          }),
        );
        fake.scripts.refund.script(answered(usd(500n), `re_${randomUUID()}`));
        expect((await app.providerCalls.advance(followUpOf(result))).kind).toBe('APPLIED');
        expect((await view(paymentId)).state).toBe('PARTIALLY_REFUNDED');
        await untouched(before);
      });

      test('the release of a hold when the job ended', async () => {
        await held();
        const before = await turns();
        const scope = world.scopes.get(job.workOrderId);
        if (scope === undefined) throw new Error('no scope');
        world.scopes.set(job.workOrderId, { ...scope, workOrderState: 'CANCELLED' });
        fake.scripts.releaseAuthorization.script(
          answered(job.price, 'pi_1', { holdAlreadyEnded: false }),
        );
        await app.jobs.releaseHolds({ now: new Date(Date.now() + 3_600_000) });
        expect(fake.scripts.releaseAuthorization.callCount).toBe(1);
        await untouched(before);
      });
    });
  });

  describe('a report of the provider that an account changed', () => {
    const report = (payeeReference: string, provider = fake.providers.provider) =>
      inContext(() => app.payeeStatus.askAfterReport({ provider, payeeReference }));
    const reference = () => `acct_${job.payeeOrganizationId.slice(0, 12)}`;

    test('makes Fixora ask, and only the answer counts, both ways', async () => {
      const paymentId = await ready();
      await account('ACTIVE');
      says('RESTRICTED', 'ACTIVE');
      await report(reference());
      expect((await appRejection(authorize(paymentId))).code).toBe('COMMERCE_PAYEE_NOT_READY');
      // nothing was stopped by the report itself, so nobody is told of it
      expect(await items()).toEqual([]);
      await report(reference());
      expect((await authorize(paymentId)).data.payment.state).toBe('AUTHORIZATION_PENDING');
    });

    test('an account Fixora does not hold asks nothing; no answer changes nothing', async () => {
      await account('ACTIVE');
      await report(`acct_${randomUUID()}`);
      await report(reference(), 'other-provider');
      expect(asked()).toBe(0);
      fake.scripts.getPayeeStatus.script(scriptedFailure(PROVIDER_REJECTED, 'getPayeeStatus'));
      await report(reference());
      expect(await readings()).toEqual(['ACTIVE']);
    });
  });
});
