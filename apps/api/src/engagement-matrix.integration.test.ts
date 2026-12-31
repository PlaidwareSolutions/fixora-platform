import { randomUUID } from 'node:crypto';

import { ENGINEERING_RETRY_SETTINGS_NAME } from '@fixora/domain-engagement/application';
import { SYSTEM_ACTORS, systemActorId } from '@fixora/platform-events';
import { runWithContext } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { engagementRoutes } from './routes/engagement.js';
import { stubEngagementRoutes } from './test-support/domains.js';
import { homeowner } from './test-support/home-api.js';
import {
  type CallResult,
  type IdentityApi,
  type Principal,
  sessionAs,
  startIdentityApi,
} from './test-support/identity-api.js';
import { type Person, SupplyWorld } from './test-support/supply-world.js';

/**
 * FIX-ENG-005 (plan D-1 to D-7, D-9, D-11; section 3): every Engagement route against every actor
 * kind over the real HTTP pipeline, PostgreSQL, the real Customer & Identity `Authorizer` with the
 * migrated seeds and the real `ContactFacts` adapter on the decision pool. One row per route (12, the
 * two feedback routes of FIX-HO-014 Part 4 and the three referral routes of FIX-ENG-008 included);
 * the inventory holds the rows equal to the route table. Every kind meets every route: the row names
 * who is ALLOWED and what an allowed call shows; every other kind is DENIED (401 anonymous, the
 * staff session codes on the staff routes, otherwise the one non-participant block) and no denial
 * writes anything (every `engagement` table, its audit rows, its outbox rows). Within a row every
 * 403 is one answer, byte for byte with the headers, and an unknown notice answers it too. Beyond
 * the cross product: a suspended recipient, the consent and preference modes over the real read, the
 * HTTP replay, the OD-W7-19 fallback of a forced failure with its business record unchanged, and the
 * log scan.
 */
type Kind =
  | 'anonymous'
  | 'stranger'
  | 'recipient'
  | 'member'
  | 'otherHomeowner'
  | 'technician'
  | 'partnerOnly'
  | 'noRole'
  | 'staff'
  | 'staffOneFactor'
  | 'staffTooOld'
  | 'staffNotRecent';

const KINDS: readonly Kind[] = [
  'anonymous',
  'stranger',
  'recipient',
  'member',
  'otherHomeowner',
  'technician',
  'partnerOnly',
  'noRole',
  'staff',
  'staffOneFactor',
  'staffTooOld',
  'staffNotRecent',
];
/** Every kind holding `notification.read` and `notification.mark-read` (the `homeowner` role). */
const READERS: readonly Kind[] = [
  'stranger',
  'recipient',
  'member',
  'otherHomeowner',
  'technician',
  'staff',
  'staffOneFactor',
  'staffTooOld',
  'staffNotRecent',
];

const minutes = (n: number): string => new Date(Date.now() - n * 60_000).toISOString();
const hours = (n: number): string => new Date(Date.now() - n * 3_600_000).toISOString();
const SESSIONS = {
  'one-factor': {
    authenticatedAt: minutes(1),
    factors: ['email_code'],
    emailVerified: false,
    sessionStartedAt: minutes(1),
  },
  'too-old': {
    authenticatedAt: minutes(1),
    factors: ['email_code', 'totp'],
    emailVerified: false,
    sessionStartedAt: hours(9),
  },
  'not-recent': {
    authenticatedAt: minutes(20),
    factors: ['email_code', 'totp'],
    emailVerified: false,
    sessionStartedAt: minutes(30),
  },
} as const;

const SENDER = Object.freeze({
  type: 'system' as const,
  id: systemActorId('engagement.send-notification', SYSTEM_ACTORS),
});
const RETRIER = Object.freeze({
  type: 'system' as const,
  id: systemActorId('engagement.retry-delivery', SYSTEM_ACTORS),
});
const CONSUMER = Object.freeze({
  type: 'system' as const,
  id: systemActorId('engagement.privacy-export-ready', SYSTEM_ACTORS),
});
/** FIX-HO-014 Part 4: the consumer of `CUSTOMER_SIGNED_OFF`, which runs `RequestReview`. */
const REVIEW_REQUESTER = Object.freeze({
  type: 'system' as const,
  id: systemActorId('engagement.customer-signed-off', SYSTEM_ACTORS),
});
const BODY_NEEDLE = 'You have an update in Fixora. NEEDLE-matrix-wording-4b1f';

