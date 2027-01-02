import { createHash, randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  type EngagementApplication,
  composeEngagementApplication,
  issueUnsubscribeToken,
  readUnsubscribeKeyring,
} from '@fixora/domain-engagement/application';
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
import { type MemorySink, createLogger, createMemorySink } from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { composeUnsubscribeLinks } from './composition/engagement-unsubscribe.js';
import { UNSELECTED_PROVIDER } from './http/authentication.js';
import { createRouter } from './http/router.js';
import { type ApiServer, createApiServer } from './http/server.js';
import { engagementRoutes } from './routes/engagement.js';

/**
 * FIX-ENG-007 Part B (plan D-10, section 9; break-by-hand B14, B15, B18) over the real pipeline, the
 * real Engagement application and PostgreSQL: the two anonymous unsubscribe routes. A valid link
 * answers one fixed body, first use or repeat; every refused token (malformed, forged, expired,
 * unknown, of a service notice) and every body that is not `{ token }` answers the same bytes and
 * writes nothing; a `GET` is not routed; the token never enters the log. The promotional notice is
 * seeded by SQL (the consumer that creates one is the domain suite's subject), and the keyring is
 * read through this deployable's own composition from a test-only key.
 */
function testDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL;
  if (raw === undefined || raw === '') throw new Error('DATABASE_URL must be set');
  const outcome = databaseSection.fields.DATABASE_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`DATABASE_URL ${outcome.reason}`);
  return outcome.value;
}

// test-only signing keys, generated for this file; never a deployment's
const testKey = (label: string) =>
  createHash('sha256').update(`api unsubscribe suite ${label}`).digest('base64');
const KEYS = `k2:${testKey('k2')},k1:${testKey('k1')}`;
const keyring = readUnsubscribeKeyring(KEYS);
const OTHER = readUnsubscribeKeyring(`k2:${testKey('other')}`);
const identity = {
  service_name: 'fixora-api',
  service_version: 'test',
  environment: 'development',
} as const;
const root = findRepositoryRoot(dirname(fileURLToPath(import.meta.url)));
if (root === undefined) throw new Error('no repository root');

const PATH = '/api/v1/engagement/unsubscribe';
const ONE_CLICK = `${PATH}/one-click`;

