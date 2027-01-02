import { randomUUID } from 'node:crypto';

import {
  type CommerceApplication,
  composeCommerceApplication,
  payoutReleasePolicy,
  platformFeePolicy,
  refundPolicy,
} from '@fixora/domain-commerce/application';
import { COMMERCE_PUBLISHED_EVENTS, RETIRED_COMMERCE_EVENTS } from '@fixora/domain-commerce/events';
import { createDeclaredPolicies } from '@fixora/domain-trust-risk';
import { createTrustRiskApplication } from '@fixora/domain-trust-risk/application';
import type { EventEnvelope } from '@fixora/event-types';
import { type Money, money } from '@fixora/money';
import { SecretValue } from '@fixora/platform-config';
import { type Database, type Transaction, createDatabase } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import {
  findRepositoryRoot,
  loadEventContracts,
  systemActorId,
  validateEvent,
} from '@fixora/platform-events';
import {
  NOOP_TELEMETRY,
  createLogger,
  createMemorySink,
  runWithContext,
} from '@fixora/platform-observability';
import { type Outbox, createOutbox, createOutboxDispatcher } from '@fixora/platform-outbox';
import { createMemoryEventPublisher } from '@fixora/platform-outbox/testing';
import { readPaymentWebhook } from '@fixora/platform-payments';
import {
  createScriptedPaymentProvider,
  fail,
  paymentWebhookData,
  recordTestWebhookReceipt,
  succeed,
  verifiedPaymentWebhook,
} from '@fixora/platform-payments/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { COMMERCE_POLICY_DEFINITIONS } from './commerce-policy-definitions.js';
import { createJobEndPorts } from './composition/job-ends.js';
import { RECONCILE_PROVIDER_FACTS_JOB, createCommerceWorker } from './commerce-worker.js';

/**
 * FIX-COM-004 (plan D-3, D-4): every event Commerce publishes, from the command that causes it,
 * through the REAL outbox (which refuses a payload that does not match its registered schema) and the
 * REAL dispatcher. Per event type and version:
 *
 * - a change that is rolled back after its event was appended leaves no outbox row and publishes
 *   nothing;
 * - the same change, committed, publishes that event exactly once, valid against the registry, and a
 *   later tick publishes nothing again.
 *
 * The list comes from `contracts/events/registry.json`: a Commerce event registered later, or a new
 * version of one, fails here until it has a case, or Commerce names it in `RETIRED_COMMERCE_EVENTS`
 * (registered for the events already stored, no longer published). The provider is the scripted one; the other domains'
 * reads are stand-ins; test amounts only.
 */
const databaseUrl = (): string => {
  const value = process.env.DATABASE_URL;
  if (value === undefined || value === '') throw new Error('DATABASE_URL must be set');
  return value;
};
const contracts = loadEventContracts({ repositoryRoot: findRepositoryRoot(process.cwd()) ?? '' });
const REGISTERED = contracts.registry.events
  .filter((entry) => entry.owner === 'commerce' && entry.status === 'registered')
  .map((entry) => `${entry.eventType}@${String(entry.version)}`);

const usd = (minor: bigint): Money => money(minor, 'USD');
const PRICE = usd(10_000n);
const CARD_FEE = usd(320n);
/** The price less the 10% test fee and the card fee. */
const PAYOUT = usd(8_680n);

const POLICIES = {
  [platformFeePolicy.name]: { definition: platformFeePolicy, values: { feeRateBps: 1_000 } },
  [refundPolicy.name]: { definition: refundPolicy, values: { staffRefundsAllowed: true } },
  [payoutReleasePolicy.name]: {
    definition: payoutReleasePolicy,
    values: { requireCustomerSignoff: false, reviewPeriodSeconds: 0 },
  },
} as Readonly<
  Record<
    string,
    {
      readonly definition: {
        readonly evaluate: (
          context: never,
          values: never,
        ) => { readonly outcome: 'allow' | 'deny' | 'review'; readonly reasons: readonly string[] };
      };
      readonly values: Record<string, number | boolean>;
    }
  >
>;

/** The change that causes the event. Run again after a rollback, it is the same change. */
type Change = () => Promise<unknown>;
const keyOf = (event: { readonly event_type: string; readonly event_version: number }): string =>
  `${event.event_type}@${String(event.event_version)}`;

/** The shapes of a provider key, a webhook secret and a client secret; put together, so no scanner stops here. */
const KEY_SHAPES = [
  ['sk', 'test', 'aaaaaaaaaaaaaaaaaaaaaaaa'].join('_'),
  ['whsec', 'bbbbbbbbbbbbbbbbbbbbbbbb'].join('_'),
  ['pi', 'cccccccc', 'secret', 'dddddddddddd'].join('_'),
] as const;
const CARD_SHAPE = '4242'.repeat(4);
/** What may stand in no audit row, event or log line (FIX-COM-005 D-12), the test references included. */
const FORBIDDEN =
  /(?:sk|rk|pk)_(?:test|live)_|whsec_|_secret_|pm_test_|(?:cus|pi|re|dp|po|acct)_[0-9a-f]{8}|(?<![0-9a-f-])[0-9]{13,19}(?![0-9a-f-])/;

