import { NOTICE_CONSUMERS } from '@fixora/domain-engagement/application';
import { createDeclaredPolicies } from '@fixora/domain-trust-risk';
import { SecretValue } from '@fixora/platform-config';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { createScriptedPaymentProvider, succeed } from '@fixora/platform-payments/testing';
import { createQueueConnection } from '@fixora/platform-queues';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { COMMERCE_POLICY_DEFINITIONS } from './composition/commerce.js';
import {
  type CallResult,
  type IdentityApi,
  sessionAs,
  startIdentityApi,
  testDatabaseUrl,
} from './test-support/identity-api.js';
import { type Company, type Person, SupplyWorld } from './test-support/supply-world.js';
import { type WorkerProcess, createWorkerProcess } from './test-support/worker-process.js';

/**
 * FIX-CON-013 Part 3, server side: whoever administers a company is told in the app that somebody
 * asked for its payment setup. The real routes, `Authorizer`, Commerce and Customer & Identity over
 * a real PostgreSQL, a scripted payment provider, and a real `fixora-worker` process (its built entry
 * point) that takes the event, writes the notices and sends them. Two companies: A with two
 * administrators, one who was removed and one who cannot open notices, and B with its own.
 *
 * No app of the company shows these notices yet: each is read here through the notice routes, which
 * answer a person their own notices only.
 */
const ADDRESS = 'https://provider.example/setup/SECRET-ADDRESS';
const NEXT_ADDRESS = 'https://provider.example/setup/SECRET-ADDRESS-NEXT';
const signedIn = new Date(Date.now() - 16 * 60_000).toISOString();
/** The same people, signed in 16 minutes ago. */
const SESSIONS = {
  'not-recent': {
    authenticatedAt: signedIn,
    factors: ['email_code', 'totp'],
    emailVerified: false,
    sessionStartedAt: signedIn,
  },
} as const;
const WORDING = 'Somebody asked for the payment setup of your company.';
const TYPE = 'PAYEE_SETUP_REQUESTED';
const CONSUMER = NOTICE_CONSUMERS[TYPE];
const EVENT = 'fixora.commerce.payee_setup_requested';
const SEND_JOB = 'engagement-send-notification';

interface Listed {
  readonly id: string;
  readonly body: string;
  readonly read_at: string | null;
  readonly version: number;
  readonly related_record: { readonly type: string; readonly id: string } | null;
}

function redisUrl(): string {
  const raw = process.env.REDIS_URL;
  if (raw === undefined || raw === '')
    throw new Error('REDIS_URL must be set; this suite fails closed without it');
  return raw;
}