describe('FIX-ENG-007 Part B: the unsubscribe routes over the real pipeline', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  let server: ApiServer | undefined;
  let bare: ApiServer | undefined;
  let sink: MemorySink | undefined;
  let base = '';
  let bareBase = '';
  const db = (): Database => {
    if (database === undefined) throw new Error('no database');
    return database;
  };
  const scalar = async (sql: string, params: unknown[] = []) =>
    Number(
      (await db().transaction((tx) => tx.query<{ n: string }>(sql, params as never[]))).rows[0]?.n,
    );
  /** Everything an unsubscribe can write. */
  const written = () =>
    scalar(
      `SELECT (SELECT count(*) FROM engagement.suppressions)
            + (SELECT count(*) FROM engagement.marketing_opt_out_requests)
            + (SELECT count(*) FROM platform.audit_events WHERE action LIKE 'engagement.%')
            + (SELECT count(*) FROM platform.outbox_events WHERE event_type LIKE 'fixora.engagement.%') AS n`,
    );
  const suppressionsOf = async (userId: string) =>
    (
      await db().transaction((tx) =>
        tx.query<{ channel: string; scope: string }>(
          `SELECT channel, scope FROM engagement.suppressions WHERE user_id = $1 ORDER BY channel`,
          [userId],
        ),
      )
    ).rows;

  /** One delivered in-app notice of the class, to a new person (seeded, see above). */
  async function seed(
    messageClass: 'PROMOTIONAL' | 'TRANSACTIONAL',
  ): Promise<{ notificationId: string; userId: string }> {
    const userId = randomUUID();
    const notificationId = randomUUID();
    const promotional = messageClass === 'PROMOTIONAL';
    await db().transaction(async (tx) => {
      const template = randomUUID();
      const version = randomUUID();
      await tx.query(
        `INSERT INTO engagement.message_templates (id, template_key, channel, message_class) VALUES ($1, $2, 'IN_APP', $3)`,
        [template, `T_${randomUUID().replaceAll('-', '').toUpperCase()}`, messageClass],
      );
      await tx.query(
        `INSERT INTO engagement.template_versions (id, message_template_id, channel, version_number, subject_text, body_text)
         VALUES ($1, $2, 'IN_APP', 1, 'A reminder', 'A reminder from Fixora.')`,
        [version, template],
      );
      await tx.query(
        `INSERT INTO engagement.notifications
           (id, recipient_user_id, notification_type, channel, template_version_id, message_class, related_record_type, related_record_id)
         VALUES ($1, $2, $3, 'IN_APP', $4, $5, $6, $7)`,
        [
          notificationId,
          userId,
          promotional ? 'PROMOTIONAL_SEASONAL_MAINTENANCE_REMINDER' : 'DIAGNOSTIC_RESULT_READY',
          version,
          messageClass,
          promotional ? 'CAMPAIGN_RECIPIENT' : null,
          promotional ? randomUUID() : null,
        ],
      );
    });
    return { notificationId, userId };
  }
  const token = (notificationId: string, over: { at?: Date; ring?: typeof keyring } = {}) =>
    issueUnsubscribeToken(over.ring ?? keyring, {
      notificationId,
      issuedAt: over.at ?? new Date(),
      lifetimeSeconds: 3600,
    });

  const post = (body: unknown, at = base) =>
    fetch(`${at}${PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
  /** As a mail provider posts it (RFC 8058): the token in the query, a form body. */
  const oneClick = (query: string, at = base) =>
    fetch(`${at}${ONE_CLICK}${query}`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'List-Unsubscribe=One-Click',
    });
  /** The answer without what differs per request by design (the correlation id). */
  const shape = async (response: Response) => {
    const body = (await response.json()) as {
      error?: Record<string, unknown>;
      meta?: Record<string, unknown>;
    };
    return {
      status: response.status,
      error: body.error,
      metaKeys: Object.keys(body.meta ?? {}).sort(),
    };
  };

  beforeAll(async () => {
    sink = createMemorySink();
    const logger = createLogger({ identity, sink });
    database = createDatabase({
      lockWaitMs: 'none',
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
    const outbox = createOutbox({ contracts: loadEventContracts({ repositoryRoot: root }) });
    const unsubscribeLinks = composeUnsubscribeLinks({
      ENGAGEMENT_UNSUBSCRIBE_SIGNING_KEYS: new SecretValue(KEYS),
      ENGAGEMENT_UNSUBSCRIBE_LINK_LIFETIME: undefined,
      ENGAGEMENT_UNSUBSCRIBE_BASE_URL: undefined,
      ENGAGEMENT_UNSUBSCRIBE_POST_URL: undefined,
    });
    if (unsubscribeLinks === undefined) throw new Error('no keyring');
    const serve = async (application: EngagementApplication) => {
      const api = createApiServer({
        // the two anonymous routes only: the signed-in routes need an actor resolver, not this suite
        router: createRouter(
          engagementRoutes({ application }).filter((route) => route.auth === 'anonymous'),
        ),
        logger,
        database: db(),
        provider: UNSELECTED_PROVIDER,
        authorizer: DENY_ALL_AUTHORIZER,
        settings: { bodyLimitBytes: 8192, requestTimeoutMs: 10_000 },
      });
      return { api, at: `http://127.0.0.1:${String((await api.listen(0, '127.0.0.1')).port)}` };
    };
    const composed = await serve(
      composeEngagementApplication({ database, logger, outbox, unsubscribeLinks }),
    );
    server = composed.api;
    base = composed.at;
    // a deployment with no sealed key: nothing verifies
    const keyless = await serve(composeEngagementApplication({ database, logger, outbox }));
    bare = keyless.api;
    bareBase = keyless.at;
  }, 120_000);

  afterAll(async () => {
    try {
      await server?.close(1000);
      await bare?.close(1000);
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('B14: a valid link answers one fixed body without a session, suppresses MARKETING on every channel, and a repeat answers the same and writes nothing', async () => {
    const seeded = await seed('PROMOTIONAL');
    const link = token(seeded.notificationId);
    const first = await post({ token: link });
    expect(first.status).toBe(200);
    // plan section 9: never cached
    expect(first.headers.get('cache-control')).toBe('no-store');
    expect(((await first.json()) as { data: unknown }).data).toEqual({ unsubscribed: true });
    expect(await suppressionsOf(seeded.userId)).toEqual([
      { channel: 'EMAIL', scope: 'MARKETING' },
      { channel: 'IN_APP', scope: 'MARKETING' },
    ]);
    expect(
      await scalar(
        `SELECT count(*) AS n FROM engagement.marketing_opt_out_requests WHERE user_id = $1`,
        [seeded.userId],
      ),
    ).toBe(1);
    const rows = await written();
    const again = await post({ token: link });
    expect(again.status).toBe(200);
    expect(((await again.json()) as { data: unknown }).data).toEqual({ unsubscribed: true });
    const viaHeader = await oneClick(`?token=${encodeURIComponent(link)}`);
    expect(viaHeader.status).toBe(200);
    expect(await written()).toBe(rows);
  });

  test('RFC 8058: the one-click endpoint applies the token of the query and does not read the form body', async () => {
    const seeded = await seed('PROMOTIONAL');
    const response = await oneClick(`?token=${encodeURIComponent(token(seeded.notificationId))}`);
    expect(response.status).toBe(200);
    expect(((await response.json()) as { data: unknown }).data).toEqual({ unsubscribed: true });
    expect(await suppressionsOf(seeded.userId)).toHaveLength(2);
  });

  test('B15, B18: every refusal is the same answer and writes nothing: malformed, forged, expired, an unknown notice, a service notice, a wrong body, no key sealed', async () => {
    const promotional = await seed('PROMOTIONAL');
    const service = await seed('TRANSACTIONAL');
    const good = token(promotional.notificationId);
    // About one signature in 1,000 already ends in 'AA': the forged one has to differ from it.
    const forged = `${good.slice(0, -2)}${good.endsWith('AA') ? 'BB' : 'AA'}`;
    const rows = await written();
    const refusals = [
      await post({ token: 'not-a-token' }),
      await post({ token: forged }),
      await post({ token: token(promotional.notificationId, { ring: OTHER }) }),
      await post({
        token: token(promotional.notificationId, { at: new Date(Date.now() - 7_200_000) }),
      }),
      await post({ token: token(randomUUID()) }),
      await post({ token: token(service.notificationId) }),
      await post({ token: 42 }),
      await post({}),
      await post({ token: good, extra: true }),
      await post([good]),
      await oneClick(''),
      await oneClick(`?token=${encodeURIComponent(good)}&token=${encodeURIComponent(good)}`),
      await oneClick(`?token=${'x'.repeat(600)}`),
      // a deployment with no key refuses even a well-signed link
      await post({ token: good }, bareBase),
      await oneClick(`?token=${encodeURIComponent(good)}`, bareBase),
    ];
    const shapes = await Promise.all(refusals.map(shape));
    for (const answer of shapes) expect(answer).toEqual(shapes[0]);
    expect(shapes[0]).toMatchObject({
      status: 400,
      error: {
        code: 'ENGAGEMENT_UNSUBSCRIBE_LINK_INVALID',
        message: 'This unsubscribe link is not valid.',
        retryable: false,
      },
    });
    // no details: nothing says which check refused
    expect(Object.keys(shapes[0]?.error ?? {}).sort()).toEqual(['code', 'message', 'retryable']);
    expect(await written()).toBe(rows);
    expect(await suppressionsOf(promotional.userId)).toEqual([]);
    expect(await suppressionsOf(service.userId)).toEqual([]);
  });

  test('a GET changes nothing and is not routed (a link scanner that prefetches unsubscribes nobody)', async () => {
    const seeded = await seed('PROMOTIONAL');
    const link = encodeURIComponent(token(seeded.notificationId));
    const rows = await written();
    for (const path of [`${PATH}?token=${link}`, `${ONE_CLICK}?token=${link}`]) {
      const response = await fetch(`${base}${path}`);
      expect(response.status).toBe(400);
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
        'API_METHOD_NOT_ALLOWED',
      );
    }
    expect(await written()).toBe(rows);
    expect(await suppressionsOf(seeded.userId)).toEqual([]);
  });

  test('the token never enters the log: not from the body, not from the query, applied or refused', async () => {
    const seeded = await seed('PROMOTIONAL');
    const link = token(seeded.notificationId);
    const forged = token(seeded.notificationId, { ring: OTHER });
    await oneClick(`?token=${encodeURIComponent(forged)}`);
    await post({ token: forged });
    await oneClick(`?token=${encodeURIComponent(link)}`);
    await post({ token: link });
    const log = JSON.stringify(sink?.records ?? []);
    expect(log).toContain('unsubscribeFromMarketingOneClick');
    for (const secret of [link, forged, seeded.notificationId, seeded.userId]) {
      expect(log).not.toContain(secret);
      expect(log).not.toContain(encodeURIComponent(secret));
    }
    // the payload half of a token alone would name the notice
    expect(log).not.toContain(link.split('.')[2]);
  });
});