interface Fixture {
  readonly notificationId: string;
  readonly version: number;
  /** The recipient's feedback request for a signed-off work order (FIX-HO-014 Part 4). */
  readonly workOrderId: string;
  readonly reviewId: string;
  readonly reviewVersion: number;
  /** The recipient's own referral reference (FIX-ENG-008). */
  readonly reference: string;
}

interface Row {
  readonly operationId: string;
  readonly permission: string;
  readonly staff: boolean;
  readonly method: 'GET' | 'POST';
  readonly path: (f: Fixture) => string;
  readonly body?: (f: Fixture) => Promise<unknown>;
  readonly allow: readonly Kind[];
  /** What an allowed kind's answer must show (D-6); a mismatch is described, `undefined` when right. */
  readonly check: (kind: Kind, got: CallResult, f: Fixture) => Promise<string | undefined>;
}

/** Status, the error block without `meta`'s request ids, and the headers a caller can read (D-5). */
const answer = (r: CallResult) =>
  JSON.stringify([
    r.status,
    (r.body as { error?: unknown }).error,
    r.headers.get('content-type'),
    r.headers.get('cache-control'),
    r.headers.get('idempotency-replayed'),
  ]);

describe('FIX-ENG-005: the Engagement authorization matrix (12 routes x 12 actor kinds)', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let world: SupplyWorld;
  let people: Record<Kind, Person | undefined>;
  const executed = { allow: 0, deny: 0 };
  const run = <T>(fn: () => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: `job-${randomUUID()}` }, fn);
  const app = () => a().engagement.application;
  const sql = <R extends Record<string, unknown>>(
    text: string,
    params: readonly (string | null)[] = [],
  ) => world.sql<R>(text, params);

  const person = (kind: Kind): Person => {
    const found = people[kind];
    if (found === undefined) throw new Error(`no ${kind}`);
    return found;
  };
  const call = (
    operationId: string,
    method: 'GET' | 'POST' | 'PUT',
    path: string,
    principal: Principal | undefined,
    body?: unknown,
    key: string = randomUUID(),
  ) =>
    a().call({
      operationId,
      method,
      path: `/api/v1${path}`,
      ...(principal === undefined ? {} : { principal }),
      ...(method === 'GET' ? {} : { key, body: body ?? {} }),
    });

  /** The person switches the in-app service or account notices on (or off) through Customer & Identity. */
  async function prefer(who: Principal, topic: string, enabled: boolean): Promise<void> {
    const set = await call(
      'updateCommunicationPreference',
      'PUT',
      `/me/communication-preferences/in_app/${topic}`,
      who,
      { enabled },
    );
    expect(set.status, JSON.stringify(set.body)).toBe(200);
  }

  /** A queued notice of `userId`, made by the commands FIX-ENG-004's consumers run. */
  async function queuedFor(
    userId: string,
    type: 'WORK_COMPLETED' | 'PRIVACY_EXPORT_READY' = 'WORK_COMPLETED',
    relatedRecordId: string = randomUUID(),
  ): Promise<string> {
    const created = await run(() =>
      a().faults.transaction((tx) =>
        app().commands.createNotification(tx, {
          actor: CONSUMER,
          recipientUserId: userId,
          notificationType: type,
          channel: 'IN_APP',
          relatedRecordId,
          sourceEventId: randomUUID(),
        }),
      ),
    );
    await run(() =>
      a().faults.transaction((tx) =>
        app().commands.queueNotification(tx, {
          actor: CONSUMER,
          operationId: randomUUID(),
          notificationId: created.aggregateId,
        }),
      ),
    );
    return created.aggregateId;
  }
  const deliver = (notificationId: string) =>
    run(() => app().deliverInApp({ actor: SENDER, operationId: randomUUID(), notificationId }));

  /** Everything any Engagement call could write (plan D-4): equal before and after = nothing written. */
  async function fingerprint(): Promise<string> {
    const tables: string[] = [];
    for (const table of [
      'message_templates',
      'template_versions',
      'notifications',
      'delivery_attempts',
      'preference_projections',
      'suppressions',
      'reviews',
      'aggregate_operations',
      'erasure_intents',
      'referrals',
      'referral_attributions',
    ]) {
      const [row] = await sql<{ h: string }>(
        `SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), '')) AS h FROM engagement.${table} t`,
      );
      tables.push(row?.h ?? '');
    }
    const [audit] = await sql<{ n: string }>(
      "SELECT count(*)::text AS n FROM platform.audit_events WHERE action LIKE 'engagement.%'",
    );
    const [outbox] = await sql<{ n: string }>(
      "SELECT count(*)::text AS n FROM platform.outbox_events WHERE event_type LIKE 'fixora.engagement.%'",
    );
    return JSON.stringify({ tables, audit: audit?.n, outbox: outbox?.n });
  }

  beforeAll(async () => {
    api = await startIdentityApi({ sessions: SESSIONS });
    world = new SupplyWorld(a());
    await world.start();
    const company = await world.company();
    const recipient = await homeowner(a());
    const member = await world.user();
    await sql(
      'INSERT INTO identity.household_members (household_id, user_id, household_role) VALUES ($1, $2, $3)',
      [recipient.householdId, member.userId, 'member'],
    );
    const other = await homeowner(a());
    // a partner role and nothing else: the contractor administrator without the registration role
    await sql(
      "UPDATE identity.role_assignments SET revoked_at = now() WHERE user_id = $1 AND role_id = (SELECT id FROM identity.roles WHERE key = 'homeowner')",
      [company.admin.userId],
    );
    const noRole = await world.user();
    await sql('UPDATE identity.role_assignments SET revoked_at = now() WHERE user_id = $1', [
      noRole.userId,
    ]);
    const staff = world.reviewer;
    people = {
      anonymous: undefined,
      stranger: await world.user(),
      recipient: { principal: recipient.principal, userId: recipient.userId },
      member,
      otherHomeowner: { principal: other.principal, userId: other.userId },
      technician: company.tech,
      partnerOnly: company.admin,
      noRole,
      staff,
      staffOneFactor: { ...staff, principal: sessionAs(staff.principal, 'one-factor') },
      staffTooOld: { ...staff, principal: sessionAs(staff.principal, 'too-old') },
      staffNotRecent: { ...staff, principal: sessionAs(staff.principal, 'not-recent') },
    };
    for (const key of ['WORK_COMPLETED', 'PRIVACY_EXPORT_READY']) {
      const made = await call(
        'createMessageTemplateVersion',
        'POST',
        '/manage/message-template-versions',
        staff.principal,
        { template_key: key, channel: 'IN_APP', subject: 'An update', body: BODY_NEEDLE },
      );
      expect(made.status, JSON.stringify(made.body)).toBe(201);
    }
    await prefer(recipient.principal, 'service_updates', true);
  }, 180_000);
  afterAll(async () => {
    await api?.close();
  });

  /** A notice of the recipient, delivered, so it is in their inbox and can be marked read. */
  async function seed(): Promise<Fixture> {
    const id = await queuedFor(person('recipient').userId);
    const sent = await deliver(id);
    expect(sent.data.notification.state).toBe('DELIVERED');
    const workOrderId = randomUUID();
    const review = await run(() =>
      a().faults.transaction((tx) =>
        app().commands.requestReview(tx, {
          actor: REVIEW_REQUESTER,
          workOrderId,
          requestedOfUserId: person('recipient').userId,
        }),
      ),
    );
    // FIX-ENG-008: the recipient's one referral (idempotent per person)
    const referral = await run(() =>
      a().faults.transaction((tx) =>
        app().commands.createReferral(tx, {
          actor: { type: 'user', userId: person('recipient').userId },
        }),
      ),
    );
    return {
      notificationId: id,
      version: sent.data.notification.version,
      workOrderId,
      reviewId: review.aggregateId,
      reviewVersion: review.data.version,
      reference: referral.data.reference,
    };
  }

  const ownUnread = async (userId: string): Promise<number> => {
    const [row] = await sql<{ n: string }>(
      `SELECT count(*)::text AS n FROM engagement.notifications
        WHERE recipient_user_id = $1 AND channel = 'IN_APP' AND state = 'DELIVERED' AND read_at IS NULL`,
      [userId],
    );
    return Number(row?.n);
  };
  const templateVersion = async (key: string): Promise<number> => {
    const [row] = await sql<{ version: number }>(
      "SELECT version FROM engagement.message_templates WHERE template_key = $1 AND channel = 'IN_APP'",
      [key],
    );
    return row?.version ?? 0;
  };
  /** The reference of a person's own referral, read from the table (FIX-ENG-008). */
  const ownReference = async (userId: string): Promise<string | undefined> =>
    (
      await sql<{ reference: string }>(
        'SELECT reference FROM engagement.referrals WHERE referrer_user_id = $1',
        [userId],
      )
    )[0]?.reference;
  /**
   * FIX-ENG-008 D-5: an allowed caller is answered their own referral in exactly three fields, or
   * the not-found answer when they have none; only the recipient ever sees the fixture's reference.
   */
  const ownReferral = async (
    kind: Kind,
    got: CallResult,
    f: Fixture,
    statuses: readonly number[],
  ): Promise<string | undefined> => {
    const own = await ownReference(person(kind).userId);
    if (own === undefined) {
      return got.status === 404 && got.code === 'ENGAGEMENT_REFERRAL_NOT_FOUND'
        ? undefined
        : `status ${String(got.status)} ${String(got.code)} for a person with no referral`;
    }
    if (!statuses.includes(got.status)) return `status ${String(got.status)}`;
    if (Object.keys(got.data).sort().join() !== 'created_at,reference,state') {
      return `fields ${Object.keys(got.data).sort().join()}`;
    }
    if (got.data.reference !== own) return 'not the caller’s own referral';
    return (own === f.reference) === (person(kind).userId === person('recipient').userId)
      ? undefined
      : 'the recipient’s reference is shown to another person';
  };
  const listed = (got: CallResult): string[] =>
    ((got.data.notifications ?? []) as { id: string }[]).map((n) => n.id);

  const ROWS: readonly Row[] = [
    {
      operationId: 'listNotifications',
      permission: 'notification.read',
      staff: false,
      method: 'GET',
      path: () => '/notifications',
      allow: READERS,
      check: (kind, got, f) =>
        Promise.resolve(
          got.status !== 200
            ? `status ${String(got.status)}`
            : listed(got).includes(f.notificationId) !== (kind === 'recipient')
              ? 'the notice is shown to the wrong person'
              : undefined,
        ),
    },
    {
      operationId: 'getUnreadNotificationCount',
      permission: 'notification.read',
      staff: false,
      method: 'GET',
      path: () => '/notifications/unread-count',
      allow: READERS,
      check: async (kind, got) => {
        if (got.status !== 200) return `status ${String(got.status)}`;
        const own = await ownUnread(person(kind).userId);
        return got.data.unread_count === own
          ? undefined
          : `count ${String(got.data.unread_count)}, own ${String(own)}`;
      },
    },
    {
      operationId: 'markNotificationRead',
      permission: 'notification.mark-read',
      staff: false,
      method: 'POST',
      path: (f) => `/notifications/${f.notificationId}/read`,
      body: (f) => Promise.resolve({ expected_version: f.version }),
      allow: ['recipient'],
      check: (_kind, got) =>
        Promise.resolve(got.status === 200 ? undefined : `status ${String(got.status)}`),
    },
    // FIX-HO-014 Part 4: only the person asked (the request's creator) reads or sends the feedback
    {
      operationId: 'getWorkOrderReview',
      permission: 'review.read',
      staff: false,
      method: 'GET',
      path: (f) => `/work-orders/${f.workOrderId}/review`,
      allow: ['recipient'],
      check: (_kind, got, f) =>
        Promise.resolve(
          got.status === 200 && got.data.id === f.reviewId && got.data.state === 'REQUESTED'
            ? undefined
            : `status ${String(got.status)}`,
        ),
    },
    {
      operationId: 'submitReview',
      permission: 'review.submit',
      staff: false,
      method: 'POST',
      path: (f) => `/reviews/${f.reviewId}/submit`,
      body: (f) =>
        Promise.resolve({
          expected_version: f.reviewVersion,
          answers: { would_book_again: 'YES' },
        }),
      allow: ['recipient'],
      check: (_kind, got) =>
        Promise.resolve(
          got.status === 200 && got.data.state === 'SUBMITTED'
            ? undefined
            : `status ${String(got.status)}`,
        ),
    },
    // FIX-ENG-008 D-5, D-9: the homeowner role's two keys; each route acts on the caller's own
    // referral and takes no id, so there is no other person's referral to ask for
    {
      operationId: 'getReferral',
      permission: 'referral.read',
      staff: false,
      method: 'GET',
      path: () => '/referral',
      allow: READERS,
      check: (kind, got, f) => ownReferral(kind, got, f, [200]),
    },
    {
      operationId: 'createReferral',
      permission: 'referral.create',
      staff: false,
      method: 'POST',
      path: () => '/referral',
      body: () => Promise.resolve({}),
      allow: READERS,
      check: async (kind, got, f) =>
        (await ownReference(person(kind).userId)) === undefined
          ? `status ${String(got.status)}: no referral was made`
          : ownReferral(kind, got, f, [200, 201]),
    },
    {
      operationId: 'markReferralShared',
      permission: 'referral.create',
      staff: false,
      method: 'POST',
      path: () => '/referral/shared',
      body: () => Promise.resolve({}),
      allow: READERS,
      check: (kind, got, f) => ownReferral(kind, got, f, [200]),
    },
    {
      operationId: 'createMessageTemplateVersion',
      permission: 'message-template.version.create',
      staff: true,
      method: 'POST',
      path: () => '/manage/message-template-versions',
      body: async () => ({
        template_key: 'WORK_COMPLETED',
        channel: 'IN_APP',
        subject: 'An update',
        body: BODY_NEEDLE,
        expected_version: await templateVersion('WORK_COMPLETED'),
      }),
      allow: ['staff'],
      check: (_kind, got) =>
        Promise.resolve(got.status === 201 ? undefined : `status ${String(got.status)}`),
    },
    {
      operationId: 'createSuppression',
      permission: 'suppression.create',
      staff: true,
      method: 'POST',
      path: () => '/manage/suppressions',
      body: () =>
        Promise.resolve({ user_id: randomUUID(), channel: 'EMAIL', reason_code: 'COMPLAINT' }),
      allow: ['staff'],
      check: (_kind, got) =>
        Promise.resolve(got.status === 201 ? undefined : `status ${String(got.status)}`),
    },
    {
      // FIX-VS-010 plan section 12: this API names no test customer, as every deployment on main, so
      // the one role that may ask is told it is not available; `delivery-drill.integration.test.ts`
      // has the API that names one
      operationId: 'failNotificationForDrill',
      permission: 'notification.delivery-drill',
      staff: true,
      method: 'POST',
      path: () => '/manage/notifications/delivery-drill',
      body: () =>
        Promise.resolve({
          recipient_user_id: person('recipient').userId,
          notification_type: 'WORK_COMPLETED',
          related_record_id: randomUUID(),
          reason_code: 'MATRIX',
        }),
      allow: ['staff'],
      check: (_kind, got) =>
        Promise.resolve(
          got.status === 404 && got.code === 'ENGAGEMENT_DELIVERY_DRILL_OFF'
            ? undefined
            : `status ${String(got.status)} ${String(got.code)}`,
        ),
    },
    {
      operationId: 'getNotificationDeliveryStatus',
      permission: 'notification.delivery-status.read',
      staff: true,
      method: 'GET',
      path: (f) => `/manage/notifications/${f.notificationId}/delivery-status`,
      allow: ['staff', 'staffNotRecent'],
      check: (_kind, got, f) =>
        Promise.resolve(
          got.status === 200 && got.data.notification_id === f.notificationId
            ? undefined
            : `status ${String(got.status)}`,
        ),
    },
  ];
  const POWER = new Set([
    'createMessageTemplateVersion',
    'createSuppression',
    'failNotificationForDrill',
  ]);

  const callRow = async (row: Row, f: Fixture, kind: Kind) =>
    call(
      row.operationId,
      row.method,
      row.path(f),
      people[kind]?.principal,
      row.method === 'POST' ? await row.body?.(f) : undefined,
    );

  function denial(row: Row, kind: Kind): [number, string] {
    if (kind === 'anonymous') return [401, 'AUTH_REQUIRED'];
    if (row.staff && kind === 'staffOneFactor') return [401, 'AUTH_MULTI_FACTOR_REQUIRED'];
    if (row.staff && kind === 'staffTooOld') return [401, 'AUTH_SESSION_TOO_OLD'];
    if (row.staff && kind === 'staffNotRecent' && POWER.has(row.operationId)) {
      return [401, 'AUTH_RECENT_SIGN_IN_REQUIRED'];
    }
    return [403, 'AUTH_FORBIDDEN'];
  }

  /** The one non-participant answer: a stranger marking a notice that does not exist. */
  let reference: string | undefined;
  const forbiddenAnswer = async (): Promise<string> => {
    reference ??= answer(
      await call(
        'markNotificationRead',
        'POST',
        `/notifications/${randomUUID()}/read`,
        person('stranger').principal,
        { expected_version: 1 },
      ),
    );
    return reference;
  };

  test('the inventory: the matrix covers exactly the 12 Engagement routes, each with the permission it declares; the staff rows are exactly the /manage ones, the power actions exactly the three writes', () => {
    // FIX-ENG-007 D-10: the two anonymous unsubscribe routes declare no permission and take no
    // actor, so no actor kind can be tried on them; `engagement-unsubscribe.integration.test.ts`
    // covers them. Every other Engagement route is a row here.
    const all = engagementRoutes(stubEngagementRoutes());
    const routes = all.filter((r) => r.access !== undefined);
    expect(
      all
        .filter((r) => !routes.includes(r))
        .map((r) => r.operationId)
        .sort(),
    ).toEqual(['unsubscribeFromMarketing', 'unsubscribeFromMarketingOneClick']);
    expect(ROWS).toHaveLength(12);
    expect(new Map(ROWS.map((r) => [r.operationId, r.permission]))).toEqual(
      new Map(
        routes.map((r) => [
          r.operationId,
          (r.access as { permission: { key: string } }).permission.key,
        ]),
      ),
    );
    for (const route of routes) {
      const row = ROWS.find((r) => r.operationId === route.operationId);
      expect(route.path.includes('/manage/'), route.operationId).toBe(row?.staff);
      expect(route.method, route.operationId).toBe(row?.method);
      expect(
        (route.access as { recentAuthentication?: boolean }).recentAuthentication === true,
        route.operationId,
      ).toBe(POWER.has(route.operationId));
    }
  });

  for (const row of ROWS) {
    test(`${row.operationId} (${row.permission}): ${String(KINDS.length)} actor kinds, allow ${row.allow.join('+')}`, async () => {
      const mismatches: string[] = [];
      const f = await seed();
      const before = await fingerprint();
      const forbidden = new Set<string>();
      for (const kind of KINDS) {
        if (row.allow.includes(kind)) continue;
        const [status, code] = denial(row, kind);
        const got = await callRow(row, f, kind);
        if (got.status !== status || got.code !== code) {
          mismatches.push(
            `${kind}: ${String(got.status)} ${String(got.code)} (wanted ${String(status)} ${code})`,
          );
        }
        if (got.status === 403) forbidden.add(answer(got));
        executed.deny += 1;
      }
      expect(await fingerprint()).toBe(before);
      // D-5: an unknown notice answers the same block to the person it would belong to
      if (row.operationId === 'markNotificationRead') {
        forbidden.add(
          answer(await callRow(row, { ...f, notificationId: randomUUID() }, 'recipient')),
        );
      }
      // P4-5: a work order with no request, and an unknown review, answer the same block
      if (row.operationId === 'getWorkOrderReview' || row.operationId === 'submitReview') {
        forbidden.add(
          answer(
            await callRow(
              row,
              { ...f, workOrderId: randomUUID(), reviewId: randomUUID() },
              'recipient',
            ),
          ),
        );
      }
      if (forbidden.size > 0) {
        expect([...forbidden]).toEqual([await forbiddenAnswer()]);
        expect(JSON.parse([...forbidden][0] ?? '[]')).toEqual([
          403,
          expect.objectContaining({ code: 'AUTH_FORBIDDEN' }),
          'application/json; charset=utf-8',
          'no-store',
          null,
        ]);
      }
      for (const kind of row.allow) {
        const got = await callRow(row, f, kind);
        const wrong = await row.check(kind, got, f);
        if (wrong !== undefined) mismatches.push(`ALLOW ${kind}: ${wrong}`);
        executed.allow += 1;
      }
      expect(mismatches).toEqual([]);
    });
  }

  test('the matrix ran every cell: the allow and deny counts cannot shrink without this file changing', () => {
    const allowed = ROWS.reduce((n, r) => n + r.allow.length, 0);
    expect(executed.allow).toBe(allowed);
    expect(executed.deny).toBe(ROWS.length * KINDS.length - allowed);
  });

  test('a suspended recipient meets the one refusal on all eight of their routes, and nothing is written', async () => {
    const f = await seed();
    const before = await fingerprint();
    const who = person('recipient');
    await sql("UPDATE identity.users SET status = 'SUSPENDED' WHERE id = $1", [who.userId]);
    const got: string[] = [];
    try {
      for (const row of ROWS.filter((r) => !r.staff))
        got.push(answer(await callRow(row, f, 'recipient')));
    } finally {
      await sql("UPDATE identity.users SET status = 'ACTIVE' WHERE id = $1", [who.userId]);
    }
    const one = await forbiddenAnswer();
    expect(got).toEqual(Array.from({ length: 8 }, () => one));
    expect(await fingerprint()).toBe(before);
  });

  test('D-7 over the real Customer & Identity read: never set, switched off, a suspended account, a revoked reader role and a failing port each send nothing', async () => {
    const outcomes: Record<string, unknown> = {};
    const cases: [string, (who: Person) => Promise<void>, () => void][] = [
      ['never set', () => Promise.resolve(), () => undefined],
      [
        'switched on, then off',
        async (who) => {
          await prefer(who.principal, 'service_updates', true);
          await prefer(who.principal, 'service_updates', false);
        },
        () => undefined,
      ],
      [
        'a suspended account',
        async (who) => {
          await prefer(who.principal, 'service_updates', true);
          await sql("UPDATE identity.users SET status = 'SUSPENDED' WHERE id = $1", [who.userId]);
        },
        () => undefined,
      ],
      [
        'the reader role revoked',
        async (who) => {
          await prefer(who.principal, 'service_updates', true);
          await sql(
            "UPDATE identity.role_assignments SET revoked_at = now() WHERE user_id = $1 AND role_id = (SELECT id FROM identity.roles WHERE key = 'homeowner')",
            [who.userId],
          );
        },
        () => undefined,
      ],
      [
        'the port failing',
        async (who) => {
          await prefer(who.principal, 'service_updates', true);
          a().engagement.contactFacts.fail(new Error('timeout exceeded when trying to connect'));
        },
        () => {
          a().engagement.contactFacts.fail(undefined);
        },
      ],
    ];
    for (const [name, arrange, restore] of cases) {
      const who = await world.user();
      const id = await queuedFor(who.userId);
      await arrange(who);
      try {
        const sent = await deliver(id).catch((error: unknown) => error);
        outcomes[name] =
          typeof sent === 'object' && sent !== null && 'code' in sent
            ? sent.code
            : (sent as { data: { withheld_reason?: string } }).data.withheld_reason;
      } finally {
        restore();
      }
      const [attempts] = await sql<{ n: string }>(
        'SELECT count(*)::text AS n FROM engagement.delivery_attempts WHERE notification_id = $1',
        [id],
      );
      expect(attempts?.n, name).toBe('0');
      const status = await call(
        'getNotificationDeliveryStatus',
        'GET',
        `/manage/notifications/${id}/delivery-status`,
        person('staff').principal,
      );
      expect(status.data, name).toMatchObject({ state: 'QUEUED', attempts: [] });
    }
    expect(outcomes).toEqual({
      'never set': 'PREFERENCE_NOT_ENABLED',
      'switched on, then off': 'PREFERENCE_NOT_ENABLED',
      'a suspended account': 'CONSENT_NOT_GRANTED',
      'the reader role revoked': 'CONSENT_NOT_GRANTED',
      'the port failing': 'ENGAGEMENT_PORT_UNAVAILABLE',
    });
  });

  test('an HTTP replay: the same Idempotency-Key answers the stored result and writes nothing more; another body under it is refused', async () => {
    const key = randomUUID();
    const body = { user_id: randomUUID(), channel: 'EMAIL', reason_code: 'COMPLAINT' };
    const staff = person('staff').principal;
    const first = await call('createSuppression', 'POST', '/manage/suppressions', staff, body, key);
    expect(first.status).toBe(201);
    const after = await fingerprint();
    const replay = await call(
      'createSuppression',
      'POST',
      '/manage/suppressions',
      staff,
      body,
      key,
    );
    expect([replay.status, replay.headers.get('idempotency-replayed')]).toEqual([201, 'true']);
    expect(replay.data).toEqual(first.data);
    const other = await call(
      'createSuppression',
      'POST',
      '/manage/suppressions',
      staff,
      { ...body, reason_code: 'HARD_BOUNCE' },
      key,
    );
    expect([other.status, other.code]).toEqual([409, 'IDEMPOTENCY_KEY_REUSED']);
    expect(await fingerprint()).toBe(after);
  });

  test('OD-W7-19 over HTTP: a forced failure ends FAILED_FINAL; the staff read shows it to the named engineer; the person never sees it; the export request that triggered it is unchanged', async () => {
    const who = await world.user();
    await prefer(who.principal, 'account_notices', true);
    const exportId = randomUUID();
    await sql(
      'INSERT INTO identity.export_requests (id, user_id, requested_at) VALUES ($1, $2, now())',
      [exportId, who.userId],
    );
    const business = () =>
      sql(
        `SELECT r.state, r.updated_at::text AS updated, u.status, u.updated_at::text AS user_updated
           FROM identity.export_requests r JOIN identity.users u ON u.id = r.user_id WHERE r.id = $1`,
        [exportId],
      );
    const before = await business();
    const id = await queuedFor(who.userId, 'PRIVACY_EXPORT_READY', exportId);
    // the first send, then a channel that fails instead of answering (FIX-ENG-006 stands in later)
    const sent = await run(() =>
      a().faults.transaction((tx) =>
        app().commands.sendMessage(tx, {
          actor: SENDER,
          operationId: randomUUID(),
          notificationId: id,
        }),
      ),
    );
    await run(() =>
      a().faults.transaction((tx) =>
        app().commands.recordDeliveryStatus(tx, {
          actor: SENDER,
          operationId: randomUUID(),
          notificationId: id,
          deliveryAttemptId: sent.data.delivery_attempt_id,
          outcome: 'FAILED_TRANSIENT',
        }),
      ),
    );
    const final = await run(() =>
      app().retryDelivery.decideFailed({
        actor: RETRIER,
        operationId: randomUUID(),
        notificationId: id,
        // a budget of one attempt: the engineering settings fixora-worker binds, at their smallest
        retryPolicy: {
          policyName: ENGINEERING_RETRY_SETTINGS_NAME,
          policyVersion: 1,
          maxAttempts: 1,
        },
      }),
    );
    expect(final.data.notification.state).toBe('FAILED_FINAL');
    const status = await call(
      'getNotificationDeliveryStatus',
      'GET',
      `/manage/notifications/${id}/delivery-status`,
      person('staff').principal,
    );
    expect(status.data).toMatchObject({
      state: 'FAILED_FINAL',
      awaiting: null,
      attempts: [expect.objectContaining({ outcome: 'FAILED_TRANSIENT' })],
    });
    const [row] = await sql<{ reason: string; after_summary: Record<string, unknown> }>(
      "SELECT reason, after_summary FROM platform.audit_events WHERE action = 'engagement.notification.failed-final' AND resource_id = $1",
      [id],
    );
    expect(row?.after_summary).toMatchObject({ reason: 'RETRY_BUDGET_EXHAUSTED', escalate: true });
    const inbox = await call('listNotifications', 'GET', '/notifications', who.principal);
    expect(listed(inbox)).not.toContain(id);
    const mark = await call(
      'markNotificationRead',
      'POST',
      `/notifications/${id}/read`,
      who.principal,
      {
        expected_version: final.data.notification.version,
      },
    );
    expect(answer(mark)).toBe(await forbiddenAnswer());
    expect(await business()).toEqual(before);
  });

  test('the log scan: no request or command log line carries template wording or the suppressed person', async () => {
    const target = randomUUID();
    const made = await call(
      'createSuppression',
      'POST',
      '/manage/suppressions',
      person('staff').principal,
      {
        user_id: target,
        channel: 'EMAIL',
        reason_code: 'COMPLAINT',
      },
    );
    expect(made.status).toBe(201);
    const logs = JSON.stringify(a().sink.records);
    expect(logs).not.toContain('NEEDLE-matrix-wording');
    expect(logs).not.toContain(target);
  });
});