describe('FIX-CON-013 Part 3: a company is told that its payment setup was asked for', () => {
  let api: IdentityApi | undefined;
  let worker: WorkerProcess | undefined;
  const w = (): WorkerProcess => {
    if (worker === undefined) throw new Error('worker not created');
    return worker;
  };
  const fake = createScriptedPaymentProvider();
  let world: SupplyWorld;
  let a: Company;
  let b: Company;
  let second: Person;
  let removed: Person;
  let cannotRead: Person;

  const ok = (r: CallResult, status = 200): CallResult => {
    expect(r.status, JSON.stringify(r.body)).toBe(status);
    return r;
  };
  const inbox = async (who: Person): Promise<readonly Listed[]> =>
    ok(await world.get(who, 'listNotifications', '/notifications')).data
      .notifications as readonly Listed[];
  const unread = async (who: Person): Promise<unknown> =>
    ok(await world.get(who, 'getUnreadNotificationCount', '/notifications/unread-count')).data
      .unread_count;
  const markRead = (who: Person, notice: Listed) =>
    world.post(who, 'markNotificationRead', `/notifications/${notice.id}/read`, {
      expected_version: notice.version,
    });
  const preference = async (who: Person, enabled: boolean): Promise<void> => {
    if (api === undefined) throw new Error('api not started');
    ok(
      await api.call({
        operationId: 'updateCommunicationPreference',
        method: 'PUT',
        path: '/api/v1/me/communication-preferences/in_app/account_notices',
        principal: who.principal,
        body: { enabled },
      }),
    );
  };
  const account = (reference: string) =>
    succeed({
      payeeReference: reference,
      onboarding: { url: ADDRESS, expiresAt: new Date(Date.now() + 600_000) },
      occurredAt: new Date(),
    });
  /** The setup events of a company, oldest first. */
  const eventsOf = (company: Company) =>
    world.sql<{ id: string; actor_id: string; payload_json: Record<string, unknown> }>(
      `SELECT id, actor_id::text, payload_json FROM platform.outbox_events
        WHERE event_type = $1 AND aggregate_id = $2 ORDER BY recorded_at, id`,
      [EVENT, company.id],
    );
  /** The worker's own answer about one event. */
  const handled = (eventId: string, from = 0) =>
    w().waitFor(
      (line) =>
        w().lines.indexOf(line) >= from &&
        line.message === 'event consumer' &&
        line.consumer === CONSUMER &&
        line.event_id === eventId,
      `${CONSUMER} to handle the event`,
      30_000,
    );
  /** Every scheduled job runs once at the start of the worker, so a restart is a send run now. */
  const sendNow = async (): Promise<void> => {
    if (w().running) await w().stop();
    const from = w().lines.length;
    await w().start();
    await w().waitFor(
      (line) =>
        w().lines.indexOf(line) >= from &&
        line.message === 'scheduled job finished' &&
        line.job === SEND_JOB,
      'a send run',
      30_000,
    );
  };
  const forgetQueue = async (): Promise<void> => {
    const connection = createQueueConnection({
      config: { REDIS_URL: new SecretValue(redisUrl()) },
      logger: createLogger({
        identity: { service_name: 'fixora-api', service_version: 't', environment: 'development' },
        sink: createMemorySink(),
      }),
    });
    try {
      const keys = await connection.client.keys('fixora:development:queue:*');
      if (keys.length > 0) await connection.client.del(...keys);
    } finally {
      await connection.close();
    }
  };

  beforeAll(async () => {
    await forgetQueue();
    api = await startIdentityApi({
      declared: createDeclaredPolicies(COMMERCE_POLICY_DEFINITIONS),
      commerce: { providers: fake.providers },
      sessions: SESSIONS,
    });
    world = new SupplyWorld(api);
    await world.start();
    a = await world.company();
    b = await world.company();
    second = await world.member(a.id, 'contractor_admin');
    removed = await world.member(a.id, 'contractor_admin');
    cannotRead = await world.member(a.id, 'contractor_admin');
    // removed by the company itself, on the real route
    const [membership] = await world.sql<{ id: string }>(
      'SELECT id FROM identity.organization_memberships WHERE organization_id = $1 AND user_id = $2',
      [a.id, removed.userId],
    );
    ok(
      await world.post(
        a.admin,
        'removeOrganizationMember',
        `/organizations/${a.id}/members/${membership?.id ?? ''}/remove`,
        {},
      ),
    );
    // the right to open notices comes with the homeowner role that every account gets
    expect(
      await world.sql(
        "UPDATE identity.role_assignments SET revoked_at = now() WHERE user_id = $1 AND scope_type = 'platform' AND revoked_at IS NULL RETURNING 1",
        [cannotRead.userId],
      ),
    ).toHaveLength(1);
    // the first administrator never chose, the second switched these notices off
    await preference(second, false);
    ok(
      await world.post(
        world.reviewer,
        'createMessageTemplateVersion',
        '/manage/message-template-versions',
        { template_key: TYPE, channel: 'IN_APP', subject: 'Payment setup', body: WORDING },
      ),
      201,
    );
    worker = createWorkerProcess({ databaseUrl: testDatabaseUrl(), redisUrl: redisUrl() });
  }, 120_000);

  afterAll(async () => {
    try {
      await worker?.stop();
    } finally {
      await api?.close();
      await forgetQueue();
    }
  });

  test('one administrator starts it: both current administrators get one notice each, whatever they chose; nobody else gets any', async () => {
    fake.scripts.onboardPayee.script(account('acct_notice_a'));
    const started = ok(
      await world.post(a.admin, 'startOwnPayeeSetup', `/contractors/${a.id}/payment-setup`, {}),
      201,
    );
    expect(JSON.stringify(started.data)).toContain(ADDRESS);
    const [event, ...more] = await eventsOf(a);
    expect(more).toEqual([]);
    expect(event?.actor_id).toBe(a.admin.userId);
    expect(event?.payload_json).toEqual({
      payee_organization_id: a.id,
      requested_at: expect.any(String) as string,
    });
    await w().start();
    expect((await handled(event?.id ?? '')).outcome).toBe('applied');
    await sendNow();

    for (const who of [a.admin, second]) {
      expect(await inbox(who)).toMatchObject([
        {
          body: WORDING,
          read_at: null,
          related_record: { type: 'ORGANIZATION', id: a.id },
        },
      ]);
      expect(await unread(who)).toBe(1);
    }
    for (const who of [a.tech, b.admin, b.tech, removed, world.reviewer]) {
      expect(await inbox(who)).toEqual([]);
      expect(await unread(who)).toBe(0);
    }
  }, 120_000);

  test('each administrator reads and marks only their own notice', async () => {
    const [[mine], [theirs]] = [await inbox(a.admin), await inbox(second)];
    if (mine === undefined || theirs === undefined) throw new Error('no notice');
    expect(mine.id).not.toBe(theirs.id);
    for (const who of [a.admin, b.admin, removed]) {
      const refused = await markRead(who, theirs);
      expect([refused.status, refused.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    }
    ok(await markRead(a.admin, mine));
    expect(await unread(a.admin)).toBe(0);
    expect(await unread(second)).toBe(1);
    expect((await inbox(second))[0]?.read_at).toBeNull();
  });

  test('an administrator who cannot open notices is counted for a person and not named', async () => {
    const [event] = await eventsOf(a);
    const rows = await world.sql<{ reason: string; after_summary: unknown }>(
      `SELECT reason, after_summary FROM platform.audit_events
        WHERE action = 'engagement.consumer.needs-person' AND resource_id = $1`,
      [event?.id ?? ''],
    );
    expect(rows).toEqual([
      {
        reason: 'RECIPIENT_CANNOT_READ',
        after_summary: { consumer: CONSUMER, event_type: EVENT, people: 1 },
      },
    ]);
    expect(
      await world.sql('SELECT 1 FROM engagement.notifications WHERE recipient_user_id = $1', [
        cannotRead.userId,
      ]),
    ).toEqual([]);
  });

  test('staff start it for the other company: its administrator is told, and no administrator of the first', async () => {
    fake.scripts.onboardPayee.script(account('acct_notice_b'));
    ok(
      await world.post(
        world.reviewer,
        'startPayeeOnboarding',
        `/manage/payees/${b.id}/onboarding`,
        { reason: 'the company asked for help' },
      ),
      201,
    );
    const [event] = await eventsOf(b);
    expect((await handled(event?.id ?? '')).outcome).toBe('applied');
    await sendNow();
    expect(await inbox(b.admin)).toMatchObject([
      { body: WORDING, related_record: { type: 'ORGANIZATION', id: b.id } },
    ]);
    expect(await inbox(a.admin)).toHaveLength(1);
    expect(await inbox(second)).toHaveLength(1);
  }, 120_000);

  test('the event arrives again with its marker lost: nobody gets a second notice', async () => {
    const [event] = await eventsOf(a);
    const eventId = event?.id ?? '';
    await w().stop();
    await forgetQueue();
    expect(
      await world.sql(
        'DELETE FROM platform.idempotency_records WHERE operation = $1 AND idempotency_key = $2 RETURNING 1',
        [`event-consumer:${CONSUMER}`, eventId],
      ),
    ).toHaveLength(1);
    await world.sql(
      'UPDATE platform.outbox_events SET published_at = NULL, next_attempt_at = NULL WHERE id = $1',
      [eventId],
    );
    const from = w().lines.length;
    await w().start();
    expect((await handled(eventId, from)).outcome).toBe('skipped');
    await sendNow();
    expect(await inbox(a.admin)).toHaveLength(1);
    expect(await inbox(second)).toHaveLength(1);
  }, 120_000);

  test('a new address needs a sign-in of the last 15 minutes, as the start does; it is answered once', async () => {
    const stale = { ...b.admin, principal: sessionAs(b.admin.principal, 'not-recent') };
    const path = `/contractors/${b.id}/payment-setup`;
    for (const [operationId, at] of [
      ['startOwnPayeeSetup', path],
      ['renewOwnPayeeSetupAddress', `${path}/address`],
    ] as const) {
      const refused = await world.post(stale, operationId, at, {});
      expect([refused.status, refused.code]).toEqual([401, 'AUTH_RECENT_SIGN_IN_REQUIRED']);
    }
    expect(fake.scripts.createOnboardingAddress.callCount).toBe(0);
    fake.scripts.getPayeeStatus.script(succeed({ status: 'PENDING', occurredAt: new Date() }));
    fake.scripts.createOnboardingAddress.script(
      succeed({ url: NEXT_ADDRESS, expiresAt: new Date(Date.now() + 600_000) }),
    );
    const renewed = ok(
      await world.post(b.admin, 'renewOwnPayeeSetupAddress', `${path}/address`, {}),
      201,
    );
    expect(JSON.stringify(renewed.data)).toContain(NEXT_ADDRESS);
  });

  test('no address, account reference or wording in an event, an audit record, a notice or a log of the API or the worker', async () => {
    const kept = JSON.stringify([
      await world.sql('SELECT payload_json FROM platform.outbox_events'),
      await world.sql('SELECT * FROM engagement.notifications'),
      await world.sql('SELECT after_summary FROM platform.audit_events'),
    ]);
    const apiLog = JSON.stringify(api?.sink.records);
    // the requests themselves are in that log, so an empty one cannot pass
    expect(apiLog).toContain('startOwnPayeeSetup');
    expect(apiLog).toContain('renewOwnPayeeSetupAddress');
    for (const text of [kept, apiLog, w().text()]) {
      expect(text).not.toContain('SECRET-ADDRESS');
      expect(text).not.toContain('acct_notice');
      expect(text).not.toContain(WORDING);
    }
  });
});