describe('FIX-COM-004: every Commerce event through the real outbox and dispatcher', () => {
  const sink = createMemorySink();
  const logger = createLogger({
    identity: {
      service_name: 'fixora-worker',
      service_version: 'test',
      environment: 'development',
    },
    sink,
    level: 'debug',
  });
  const outbox = createOutbox({ contracts });
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('not initialised');
    return database;
  };
  const inContext = <T>(work: () => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, work);
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    inContext(() => db().transaction(work));

  beforeAll(async () => {
    database = createDatabase({
      lockWaitMs: 'none',
      config: { DATABASE_URL: new SecretValue(databaseUrl()) },
      logger,
    });
    admin = createDatabaseTestAdmin(database, {
      applyBundledMigrations: true,
      tables: BUNDLED_MIGRATION_TABLES,
      functions: BUNDLED_MIGRATION_FUNCTIONS,
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  /** One job of its own company at its own provider, so no sweep of another case reaches it. */
  function stage() {
    const provider = `t${randomUUID().replaceAll('-', '').slice(0, 20)}`;
    const fake = createScriptedPaymentProvider({ provider });
    const job = {
      workOrderId: randomUUID(),
      serviceRequestId: randomUUID(),
      payerUserId: randomUUID(),
      payeeOrganizationId: randomUUID(),
    };
    const staff = randomUUID();
    const tag = randomUUID().slice(0, 8);
    const appended: EventEnvelope[] = [];
    let rollBackAfter: string | undefined;
    let workOrderState = 'SCOPE_CONFIRMED';
    const workStart = 'NOT_STARTED';
    // the real outbox; when armed, the transaction fails after this event was appended
    const armed: Outbox = {
      ...outbox,
      append: async (tx, input) => {
        const envelope = await outbox.append(tx, input);
        appended.push(envelope);
        if (keyOf(input) === rollBackAfter) {
          throw new Error('rolled back after the append');
        }
        return envelope;
      },
    };
    const app: CommerceApplication = composeCommerceApplication({
      database: db(),
      logger,
      outbox: armed,
      providers: fake.providers,
      approvedScope: {
        approvedScope: () =>
          Promise.resolve({
            workOrderId: job.workOrderId,
            serviceRequestId: job.serviceRequestId,
            assignmentId: job.serviceRequestId,
            workOrderState,
            workStart,
            current: { scopeVersionId: job.serviceRequestId, total: PRICE },
            changePending: false,
          }),
      },
      parties: {
        partiesOfRequest: () =>
          Promise.resolve({
            serviceRequestId: job.serviceRequestId,
            payerUserId: job.payerUserId,
            payeeOrganizationId: job.payeeOrganizationId,
            assignmentStanding: 'LIVE',
            assignmentEndedAt: null,
          }),
      },
      memberships: { organizationsOf: () => Promise.resolve([]) },
      payeeCompanies: {
        contractorExists: (id) => Promise.resolve(id === job.payeeOrganizationId),
      },
      riskHolds: { payeeBlockState: () => Promise.resolve('CLEAR') },
      workOrderClaims: { openClaimState: () => Promise.resolve('NONE') },
      policy: {
        evaluate: (request) => {
          const policy = POLICIES[request.policyName];
          if (policy === undefined) return Promise.reject(new Error('no such policy'));
          const { outcome, reasons } = policy.definition.evaluate(
            request.context as never,
            policy.values as never,
          );
          return Promise.resolve({
            decisionId: randomUUID(),
            policyName: request.policyName,
            policyVersion: 'v1',
            outcome,
            reasonCodes: reasons,
          });
        },
        valuesOf: ({ policyName }) =>
          Promise.resolve((POLICIES[policyName]?.values ?? {}) as Record<string, number>),
      },
    });
    const answer = (status: 'SUCCEEDED' | 'DECLINED', reference: string, amount: Money | null) =>
      succeed({ status, providerReference: reference, amount, occurredAt: new Date() });
    const user = (userId: string) => ({ type: 'user' as const, userId });
    const versionOf = async (paymentId: string) =>
      (await app.queries.getPaymentAsStaff(paymentId)).version;
    const required = <T>(value: T | undefined): T => {
      if (value === undefined) throw new Error('the command named no follow-up');
      return value;
    };

    const create = () =>
      inTx((tx) =>
        app.commands.createPayment(tx, {
          actor: user(job.payerUserId),
          workOrderId: job.workOrderId,
        }),
      );
    async function created(): Promise<string> {
      await inTx(async (tx) => {
        await tx.query(
          `INSERT INTO commerce.customer_payment_profile_references
             (id, payer_user_id, provider, payee_organization_id, provider_customer_reference)
           VALUES ($1, $2, $3, $4, $5)`,
          [randomUUID(), job.payerUserId, provider, job.payeeOrganizationId, `cus_${tag}`],
        );
        await tx.query(
          `INSERT INTO commerce.payee_provider_references
             (id, payee_organization_id, provider, provider_payee_reference, recorded_at)
           VALUES ($1, $2, $3, $4, now())`,
          [randomUUID(), job.payeeOrganizationId, provider, `acct_${tag}`],
        );
        // G-COM-002-7: the provider said a moment ago that the company's account is active
        await tx.query(
          `INSERT INTO commerce.payee_status_readings
             (id, payee_provider_reference_id, status, asked_at)
           SELECT $1, id, 'ACTIVE', now() FROM commerce.payee_provider_references
            WHERE payee_organization_id = $2`,
          [randomUUID(), job.payeeOrganizationId],
        );
      });
      return (await create()).data.payment.id;
    }
    async function holdAsked() {
      const paymentId = await created();
      const expectedVersion = await versionOf(paymentId);
      const asked = await inTx((tx) =>
        app.commands.authorizePayment(tx, {
          actor: user(job.payerUserId),
          paymentId,
          expectedVersion,
          scopeVersionId: job.serviceRequestId,
          paymentMethodReference: 'pm_test_1',
        }),
      );
      const followUp = required(asked.followUp);
      return { paymentId, advance: () => inContext(() => app.providerCalls.advance(followUp)) };
    }
    async function captureAsked() {
      const hold = await holdAsked();
      fake.scripts.authorize.script(answer('SUCCEEDED', `pi_${tag}`, PRICE));
      await hold.advance();
      const expectedVersion = await versionOf(hold.paymentId);
      const asked = await inTx((tx) =>
        app.commands.capturePayment(tx, {
          actor: user(staff),
          paymentId: hold.paymentId,
          expectedVersion,
          reason: 'the work is done',
        }),
      );
      const followUp = required(asked.followUp);
      return {
        paymentId: hold.paymentId,
        advance: () => inContext(() => app.providerCalls.advance(followUp)),
      };
    }
    /** The job is cancelled and its news read: the release is asked for and not sent. */
    async function releaseOfHold(paymentId: string) {
      workOrderState = 'CANCELLED';
      const consumer = app.consumers.find((c) => c.name === 'commerce.work-order-cancelled');
      await inTx((tx) =>
        required(consumer).handle(tx, {
          event_id: randomUUID(),
          event_type: 'fixora.service_execution.work_order_cancelled',
          event_version: 1,
          occurred_at: new Date().toISOString(),
          payload: { work_order_id: job.workOrderId, state: 'CANCELLED' },
        }),
      );
      const asked = (await app.queries.getPaymentAsStaff(paymentId)).hold_release_request;
      const operationId = required(asked?.operation_id);
      return () => inContext(() => app.providerCalls.advance({ operationId, read: false }));
    }
    async function captured(): Promise<string> {
      const capture = await captureAsked();
      fake.scripts.capture.script(answer('SUCCEEDED', `pi_${tag}`, PRICE));
      await capture.advance();
      return capture.paymentId;
    }
    const advance = (followUp: Parameters<typeof app.providerCalls.advance>[0] | undefined) =>
      inContext(() => app.providerCalls.advance(required(followUp)));
    async function refund() {
      const paymentId = await captured();
      const expectedVersion = await versionOf(paymentId);
      return {
        paymentId,
        ask: () =>
          inTx((tx) =>
            app.commands.refundPayment(tx, {
              actor: user(staff),
              paymentId,
              expectedVersion,
              amount: { amount_minor: 500, currency: 'USD' },
              reason: 'test refund',
            }),
          ),
      };
    }
    /** A provider report as the API records it: the receipt, then Commerce's record, in one transaction. */
    const report = async (data: Parameters<typeof paymentWebhookData>[0]) => {
      const eventId = `evt_${randomUUID()}`;
      const verified = await verifiedPaymentWebhook(eventId, paymentWebhookData(data));
      return inTx(async (tx) => {
        await recordTestWebhookReceipt(tx, provider, eventId);
        return app.providerWebhooks.record(tx, await readPaymentWebhook(tx, verified, provider));
      });
    };
    const dispute = (stage: 'OPENED' | 'CLOSED_WON', occurredAt: Date) =>
      report({
        subject: 'DISPUTE',
        outcome: 'CONFIRMED',
        providerReference: `dp_${tag}`,
        amount: PRICE,
        occurredAt,
        dispute: { stage, disputedReference: `pi_${tag}` },
      });

    /** The payout of a captured payment, as the creation sweep makes it, with every condition met. */
    async function payable() {
      const paymentId = await captured();
      await inTx(async (tx) => {
        await tx.query(
          `INSERT INTO commerce.work_order_service_facts
             (kind, subject_id, work_order_id, event_id, occurred_at)
           VALUES ('WORK_COMPLETED', $1, $2, $3, now() - interval '1 hour')`,
          [randomUUID(), job.workOrderId, randomUUID()],
        );
      });
      fake.scripts.getPaymentStatus.script(
        succeed({
          found: true,
          subject: 'CAPTURE',
          status: 'SUCCEEDED',
          providerReference: `pi_${tag}`,
          amount: PRICE,
          occurredAt: new Date(),
          processingFee: CARD_FEE,
        }),
      );
      const later = new Date(Date.now() + 5 * 60_000);
      const summary = await inContext(() => app.jobs.createCapturePayouts({ now: later }));
      expect(summary.outcomes).toEqual({ created: 1 });
      const { rows } = await inTx((tx) =>
        tx.query<{ id: string }>('SELECT id FROM commerce.payouts WHERE payment_id = $1', [
          paymentId,
        ]),
      );
      const payoutId = required(rows[0]).id;
      const version = async () => (await app.queries.getPayoutAsStaff(payoutId)).version;
      const evaluateAt = await version();
      const evaluate = () =>
        inTx((tx) =>
          app.commands.evaluatePayoutEligibility(tx, {
            actor: user(staff),
            payoutId,
            expectedVersion: evaluateAt,
          }),
        );
      return { payoutId, version, evaluate };
    }
    async function releaseAsked() {
      const payout = await payable();
      await payout.evaluate();
      const expectedVersion = await payout.version();
      const asked = await inTx((tx) =>
        app.commands.releasePayout(tx, {
          actor: user(staff),
          payoutId: payout.payoutId,
          expectedVersion,
          reason: 'test release',
        }),
      );
      const followUp = required(asked.followUp);
      return {
        payoutId: payout.payoutId,
        advance: () => inContext(() => app.payoutCalls.advance(followUp)),
      };
    }

    /** The sweep of the provider's reports, once the margin has passed. */
    const sweepReports = () =>
      inContext(() =>
        app.jobs.reconcileProviderFacts({
          now: new Date(Date.now() + 11 * 60_000),
          factBatch: 1_000,
        }),
      );

    /** FIX-CON-013 Part 3: staff ask for the payment setup of the company, which has no account yet. */
    const startSetup = () =>
      inContext(() =>
        app.payeeOnboarding.start({
          actor: user(staff),
          payeeOrganizationId: job.payeeOrganizationId,
          reason: 'the company asked for help',
        }),
      );

    return {
      appended,
      startSetup,
      sweepReports,
      fake,
      tag,
      answer,
      create,
      holdAsked,
      captureAsked,
      captured,
      releaseOfHold,
      staffView: (paymentId: string) => app.queries.getPaymentAsStaff(paymentId),
      refund,
      advance,
      dispute,
      report,
      payable,
      releaseAsked,
      rollBackAfter: (key: string | undefined) => {
        rollBackAfter = key;
      },
    };
  }
  type Stage = ReturnType<typeof stage>;

  const OPENED_AT = new Date(Date.now() - 60_000);

  /** What causes each event. The keys must be the events Commerce publishes, no more and no fewer. */
  const CASES: Readonly<Record<string, (s: Stage) => Promise<Change>>> = {
    'fixora.commerce.payment_created@1': (s) => Promise.resolve(s.create),
    'fixora.commerce.payment_authorized@1': async (s) => {
      const hold = await s.holdAsked();
      s.fake.scripts.authorize.script(s.answer('SUCCEEDED', `pi_${s.tag}`, PRICE));
      return hold.advance;
    },
    'fixora.commerce.payment_authorization_failed@1': async (s) => {
      const hold = await s.holdAsked();
      s.fake.scripts.authorize.script(s.answer('DECLINED', `pi_${s.tag}`, null));
      return hold.advance;
    },
    'fixora.commerce.payment_authorization_voided@1': async (s) => {
      const hold = await s.holdAsked();
      s.fake.scripts.authorize.script(s.answer('SUCCEEDED', `pi_${s.tag}`, PRICE));
      await hold.advance();
      s.fake.scripts.releaseAuthorization.script(
        succeed({
          status: 'SUCCEEDED',
          providerReference: `pi_${s.tag}`,
          amount: PRICE,
          occurredAt: new Date(),
          holdAlreadyEnded: false,
        }),
      );
      return s.releaseOfHold(hold.paymentId);
    },
    'fixora.commerce.payment_captured@1': async (s) => {
      const capture = await s.captureAsked();
      s.fake.scripts.capture.script(s.answer('SUCCEEDED', `pi_${s.tag}`, PRICE));
      return capture.advance;
    },
    'fixora.commerce.payment_capture_failed@1': async (s) => {
      const capture = await s.captureAsked();
      s.fake.scripts.capture.script(s.answer('DECLINED', `pi_${s.tag}`, null));
      return capture.advance;
    },
    'fixora.commerce.refund_requested@1': async (s) => (await s.refund()).ask,
    'fixora.commerce.refund_completed@1': async (s) => {
      const asked = await (await s.refund()).ask();
      s.fake.scripts.refund.script(s.answer('SUCCEEDED', `re_${s.tag}`, usd(500n)));
      return () => s.advance(asked.followUp);
    },
    'fixora.commerce.dispute_opened@1': async (s) => {
      await s.captured();
      return () => s.dispute('OPENED', OPENED_AT);
    },
    'fixora.commerce.dispute_resolved@1': async (s) => {
      await s.captured();
      await s.dispute('OPENED', OPENED_AT);
      return () => s.dispute('CLOSED_WON', new Date());
    },
    'fixora.commerce.payout_eligible@1': async (s) => (await s.payable()).evaluate,
    'fixora.commerce.payout_held@1': async (s) => (await s.payable()).evaluate,
    'fixora.commerce.payout_released@1': async (s) => {
      const release = await s.releaseAsked();
      s.fake.scripts.createPayout.script(s.answer('SUCCEEDED', `po_${s.tag}`, PAYOUT));
      return release.advance;
    },
    'fixora.commerce.payout_failed@1': async (s) => {
      const release = await s.releaseAsked();
      s.fake.scripts.createPayout.script(s.answer('DECLINED', `po_${s.tag}`, null));
      return release.advance;
    },
    'fixora.commerce.payout_paid@1': async (s) => {
      const release = await s.releaseAsked();
      s.fake.scripts.createPayout.script(s.answer('SUCCEEDED', `po_${s.tag}`, PAYOUT));
      await release.advance();
      return () =>
        s.report({
          subject: 'PAYOUT_PAID',
          outcome: 'CONFIRMED',
          providerReference: `po_${s.tag}`,
          amount: PAYOUT,
          occurredAt: new Date(),
        });
    },
    'fixora.commerce.reconciliation_exception_created@2': async (s) => {
      const hold = await s.holdAsked();
      s.fake.scripts.authorize.script(fail(new Error('no answer')));
      return hold.advance;
    },
    'fixora.commerce.payee_setup_requested@1': (s) => {
      s.fake.scripts.onboardPayee.script(
        succeed({
          payeeReference: `acct_${s.tag}`,
          onboarding: null,
          occurredAt: new Date(),
        }),
      );
      return Promise.resolve(s.startSetup);
    },
  };

  const stored = async (events: readonly EventEnvelope[]): Promise<string[]> => {
    const { rows } = await inTx((tx) =>
      tx.query<{ id: string }>('SELECT id FROM platform.outbox_events WHERE id = ANY($1::uuid[])', [
        events.map((event) => event.event_id) as unknown as string,
      ]),
    );
    return rows.map((row) => row.id).sort();
  };
  const idsOf = (events: readonly EventEnvelope[]) => events.map((event) => event.event_id).sort();

  const publisher = createMemoryEventPublisher();
  /** Ticks the real dispatcher until nothing is due; what this drain published. */
  const drain = async (): Promise<readonly EventEnvelope[]> => {
    const before = publisher.published.length;
    const dispatcher = createOutboxDispatcher({
      database: db(),
      publisher,
      logger,
      settings: {
        batchSize: 50,
        maxAttempts: 3,
        backoffBaseMs: 100,
        backoffMaxMs: 1_000,
        publishTimeoutMs: 2_000,
      },
    });
    for (let tick = 0; tick < 20; tick += 1) {
      const result = await dispatcher.tick();
      expect(result).toMatchObject({ failed: 0, parked: 0 });
      if (result.claimed === 0) return publisher.published.slice(before);
    }
    throw new Error('the outbox never drained');
  };

  test('every published event has a case, and every registered one is published or retired', () => {
    const keys = (events: typeof COMMERCE_PUBLISHED_EVENTS) =>
      events.map((event) => `${event.eventType}@${String(event.version)}`);
    const published = keys(COMMERCE_PUBLISHED_EVENTS);
    expect(Object.keys(CASES).sort()).toEqual([...published].sort());
    expect([...published, ...keys(RETIRED_COMMERCE_EVENTS)].sort()).toEqual([...REGISTERED].sort());
  });

  test.each(Object.keys(CASES))(
    '%s: rolled back, nothing is published; committed, published once and valid',
    async (key) => {
      const s = stage();
      const prepare = CASES[key];
      if (prepare === undefined) throw new Error('no case');
      const change = await prepare(s);
      await drain();

      const before = s.appended.length;
      s.rollBackAfter(key);
      await expect(change()).rejects.toThrow(/rolled back after the append/);
      s.rollBackAfter(undefined);
      const lost = s.appended.slice(before);
      expect(lost.filter((event) => keyOf(event) === key)).toHaveLength(1);
      expect(await stored(lost)).toEqual([]);
      expect(await drain()).toEqual([]);

      const again = s.appended.length;
      await change();
      const kept = s.appended.slice(again);
      expect(kept.filter((event) => keyOf(event) === key)).toHaveLength(1);
      expect(await stored(kept)).toEqual(idsOf(kept));
      const published = await drain();
      expect(idsOf(published)).toEqual(idsOf(kept));
      for (const event of published) {
        expect(validateEvent(contracts, event), keyOf(event)).toMatchObject({ ok: true });
      }
      const [event] = published.filter((one) => keyOf(one) === key);
      expect(event?.metadata).toMatchObject({ producer: 'commerce' });
      expect(await drain()).toEqual([]);
    },
  );

  test('G-COM-004-9: a report that matches no payment is published once as version 2, valid, with no payment', async () => {
    const s = stage();
    await s.report({
      subject: 'REFUND',
      outcome: 'CONFIRMED',
      providerReference: `re_${s.tag}`,
      amount: usd(5_000n),
      occurredAt: new Date(),
    });
    await drain();
    const before = s.appended.length;
    await s.sweepReports();
    const opened = s.appended.slice(before);
    expect(opened.map((event) => [keyOf(event), event.payload])).toEqual([
      [
        'fixora.commerce.reconciliation_exception_created@2',
        expect.objectContaining({ payment_id: null, kind: 'UNMATCHED_REFUND' }),
      ],
    ]);
    const published = await drain();
    expect(idsOf(published)).toEqual(idsOf(opened));
    for (const event of published) {
      expect(validateEvent(contracts, event)).toMatchObject({ ok: true });
    }
    await s.sweepReports();
    expect(await drain()).toEqual([]);
  });

  test("G-COM-004-11: the worker's payout job asks the REAL Trust & Risk for the release rule: none, a rule that says no, a rule that says yes", async () => {
    const declared = createDeclaredPolicies([...COMMERCE_POLICY_DEFINITIONS]);
    const risk = createTrustRiskApplication({
      database: db(),
      declared,
      logger,
      telemetry: NOOP_TELEMETRY,
      outbox,
    }).commands;
    const user = () => ({ type: 'user' as const, id: randomUUID() });
    /** An ACTIVE version of the release rule, through Trust & Risk's own commands. */
    const activate = async (values: Readonly<Record<string, unknown>>): Promise<void> => {
      const [creator, approver] = [user(), user()];
      const created = await inTx((tx) =>
        risk.createPolicyVersion(tx, {
          policyName: payoutReleasePolicy.name,
          scope: {},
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
          reason: 'fixture for the payout evaluation test',
          environment: 'staging',
          approverIsSoleHolder: false,
          actor: approver,
        }),
      );
      await inTx((tx) =>
        risk.activatePolicyVersion(tx, {
          environment: 'development' as const,
          versionId: approved.policy_version_id,
          expectedVersion: approved.version,
          reason: 'fixture for the payout evaluation test',
          actor: approver,
        }),
      );
    };
    const { payoutId } = await stage().payable();
    const reconcile = createCommerceWorker({
      database: db(),
      logger,
      telemetry: NOOP_TELEMETRY,
      outbox,
      payoutEvaluation: { decisionDatabase: db(), declared, serviceVersion: 'test' },
    }).reconcilePaymentsJob;
    const run = () =>
      reconcile.run({
        signal: new AbortController().signal,
        correlationId: randomUUID(),
        runBoundMs: reconcile.runBoundMs,
        boundReached: () => false,
      });
    const rows = async (sql: string) =>
      (await inTx((tx) => tx.query<Record<string, unknown>>(sql, [payoutId]))).rows;
    const stateOf = async () =>
      (await rows('SELECT state FROM commerce.payouts WHERE id = $1')).map((row) => row.state);
    const decisions = () =>
      rows(
        'SELECT outcome, actor_type, actor_id FROM risk.policy_decisions WHERE subject_id = $1 ORDER BY evaluated_at',
      );
    const asked = {
      outcome: 'allow',
      actor_type: 'system',
      actor_id: systemActorId('commerce.reconcile-payments'),
    };

    // no active version: not configured, which is an answer and not a failure
    expect(await run()).toMatchObject({
      outcome: 'succeeded',
      summary: { evaluation_reason_release_rule_unconfigured: 1 },
    });
    expect(await decisions()).toEqual([]);
    expect(await stateOf()).toEqual(['NOT_ELIGIBLE']);

    // the work was completed an hour ago and the rule asks for a day
    await activate({ requireCustomerSignoff: false, reviewPeriodSeconds: 86_400 });
    const waiting = await run();
    expect(waiting).toMatchObject({
      outcome: 'succeeded',
      summary: { evaluation_reason_review_period_not_elapsed: 1 },
    });
    expect(waiting.summary).not.toHaveProperty('evaluation_failed');
    // looked at again and again, a payout that waits leaves no decision record
    await run();
    await run();
    expect(await decisions()).toEqual([]);
    expect(await stateOf()).toEqual(['NOT_ELIGIBLE']);

    // a new version counts on the next run: the payout waits in HOLD for a person, and nothing is sent
    await activate({ requireCustomerSignoff: false, reviewPeriodSeconds: 0 });
    expect(await run()).toMatchObject({ outcome: 'succeeded', summary: { evaluation_held: 1 } });
    expect(await decisions()).toEqual([asked]);
    expect(await stateOf()).toEqual(['HOLD']);
    expect(
      await rows(
        "SELECT actor_type, actor_id FROM platform.audit_events WHERE resource_id = $1 AND action = 'payout.eligibility.evaluate'",
      ),
    ).toEqual([{ actor_type: 'system', actor_id: asked.actor_id }]);
  });

  test('G-COM-004-1: the payments job frees the hold of a job that ended; when a work order cannot be read, its other steps still run', async () => {
    const s = stage();
    const hold = await s.holdAsked();
    s.fake.scripts.authorize.script(s.answer('SUCCEEDED', `pi_${s.tag}`, PRICE));
    await hold.advance();
    let away = true;
    const worker = createCommerceWorker({
      database: db(),
      logger,
      telemetry: NOOP_TELEMETRY,
      outbox,
      providers: s.fake.providers,
      jobEnds: createJobEndPorts({
        serviceExecution: {
          getApprovedScopeVersion: (workOrderId) =>
            away
              ? Promise.reject(new Error('away'))
              : Promise.resolve({
                  workOrderId,
                  serviceRequestId: 'request',
                  assignmentId: 'assignment',
                  workOrderState: 'SCOPE_CONFIRMED',
                  workStart: 'NOT_STARTED',
                  current: null,
                  changePending: false,
                } as never),
        },
        requestFacts: () => Promise.resolve({ requesterUserId: 'payer' }),
        assignmentContext: () =>
          Promise.resolve({
            serviceRequestId: 'request',
            // an hour ago: no request from before is still running
            endedAt: new Date(Date.now() - 3_600_000),
            endReason: 'STAFF_TAKEOVER',
          }),
      }),
    });
    const run = async () => {
      const from = sink.records.length;
      await worker.paymentsRunner.process({
        id: 'release',
        name: RECONCILE_PROVIDER_FACTS_JOB,
        data: {},
        attempt: 1,
        final: true,
      });
      return sink.records.slice(from);
    };
    const first = await run();
    expect(first.find((r) => r.message === 'commerce release-holds run')).toMatchObject({
      examined: 1,
      check_failed: 1,
    });
    expect(first.map((r) => r.message)).toContain('commerce create-capture-payouts run');
    away = false;
    s.fake.scripts.releaseAuthorization.script(s.answer('SUCCEEDED', `pi_${s.tag}`, PRICE));
    const second = await run();
    expect(second.find((r) => r.message === 'commerce release-holds run')).toMatchObject({
      job_ended: 1,
      release_applied: 1,
    });
    expect(await s.staffView(hold.paymentId)).toMatchObject({ hold_release: 'RELEASED' });
    expect(s.fake.scripts.capture.callCount).toBe(0);
    await drain();
  });

  test('FIX-COM-005 D-12: no audit row, event or worker log line of a payment or a payout holds a card number, a key or a provider reference', async () => {
    // the scan finds each shape, so an empty result means something
    for (const shape of [...KEY_SHAPES, CARD_SHAPE, 'pm_test_1', 'po_0a1b2c3d', 'acct_0a1b2c3d']) {
      expect(FORBIDDEN.test(JSON.stringify([{ message: `x ${shape} y` }])), shape).toBe(true);
    }
    const since = sink.records.length;
    // a provider error that carries what must never be kept, on a hold and on a payout
    const leaking = () => fail(new Error(['refused', ...KEY_SHAPES, CARD_SHAPE].join(' ')));
    const paying = stage();
    const hold = await paying.holdAsked();
    paying.fake.scripts.authorize.script(leaking());
    expect(await hold.advance()).toMatchObject({ kind: 'RECONCILIATION' });
    const releasing = stage();
    const release = await releasing.releaseAsked();
    releasing.fake.scripts.createPayout.script(leaking());
    expect(await release.advance()).toMatchObject({ kind: 'RECONCILIATION' });
    const released = stage();
    const paid = await released.releaseAsked();
    released.fake.scripts.createPayout.script(
      released.answer('SUCCEEDED', `po_${released.tag}`, PAYOUT),
    );
    await paid.advance();
    await drain();
    // the worker's own jobs over all of it, and one that fails with the same error
    const worker = createCommerceWorker({
      database: db(),
      logger,
      telemetry: NOOP_TELEMETRY,
      outbox,
    });
    await worker.reconcilePaymentsJob.run({
      signal: new AbortController().signal,
      correlationId: randomUUID(),
      runBoundMs: worker.reconcilePaymentsJob.runBoundMs,
      boundReached: () => false,
    });
    const job = {
      id: 'scan',
      name: RECONCILE_PROVIDER_FACTS_JOB,
      data: {},
      attempt: 1,
      final: true,
    };
    await worker.paymentsRunner.process(job);
    await worker.paymentsRunner.onExhausted(
      job,
      new Error(['refused', ...KEY_SHAPES, CARD_SHAPE].join(' ')),
    );

    // the same jobs with a provider: an unknown hold is read and a captured payment gets its payout,
    // each first met by the leaking error, then by an answer that names the provider's references
    let now = Date.now();
    const jobsWith = (s: Stage) =>
      createCommerceWorker({
        database: db(),
        logger,
        telemetry: NOOP_TELEMETRY,
        outbox,
        providers: s.fake.providers,
        clock: () => new Date(now),
        payoutEvaluation: {
          decisionDatabase: db(),
          declared: createDeclaredPolicies([...COMMERCE_POLICY_DEFINITIONS]),
          serviceVersion: 'test',
        },
      });
    /** One run of the payments job, two hours after the last one (a read waits one); the counts it logged. */
    const runPaymentsJob = async (s: Stage) => {
      now += 2 * 60 * 60_000;
      const from = sink.records.length;
      await jobsWith(s).paymentsRunner.process(job);
      const logged = (message: string) =>
        sink.records.slice(from).find((record) => record.message === message);
      return {
        sweep: logged('commerce reconcile-provider-facts run'),
        payouts: logged('commerce create-capture-payouts run'),
      };
    };
    const capturing = stage();
    const paymentId = await capturing.captured();
    const reads = (s: Stage) => s.fake.scripts.getPaymentStatus.callCount;
    const found = (s: Stage, subject: 'AUTHORIZATION' | 'CAPTURE') =>
      succeed({
        found: true,
        subject,
        status: 'SUCCEEDED',
        providerReference: `pi_${s.tag}`,
        amount: PRICE,
        occurredAt: new Date(),
        ...(subject === 'CAPTURE' ? { processingFee: CARD_FEE } : {}),
      });
    paying.fake.scripts.getPaymentStatus.script(leaking(), found(paying, 'AUTHORIZATION'));
    await runPaymentsJob(paying);
    expect(reads(paying)).toBe(1);
    expect((await runPaymentsJob(paying)).sweep).toMatchObject({
      provider_composed: true,
      read_resolved: 1,
    });
    expect(reads(paying)).toBe(2);
    capturing.fake.scripts.getPaymentStatus.script(leaking(), found(capturing, 'CAPTURE'));
    expect((await runPaymentsJob(capturing)).payouts).toMatchObject({ captures: 1 });
    expect((await runPaymentsJob(capturing)).payouts).toMatchObject({ captures: 1, created: 1 });
    expect(reads(capturing)).toBe(2);
    // the job that hands stranded calls to a person, then evaluates the payout just created
    const reconcile = jobsWith(capturing).reconcilePaymentsJob;
    const evaluated = await reconcile.run({
      signal: new AbortController().signal,
      correlationId: randomUUID(),
      runBoundMs: reconcile.runBoundMs,
      boundReached: () => false,
    });
    const examined = (evaluated.summary as { evaluation_examined?: number } | null)
      ?.evaluation_examined;
    expect(examined).toBeGreaterThan(0);
    await drain();

    const all = async (sql: string) => (await inTx((tx) => tx.query(sql))).rows;
    const audit = await all(
      'SELECT action, resource_id, before_summary, after_summary, reason FROM platform.audit_events',
    );
    const events = await all('SELECT event_type, payload_json FROM platform.outbox_events');
    const payouts = (await all('SELECT id::text AS id FROM commerce.payouts')).map((r) => r.id);
    // the payout the worker's own job created is among them
    const [made] = await all(
      `SELECT id::text AS id FROM commerce.payouts WHERE payment_id = '${paymentId}'`,
    );
    expect(audit).toContainEqual(
      expect.objectContaining({ action: 'payout.create', resource_id: made?.id }),
    );
    // each place really holds rows about payouts, and the worker really logged its runs
    expect(audit.filter((r) => payouts.includes(r.resource_id)).length).toBeGreaterThan(2);
    expect(
      events.filter((r) => String(r.event_type).startsWith('fixora.commerce.payout_')).length,
    ).toBeGreaterThan(2);
    const messages = sink.records.slice(since).map((r) => r.message);
    expect(messages).toEqual(
      expect.arrayContaining([
        'commerce reconcile-provider-facts run',
        'commerce create-capture-payouts run',
        'commerce payments job failed; the next slot runs again',
      ]),
    );
    for (const [name, value] of [
      ['audit', audit],
      ['events', events],
      ['worker logs', sink.records],
    ] as const) {
      expect(FORBIDDEN.exec(JSON.stringify(value))?.[0], name).toBeUndefined();
    }
  });
});
