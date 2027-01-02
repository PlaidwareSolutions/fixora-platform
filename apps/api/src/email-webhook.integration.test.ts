import { createHmac, randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { composeEngagementApplication } from '@fixora/domain-engagement/application';
import { DENY_ALL_AUTHORIZER } from '@fixora/platform-auth';
import { SecretValue } from '@fixora/platform-config';
import { type Database, createDatabase, databaseSection } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';
import type { EmailProviderConfig } from '@fixora/platform-notifications/resend';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { composeEmailWebhook } from './composition/email-webhook.js';
import { UNSELECTED_PROVIDER } from './http/authentication.js';
import { createRouter } from './http/router.js';
import { type ApiServer, createApiServer } from './http/server.js';
import { emailWebhookRoutes } from './routes/email-webhook.js';
import { holdLockFor } from './test-support/held-lock.js';

/**
 * FIX-ENG-006 acceptance criteria "a duplicate provider callback is applied once; an unsigned or
 * wrongly signed callback is refused" and "a bounce creates a suppression", on the real pipeline,
 * the real Resend verifier (Svix scheme), the real Engagement application and PostgreSQL. The
 * composition is built with a TEST switch-on record (on main the record is `null` and nothing is
 * composed, proved last). The bodies are the documented event shapes, built and signed here with a
 * test secret: no call to the vendor. The SENT email attempt with its provider message id is seeded
 * by SQL: while OD-W7-10 is open no command can produce it (plan section 4).
 */
function testDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL;
  if (raw === undefined || raw === '') throw new Error('DATABASE_URL must be set');
  const outcome = databaseSection.fields.DATABASE_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`DATABASE_URL ${outcome.reason}`);
  return outcome.value;
}

const KEY = Buffer.from('eng006-webhook-key-0123456789abcdef');
const NOW = new Date('2026-11-28T12:00:00.000Z');
const NOW_S = String(NOW.getTime() / 1000);
const identity = {
  service_name: 'fixora-api',
  service_version: 'test',
  environment: 'development',
} as const;
const root = findRepositoryRoot(dirname(fileURLToPath(import.meta.url)));
if (root === undefined) throw new Error('no repository root');

const config = (provider: 'none' | 'resend'): EmailProviderConfig => ({
  EMAIL_PROVIDER: provider,
  EMAIL_PROVIDER_SECRET: undefined,
  EMAIL_PROVIDER_WEBHOOK_SECRET: new SecretValue(`whsec_${KEY.toString('base64')}`),
  EMAIL_PROVIDER_FROM_ADDRESS: undefined,
  EMAIL_PROVIDER_WEBHOOK_TOLERANCE_SECONDS: 300,
  EMAIL_PROVIDER_DAILY_SEND_LIMIT: undefined,
  EMAIL_PROVIDER_MONTHLY_SEND_LIMIT: undefined,
  EMAIL_PROVIDER_MARKETING_FROM_ADDRESS: undefined,
});
const SWITCH_ON = { switchedOnAt: '2026-11-01T00:00:00.000Z', decisionRecord: 'test only' };

const sign = (id: string, ts: string, body: string, key = KEY) =>
  `v1,${createHmac('sha256', key).update(`${id}.${ts}.${body}`).digest('base64')}`;
const event = (type: string, emailId: string) =>
  JSON.stringify({
    type,
    created_at: '2026-11-28T11:59:59.000Z',
    data: { email_id: emailId, to: ['NEEDLE-person@example.test'], subject: 'NEEDLE' },
  });

