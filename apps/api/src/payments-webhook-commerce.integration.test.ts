import { createHmac, randomUUID } from 'node:crypto';

import { composeCommerceApplication } from '@fixora/domain-commerce/application';
import { DENY_ALL_AUTHORIZER } from '@fixora/platform-auth';
import { SecretValue } from '@fixora/platform-config';
import { type Database, createDatabase, databaseSection } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { findRepositoryRoot, loadEventContracts, systemActorId } from '@fixora/platform-events';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { WEBHOOK_RECEIPT_RETENTION } from '@fixora/platform-idempotency';
import {
  STRIPE_WEBHOOK_API_VERSION,
  createStripeWebhookVerifier,
} from '@fixora/platform-payments-stripe';
import { createOutbox } from '@fixora/platform-outbox';
import {
  TEST_SIGNATURE_HEADER,
  createTestWebhookVerifier,
  signTestWebhook,
} from '@fixora/platform-webhooks/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { UNSELECTED_PROVIDER } from './http/authentication.js';
import { createRouter } from './http/router.js';
import { type ApiServer, createApiServer } from './http/server.js';
import { paymentWebhookRoutes } from './routes/payments-webhook.js';
import { holdLockFor } from './test-support/held-lock.js';

/**
 * FIX-COM-004 Part 2 (plan P2-D4, P2-D8; FIX-COM-006 second review B1) on the real pipeline and
 * database: the payments webhook route with the test verifier only (a made-up scheme, never a
 * provider's) and Commerce's own recorder, composed here for the test (no deployable composes it:
 * OD-W6-17). The receipt, the provider event and the fact Commerce keeps commit together; a resend
 * and a re-signed changed body under the same event id are answered as duplicates and record
 * nothing more. The application of joined facts is proven in Commerce's own suite. The last tests use the
 * Stripe verifier with a secret made here (G-COM-006-3); nothing is sent to Stripe.
 */
function testDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL;
  if (raw === undefined || raw === '')
    throw new Error('DATABASE_URL must be set; the FIX-COM-004 API suite fails closed without it');
  const outcome = databaseSection.fields.DATABASE_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`DATABASE_URL ${outcome.reason}`);
  return outcome.value;
}

const SECRET = 'com004-integration-secret';
const AT = new Date('2026-11-28T10:00:00.000Z');
const identity = {
  service_name: 'fixora-api',
  service_version: 'test',
  environment: 'development',
} as const;

describe('FIX-COM-004 Part 2: the payments webhook route with Commerce recorder', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  let server: ApiServer | undefined;
  let base = '';
  let commerce: ReturnType<typeof composeCommerceApplication> | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const adm = (): DatabaseTestAdmin => {
    if (admin === undefined) throw new Error('admin not initialised');
    return admin;
  };

  beforeAll(async () => {
    const logger = createLogger({ identity, sink: createMemorySink() });
    database = createDatabase({
      // one second here, three in the API: a report is saved and applied although it waits longer (G-COM-005-62)
      lockWaitMs: 1_000,
      config: { DATABASE_URL: new SecretValue(testDatabaseUrl()) },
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
    commerce = composeCommerceApplication({
      database,
      logger,
      outbox: createOutbox({
        contracts: loadEventContracts({ repositoryRoot: findRepositoryRoot(process.cwd()) ?? '' }),
      }),
    });
    server = createApiServer({
      router: createRouter(
        paymentWebhookRoutes({
          provider: 'acme',
          verifier: createTestWebhookVerifier({ secret: SECRET }),
          database,
          recorder: commerce.providerWebhooks.recorder,
          payeeChanged: commerce.payeeStatus.askAfterReport,
        }),
      ),
      logger,
      database,
      provider: UNSELECTED_PROVIDER,
      authorizer: DENY_ALL_AUTHORIZER,
      settings: { bodyLimitBytes: 4096, requestTimeoutMs: 5000 },
    });
    base = `http://127.0.0.1:${String((await server.listen(0, '127.0.0.1')).port)}`;
  });

  afterAll(async () => {
    try {
      await server?.close(1000);
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  const body = (id: string, data: unknown) => JSON.stringify({ id, type: 'payment.fact', data });
  const deliver = (text: string) =>
    fetch(`${base}/webhooks/payments/acme`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [TEST_SIGNATURE_HEADER]: signTestWebhook(SECRET, text),
      },
      body: text,
    });
  const capture = (minor: number) => ({
    subject: 'CAPTURE',
    outcome: 'CONFIRMED',
    provider_reference: 'ch_route_1',
    amount: { amount_minor: minor, currency: 'USD' },
    occurred_at: AT.toISOString(),
    operation_id: null,
  });
  const recorded = (eventId: string) =>
    adm().rows<{ event_kind: string; occurred_at: Date; disposition: string; amount: string }>(
      `SELECT e.event_kind, e.occurred_at, f.disposition, a.amount_minor::text AS amount
         FROM commerce.provider_events e
         JOIN commerce.provider_event_facts f ON f.provider_event_id = e.id
         LEFT JOIN commerce.provider_event_fact_amounts a ON a.provider_event_id = e.id
        WHERE e.provider = 'acme' AND e.provider_event_id = $1`,
      [eventId],
    );

  test('a verified delivery is recorded with its fact in the receipt; a resend and a re-signed changed body record nothing more', async () => {
    const first = await deliver(body('evt_route_1', capture(12_550)));
    expect(first.status).toBe(202);
    expect(await first.json()).toMatchObject({
      data: { event_id: 'evt_route_1', duplicate: false },
    });
    // no call record holds the reference: the fact is HELD, never applied (ADR-0019 PC-7)
    expect(await recorded('evt_route_1')).toEqual([
      { event_kind: 'CAPTURE_CONFIRMED', occurred_at: AT, disposition: 'HELD', amount: '12550' },
    ]);
    for (const text of [body('evt_route_1', capture(12_550)), body('evt_route_1', capture(99))]) {
      const again = await deliver(text);
      expect(again.status).toBe(202);
      expect(await again.json()).toMatchObject({ data: { duplicate: true } });
    }
    expect(await recorded('evt_route_1')).toHaveLength(1);
  });

  test('a report whose records are held for longer than the limit is saved and applied once; a second delivery is a duplicate', async () => {
    const over = await holdLockFor(
      db(),
      1_600,
      'LOCK TABLE commerce.provider_events IN SHARE MODE',
    );
    const started = Date.now();
    const text = body('evt_held_lock', { ...capture(12_550), provider_reference: 'ch_held_lock' });
    const first = await deliver(text);
    await over();
    expect(first.status).toBe(202);
    expect(Date.now() - started).toBeGreaterThan(1_200);
    expect(await recorded('evt_held_lock')).toHaveLength(1);
    expect(await (await deliver(text)).json()).toMatchObject({ data: { duplicate: true } });
    expect(await recorded('evt_held_lock')).toHaveLength(1);
  });

  const markers = (eventId: string) =>
    adm().rows(
      "SELECT 1 FROM platform.idempotency_records WHERE operation = 'webhook:payments.acme' AND idempotency_key = $1",
      [eventId],
    );
  const daysOn = (days: number) => new Date(Date.now() + days * 86_400_000);
  /** 31 days later the retention job deletes the marker. */
  const expireMarker = async (eventId: string) => {
    await db().transaction((tx) =>
      WEBHOOK_RECEIPT_RETENTION.expire(tx, {
        actor: { type: 'system', id: systemActorId('retention-expiry') },
        asOf: daysOn(31),
        cutoff: daysOn(1),
        batchSize: 1000,
      }),
    );
    expect(await markers(eventId)).toEqual([]);
  };

  /**
   * G-COM-006-2: the receipt marker expires 30 days after the claim. Commerce's own record of the
   * event stays for good, so a replay after that changes nothing. The two ways it could: a second
   * application of the fact, and the after-commit settlement of a call whose answer was lost.
   */
  test('a replay after its receipt marker expired records, settles and moves nothing, whatever its body', async () => {
    const OPERATION = '7a1d4c52-6f0b-4b2e-9a37-0c5d2e8f4b10';
    const call = async () =>
      (
        await adm().rows<{ state: string; settled_event_id: string | null }>(
          'SELECT state, settled_event_id FROM platform.payment_provider_calls WHERE operation_id = $1',
          [OPERATION],
        )
      )[0];
    const named = (outcome: 'CONFIRMED' | 'DECLINED') => ({
      ...capture(12_550),
      outcome,
      provider_reference: 'ch_late',
      operation_id: OPERATION,
    });
    /** Every row a late replay could add or change, in both schemas. */
    const picture = async () => ({
      call: await call(),
      event: await recorded('evt_late'),
      counts: await adm().rows(
        `SELECT (SELECT count(*) FROM commerce.provider_events)::int AS events,
                (SELECT count(*) FROM commerce.provider_event_facts)::int AS facts,
                (SELECT count(*) FROM commerce.reconciliation_items)::int AS items,
                (SELECT count(*) FROM platform.audit_events)::int AS audits,
                (SELECT count(*) FROM platform.outbox_events)::int AS published,
                (SELECT count(*) FROM platform.payment_provider_call_amounts)::int AS amounts`,
      ),
    });

    // the webhook came first: no call record yet, so the fact is held and nothing is settled
    expect((await deliver(body('evt_late', named('CONFIRMED')))).status).toBe(202);
    expect((await recorded('evt_late'))[0]?.disposition).toBe('HELD');
    // then the call's record, its answer lost: the state a replay could still settle
    await adm().rows(
      `INSERT INTO platform.payment_provider_calls
         (operation_id, operation, provider, request_fingerprint, state, attempt, lease_expires_at, failure_code)
       VALUES ($1, 'capture', 'acme', repeat('a', 64), 'UNKNOWN', 1, now(), 'PROVIDER_OUTCOME_UNKNOWN')`,
      [OPERATION],
    );
    await adm().rows(
      `INSERT INTO platform.payment_provider_call_amounts (operation_id, role, amount_minor, currency)
       VALUES ($1, 'ASKED', 12550, 'USD')`,
      [OPERATION],
    );

    const before = await picture();
    for (const outcome of ['CONFIRMED', 'DECLINED'] as const) {
      await expireMarker('evt_late');
      expect((await deliver(body('evt_late', named(outcome)))).status).toBe(202);
    }
    // the settlement runs after the answer is sent, so a new event proves what the replay did not do
    const pause = () => new Promise((resolve) => setTimeout(resolve, 250));
    await pause();
    expect(await picture()).toEqual(before);
    expect(await call()).toEqual({ state: 'UNKNOWN', settled_event_id: null });
    // the replay is marked again, so the next one stops at the receipt
    expect(await markers('evt_late')).toHaveLength(1);

    // the control: the same news under a new event id does settle this call
    expect((await deliver(body('evt_new', named('CONFIRMED')))).status).toBe(202);
    await expect.poll(call).toEqual({ state: 'SUCCEEDED', settled_event_id: 'evt_new' });
  });

  test('a dispute is recorded and kept for a person; nothing is published', async () => {
    const dispute = {
      subject: 'DISPUTE',
      outcome: 'CONFIRMED',
      provider_reference: 'dp_route_1',
      amount: { amount_minor: 100, currency: 'USD' },
      occurred_at: AT.toISOString(),
    };
    expect((await deliver(body('evt_route_2', dispute))).status).toBe(202);
    expect((await recorded('evt_route_2'))[0]?.disposition).toBe('KEPT');
    expect(
      await adm().rows(
        "SELECT 1 FROM platform.outbox_events WHERE event_type LIKE 'fixora.commerce.%'",
      ),
    ).toEqual([]);
  });

  /**
   * G-COM-006-2 with G-COM-004-9 (row 6 of its plan): the sweep needs the receipt to apply a waiting
   * dispute, so without it the dispute is never applied. A person must know of it before that.
   */
  test('a dispute still waiting for its charge reaches a person some minutes later, well before its receipt expires, and stays with them after', async () => {
    const dispute = {
      subject: 'DISPUTE',
      outcome: 'CONFIRMED',
      provider_reference: 'dp_waiting',
      amount: { amount_minor: 30_000, currency: 'USD' },
      occurred_at: AT.toISOString(),
      dispute_stage: 'OPENED',
      disputed_reference: 'pi_never_recorded',
    };
    const items = () =>
      adm().rows<{ kind: string; status: string }>(
        `SELECT i.kind, i.status FROM commerce.reconciliation_items i
           JOIN commerce.provider_events e ON e.id = i.provider_event_id
          WHERE e.provider_event_id = 'evt_waiting'`,
      );
    const swept = () =>
      adm().rows(
        `SELECT 1 FROM commerce.provider_event_fact_sweeps s
           JOIN commerce.provider_events e ON e.id = s.provider_event_id
          WHERE e.provider_event_id = 'evt_waiting'`,
      );
    const sweep = async (days: number) => {
      if (commerce === undefined) throw new Error('commerce not composed');
      return commerce.jobs.reconcileProviderFacts({ now: daysOn(days) });
    };
    const told = [{ kind: 'UNMATCHED_DISPUTE', status: 'OPEN' }];

    expect((await deliver(body('evt_waiting', dispute))).status).toBe(202);
    const minutes = (n: number) => n / (24 * 60);
    await sweep(minutes(8));
    expect(await items()).toEqual([]);
    await sweep(minutes(12));
    expect(await items()).toEqual(told);
    // it names a charge, so it still waits: a capture recorded later joins it
    expect(await swept()).toEqual([]);
    // told while the receipt is still there: weeks before the retention job may delete it
    expect(await markers('evt_waiting')).toHaveLength(1);

    await expireMarker('evt_waiting');
    await sweep(31);
    // the provider's own late resend changes nothing either
    expect((await deliver(body('evt_waiting', dispute))).status).toBe(202);
    await sweep(32);
    expect(await items()).toEqual(told);
  });

  /** G-COM-006-3, end to end with the Stripe verifier: signed in the test, no provider is called. */
  describe('an event of Stripe that cannot be read', () => {
    const secret = `whsec_${randomUUID()}`;
    let stripe: ApiServer | undefined;
    let url = '';
    beforeAll(async () => {
      if (commerce === undefined) throw new Error('commerce not composed');
      stripe = createApiServer({
        router: createRouter(
          paymentWebhookRoutes({
            provider: 'stripe',
            verifier: createStripeWebhookVerifier({ secret: new SecretValue(secret) }),
            database: db(),
            recorder: commerce.providerWebhooks.recorder,
            payeeChanged: commerce.payeeStatus.askAfterReport,
          }),
        ),
        logger: createLogger({ identity, sink: createMemorySink() }),
        database: db(),
        provider: UNSELECTED_PROVIDER,
        authorizer: DENY_ALL_AUTHORIZER,
        settings: { bodyLimitBytes: 4096, requestTimeoutMs: 5000 },
      });
      url = `http://127.0.0.1:${String((await stripe.listen(0, '127.0.0.1')).port)}/webhooks/payments/stripe`;
    });
    afterAll(async () => {
      await stripe?.close(1000);
    });

    const eventOf = (id: string, changes: Record<string, unknown> = {}) =>
      JSON.stringify({
        id,
        object: 'event',
        api_version: STRIPE_WEBHOOK_API_VERSION,
        account: 'acct_Fx0000000001',
        created: 1_764_590_400,
        livemode: false,
        type: 'refund.updated',
        data: { object: { id: 're_Fx0000000001', status: 'a_new_status', amount: 12_345 } },
        request: null,
        ...changes,
      });
    const send = (text: string, signedWith = secret) => {
      const at = Math.floor(Date.now() / 1000);
      const signature = createHmac('sha256', signedWith)
        .update(`${String(at)}.${text}`)
        .digest('hex');
      return fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'stripe-signature': `t=${String(at)},v1=${signature}`,
        },
        body: text,
      });
    };
    const held = () =>
      adm().rows<{ provider_event_id: string; kind: string; status: string }>(
        `SELECT u.provider_event_id, u.event_type, u.provider_payee_reference, i.kind, i.status
           FROM commerce.unreadable_provider_events u
           JOIN commerce.reconciliation_items i ON i.id = u.reconciliation_item_id
          WHERE u.provider = 'stripe' ORDER BY u.created_at`,
      );
    const receiptsOfStripe = () =>
      adm().rows<{ idempotency_key: string }>(
        "SELECT idempotency_key FROM platform.idempotency_records WHERE operation = 'webhook:payments.stripe'",
      );

    test('forged, live or of another version: refused as before, and nothing is stored', async () => {
      expect((await send(eventOf('evt_forged'), `whsec_${randomUUID()}`)).status).toBe(401);
      for (const changes of [
        { livemode: true },
        { api_version: '2020-08-27' },
        { account: null },
      ]) {
        expect((await send(eventOf('evt_wrong', changes))).status).toBe(400);
      }
      expect(await held()).toEqual([]);
      expect(await receiptsOfStripe()).toEqual([]);
    });

    test('authentic: 202, one item and one announcement, however often it comes', async () => {
      for (const id of ['evt_odd1', 'evt_odd1', 'evt_odd2']) {
        const answer = await send(eventOf(id));
        expect(answer.status).toBe(202);
        expect(JSON.stringify(await answer.json())).not.toContain('a_new_status');
      }
      const row = {
        event_type: 'refund.updated',
        provider_payee_reference: 'acct_Fx0000000001',
        kind: 'UNREADABLE_PROVIDER_EVENT',
        status: 'OPEN',
      };
      expect(await held()).toEqual([
        { provider_event_id: 'evt_odd1', ...row },
        { provider_event_id: 'evt_odd2', ...row },
      ]);
      // announced through the real event contracts, without a word of the event itself
      const announced = await adm().rows<{ payload: unknown }>(
        `SELECT payload_json AS payload FROM platform.outbox_events
          WHERE payload_json::text LIKE '%UNREADABLE_PROVIDER_EVENT%'`,
      );
      expect(announced).toHaveLength(1);
      expect(JSON.stringify(announced)).not.toMatch(/evt_odd|a_new_status|12345|acct_/);
    });

    test('once the code can read it, the same event sent again is taken as an ordinary report', async () => {
      const readable = eventOf('evt_odd1', {
        data: {
          object: { id: 're_Fx0000000001', status: 'succeeded', amount: 12_345, currency: 'usd' },
        },
      });
      const answer = await send(readable);
      expect(await answer.json()).toMatchObject({
        data: { event_id: 'evt_odd1', duplicate: false },
      });
      expect(
        await adm().rows(
          "SELECT event_kind FROM commerce.provider_events WHERE provider = 'stripe' AND provider_event_id = 'evt_odd1'",
        ),
      ).toEqual([{ event_kind: 'REFUND_CONFIRMED' }]);
    });
  });
});