describe('FIX-ENG-006: the email delivery webhook over the real pipeline', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  let server: ApiServer | undefined;
  let base = '';
  const db = (): Database => {
    if (database === undefined) throw new Error('no database');
    return database;
  };
  const scalar = async (sql: string, params: unknown[] = []) =>
    Number(
      (await db().transaction((tx) => tx.query<{ n: string }>(sql, params as never[]))).rows[0]?.n,
    );
  const receipts = () =>
    scalar(
      `SELECT count(*) AS n FROM platform.idempotency_records WHERE operation = 'webhook:messaging.resend'`,
    );
  const engagementRows = () =>
    scalar(
      `SELECT (SELECT count(*) FROM platform.outbox_events WHERE event_type LIKE 'fixora.engagement.%')
            + (SELECT count(*) FROM platform.audit_events WHERE action LIKE 'engagement.%')
            + (SELECT count(*) FROM engagement.suppressions) AS n`,
    );

  /** A SENT email notice whose one open attempt holds `emailId` (seeded, see above). */
  async function seed(emailId: string): Promise<{ notificationId: string; userId: string }> {
    const userId = randomUUID();
    const notificationId = randomUUID();
    await db().transaction(async (tx) => {
      const template = randomUUID();
      const version = randomUUID();
      await tx.query(
        `INSERT INTO engagement.message_templates (id, template_key, channel) VALUES ($1, $2, 'EMAIL')`,
        [template, `T_${randomUUID().replaceAll('-', '').toUpperCase()}`],
      );
      await tx.query(
        `INSERT INTO engagement.template_versions (id, message_template_id, channel, version_number, subject_text, body_text)
         VALUES ($1, $2, 'EMAIL', 1, 'You have an update in Fixora', 'You have an update in Fixora.')`,
        [version, template],
      );
      await tx.query(
        `INSERT INTO engagement.notifications (id, recipient_user_id, notification_type, channel, template_version_id)
         VALUES ($1, $2, 'DIAGNOSTIC_RESULT_READY', 'EMAIL', $3)`,
        [notificationId, userId, version],
      );
      await tx.query(`UPDATE engagement.notifications SET state = 'SENT' WHERE id = $1`, [
        notificationId,
      ]);
      await tx.query(
        `INSERT INTO engagement.delivery_attempts (notification_id, attempt_number, attempted_at, provider_reference)
         VALUES ($1, 1, now(), $2)`,
        [notificationId, emailId],
      );
    });
    return { notificationId, userId };
  }

  const post = (body: string, headers: Record<string, string>) =>
    fetch(`${base}/webhooks/messaging/resend`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body,
    });
  const signed = (svixId: string, body: string, ts = NOW_S, key = KEY) =>
    post(body, {
      'svix-id': svixId,
      'svix-timestamp': ts,
      'svix-signature': sign(svixId, ts, body, key),
    });
  const stateOf = async (id: string) =>
    (
      await db().transaction((tx) =>
        tx.query<{ state: string; outcome_code: string | null }>(
          `SELECT n.state, a.outcome_code FROM engagement.notifications n
           JOIN engagement.delivery_attempts a ON a.notification_id = n.id WHERE n.id = $1`,
          [id],
        ),
      )
    ).rows[0];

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
    const engagement = composeEngagementApplication({
      database,
      logger,
      outbox: createOutbox({ contracts: loadEventContracts({ repositoryRoot: root }) }),
    });
    const composition = composeEmailWebhook(config('resend'), engagement, {
      switchOn: SWITCH_ON,
      clock: () => NOW,
    });
    server = createApiServer({
      router: createRouter(emailWebhookRoutes(composition)),
      logger,
      database,
      provider: UNSELECTED_PROVIDER,
      authorizer: DENY_ALL_AUTHORIZER,
      settings: { bodyLimitBytes: 8192, requestTimeoutMs: 10_000 },
    });
    base = `http://127.0.0.1:${String((await server.listen(0, '127.0.0.1')).port)}`;
  }, 120_000);

  afterAll(async () => {
    try {
      await server?.close(1000);
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('a delivered event is applied once: the same svix-id again, and a different svix-id for the same message and type', async () => {
    const seeded = await seed('em_delivered_1');
    const body = event('email.delivered', 'em_delivered_1');
    const first = await signed('msg_a1', body);
    expect(first.status).toBe(202);
    expect(await first.json()).toMatchObject({ data: { event_id: 'msg_a1', duplicate: false } });
    expect(await stateOf(seeded.notificationId)).toEqual({
      state: 'DELIVERED',
      outcome_code: 'DELIVERED',
    });
    const rows = await engagementRows();
    const same = await signed('msg_a1', body);
    expect(same.status).toBe(202);
    expect(await same.json()).toMatchObject({ data: { duplicate: true } });
    const other = await signed('msg_a2', body);
    expect(other.status).toBe(202);
    expect(await engagementRows()).toBe(rows);
    expect(await stateOf(seeded.notificationId)).toEqual({
      state: 'DELIVERED',
      outcome_code: 'DELIVERED',
    });
  });

  test('unsigned, wrongly signed and expired deliveries are refused 401 and write nothing', async () => {
    await seed('em_refused_1');
    const body = event('email.delivered', 'em_refused_1');
    const before = [await receipts(), await engagementRows()];
    const answers = [
      await post(body, {}),
      await signed('msg_r1', body, NOW_S, Buffer.from('not-the-secret')),
      await signed('msg_r2', body, String(Number(NOW_S) - 301)),
      await post(body, {
        'svix-id': 'msg_r3',
        'svix-timestamp': NOW_S,
        'svix-signature': sign('msg_r3', NOW_S, `${body} `),
      }),
    ];
    for (const answer of answers) {
      expect(answer.status).toBe(401);
      expect(((await answer.json()) as { error: { code: string } }).error.code).toBe(
        'WEBHOOK_SIGNATURE_INVALID',
      );
    }
    expect([await receipts(), await engagementRows()]).toEqual(before);
  });

  test('a bounce fails the attempt and suppresses the person on EMAIL once', async () => {
    const seeded = await seed('em_bounced_1');
    const body = event('email.bounced', 'em_bounced_1');
    expect((await signed('msg_b1', body)).status).toBe(202);
    expect((await signed('msg_b2', body)).status).toBe(202);
    expect(await stateOf(seeded.notificationId)).toMatchObject({
      outcome_code: 'FAILED_PERMANENT',
    });
    expect(
      await scalar(
        `SELECT count(*) AS n FROM engagement.suppressions WHERE user_id = $1 AND channel = 'EMAIL'`,
        [seeded.userId],
      ),
    ).toBe(1);
  });

  test('an event whose attempt is held for longer than the limit is applied once; a second delivery is a duplicate', async () => {
    const seeded = await seed('em_held_1');
    const text = event('email.delivered', 'em_held_1');
    const over = await holdLockFor(
      db(),
      1_600,
      'LOCK TABLE engagement.delivery_attempts IN SHARE MODE',
    );
    const started = Date.now();
    const first = await signed('msg_h1', text);
    await over();
    expect(first.status).toBe(202);
    expect(Date.now() - started).toBeGreaterThan(1_200);
    expect(await stateOf(seeded.notificationId)).toMatchObject({ state: 'DELIVERED' });
    const again = await signed('msg_h1', text);
    expect(await again.json()).toMatchObject({ data: { duplicate: true } });
  });

  test('an unknown message is refused retryable and no receipt is kept, so the redelivery is applied', async () => {
    const body = event('email.delivered', 'em_late_1');
    const before = await receipts();
    const early = await post(body, {
      'svix-id': 'msg_l1',
      'svix-timestamp': NOW_S,
      'svix-signature': sign('msg_l1', NOW_S, body),
    });
    expect(early.status).toBe(409);
    expect(((await early.json()) as { error: { code: string } }).error.code).toBe(
      'ENGAGEMENT_DELIVERY_FACT_UNMATCHED',
    );
    expect(await receipts()).toBe(before);
    const seeded = await seed('em_late_1');
    expect((await signed('msg_l1', body)).status).toBe(202);
    expect(await stateOf(seeded.notificationId)).toMatchObject({ state: 'DELIVERED' });
  });

  test('as merged: EMAIL_PROVIDER none, or resend without the switch-on record, composes no route', () => {
    const engagement = { processEmailDeliveryWebhook: () => Promise.reject(new Error('never')) };
    expect(
      composeEmailWebhook(config('none'), engagement, { switchOn: SWITCH_ON }),
    ).toBeUndefined();
    expect(composeEmailWebhook(config('none'), engagement)).toBeUndefined();
    expect(() => composeEmailWebhook(config('resend'), engagement)).toThrow();
    expect(emailWebhookRoutes(undefined)).toEqual([]);
  });
});
