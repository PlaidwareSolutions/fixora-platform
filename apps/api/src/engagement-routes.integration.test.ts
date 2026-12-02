import { randomUUID } from 'node:crypto';

import { SYSTEM_ACTORS, systemActorId } from '@fixora/platform-events';
import { runWithContext } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type IdentityApi,
  type Principal,
  activeUser,
  startIdentityApi,
} from './test-support/identity-api.js';
import { SupplyWorld } from './test-support/supply-world.js';

/**
 * FIX-ENG-002 through the real pipeline, PostgreSQL, the composed Customer & Identity `Authorizer`
 * and the real `ContactFacts` adapter over the Customer & Identity facade on the decision pool (plan
 * section 8): the inbox shows a person their own delivered in-app notices only; another person's
 * notice, an unknown one and one not yet delivered are refused byte for byte alike (AC-3); a notice
 * for a person whose preference is not set is created and never delivered (AC-1); a port failure
 * sends nothing (AC-2); the staff routes are staff-only. The commands FIX-ENG-004 will call from its
 * consumers run here through the composed application, as a registered system actor.
 */

// a registered, non-anonymous system actor of the real registry (FIX-ENG-004 registers its own)
const SYSTEM_ACTOR_ID =
  SYSTEM_ACTORS.entries.find((entry) => entry.kind !== 'anonymous')?.actor_id ?? '';
const SYSTEM = Object.freeze({ type: 'system' as const, id: SYSTEM_ACTOR_ID });

describe('FIX-ENG-002: the Engagement routes with the real Authorizer and the real consent port', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let world: SupplyWorld;
  let staff: { principal: Principal; userId: string };
  let homeowner: { principal: Principal; userId: string };
  let stranger: { principal: Principal; userId: string };

  const run = <T>(fn: () => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: `request-${randomUUID()}` }, fn);
  const app = () => a().engagement.application;
  const call = (
    operationId: string,
    method: 'GET' | 'POST' | 'PUT',
    path: string,
    principal: Principal | undefined,
    body?: unknown,
  ) =>
    a().call({
      operationId,
      method,
      path: `/api/v1${path}`,
      ...(principal === undefined ? {} : { principal }),
      ...(method === 'GET' ? {} : { key: randomUUID(), body: body ?? {} }),
    });
  /** Status and the error block, without the request ids of `meta`: what a caller can compare. */
  const answer = (response: { status: number; body: unknown }) => ({
    status: response.status,
    error: (response.body as { error?: unknown }).error,
  });
  const notifications = (response: { data: Record<string, unknown> }) =>
    response.data.notifications as { id: string; version: number; body: string }[];

  async function queuedFor(userId: string): Promise<string> {
    const created = await run(() =>
      a().faults.transaction((tx) =>
        app().commands.createNotification(tx, {
          actor: SYSTEM,
          recipientUserId: userId,
          notificationType: 'WORK_COMPLETED',
          channel: 'IN_APP',
          relatedRecordId: randomUUID(),
          sourceEventId: randomUUID(),
        }),
      ),
    );
    await run(() =>
      a().faults.transaction((tx) =>
        app().commands.queueNotification(tx, {
          actor: SYSTEM,
          operationId: randomUUID(),
          notificationId: created.aggregateId,
        }),
      ),
    );
    return created.aggregateId;
  }
  const deliver = (notificationId: string) =>
    run(() => app().deliverInApp({ actor: SYSTEM, operationId: randomUUID(), notificationId }));

  /** Revokes the homeowner role every registration assigns (OD-ID-002-03): a person who cannot read notices. */
  const dropHomeownerRole = (userId: string) =>
    world.sql(
      "UPDATE identity.role_assignments SET revoked_at = now() WHERE user_id = $1 AND role_id = (SELECT id FROM identity.roles WHERE key = 'homeowner')",
      [userId],
    );

  /** The person switches the in-app service notices on, through Customer & Identity's own route. */
  async function optIn(who: { principal: Principal }): Promise<void> {
    const set = await call(
      'updateCommunicationPreference',
      'PUT',
      '/me/communication-preferences/in_app/service_updates',
      who.principal,
      { enabled: true },
    );
    expect(set.status, JSON.stringify(set.body)).toBe(200);
  }

  beforeAll(async () => {
    expect(SYSTEM_ACTOR_ID).not.toBe('');
    api = await startIdentityApi();
    world = new SupplyWorld(a());
    await world.start();
    staff = world.reviewer;
    homeowner = await activeUser(a());
    stranger = await activeUser(a());
    const template = await call(
      'createMessageTemplateVersion',
      'POST',
      '/manage/message-template-versions',
      staff.principal,
      { template_key: 'WORK_COMPLETED', channel: 'IN_APP', body: 'You have an update in Fixora.' },
    );
    expect(template.status, JSON.stringify(template.body)).toBe(201);
  });

  afterAll(async () => {
    await api?.close();
  });

  test('a homeowner who opted in sees the delivered notice; another person sees nothing; read once', async () => {
    await optIn(homeowner);
    const id = await queuedFor(homeowner.userId);
    const sent = await deliver(id);
    expect(sent.data.notification.state).toBe('DELIVERED');
    const mine = await call('listNotifications', 'GET', '/notifications', homeowner.principal);
    expect(mine.status).toBe(200);
    expect(notifications(mine).map((n) => n.id)).toContain(id);
    expect(notifications(mine).find((n) => n.id === id)?.body).toBe(
      'You have an update in Fixora.',
    );
    const theirs = await call('listNotifications', 'GET', '/notifications', stranger.principal);
    expect(notifications(theirs).map((n) => n.id)).not.toContain(id);
    const count = await call(
      'getUnreadNotificationCount',
      'GET',
      '/notifications/unread-count',
      homeowner.principal,
    );
    const before = count.data.unread_count as number;
    expect(before).toBeGreaterThanOrEqual(1);
    const version = notifications(mine).find((n) => n.id === id)?.version;
    const read = await call(
      'markNotificationRead',
      'POST',
      `/notifications/${id}/read`,
      homeowner.principal,
      { expected_version: version },
    );
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    const after = await call(
      'getUnreadNotificationCount',
      'GET',
      '/notifications/unread-count',
      homeowner.principal,
    );
    expect(after.data.unread_count).toBe(before - 1);
  });

  test('AC-3: another person, an unknown id and an own notice not yet delivered are refused byte for byte alike', async () => {
    await optIn(homeowner);
    const delivered = await queuedFor(homeowner.userId);
    await deliver(delivered);
    const queued = await queuedFor(homeowner.userId);
    const mark = (who: Principal, id: string) =>
      call('markNotificationRead', 'POST', `/notifications/${id}/read`, who, {
        expected_version: 1,
      });
    const foreign = answer(await mark(stranger.principal, delivered));
    const unknown = answer(await mark(stranger.principal, randomUUID()));
    const notYet = answer(await mark(homeowner.principal, queued));
    // review m7: a caller without notification.mark-read (a technician only) answers the same
    const company = await world.company();
    const technicianOnly = await world.member(company.id, 'technician');
    await dropHomeownerRole(technicianOnly.userId);
    const noKey = answer(await mark(technicianOnly.principal, delivered));
    expect(foreign.status).toBe(403);
    expect((foreign.error as { code: string }).code).toBe('AUTH_FORBIDDEN');
    expect(unknown).toEqual(foreign);
    expect(notYet).toEqual(foreign);
    expect(noKey).toEqual(foreign);
    // the list's cursor: another person's notice and an unknown id answer alike
    const foreignCursor = await call(
      'listNotifications',
      'GET',
      `/notifications?after=${delivered}`,
      stranger.principal,
    );
    const unknownCursor = await call(
      'listNotifications',
      'GET',
      `/notifications?after=${randomUUID()}`,
      stranger.principal,
    );
    expect(answer(foreignCursor)).toEqual(answer(unknownCursor));
    expect(foreignCursor.status).toBe(400);
  });

  test('AC-1 over the real Customer & Identity read: no preference set, so the notice is created but never delivered', async () => {
    const quiet = await activeUser(a());
    const id = await queuedFor(quiet.userId);
    const sent = await deliver(id);
    expect([sent.outcome, sent.data.withheld_reason]).toEqual([
      'withheld',
      'PREFERENCE_NOT_ENABLED',
    ]);
    const listed = await call('listNotifications', 'GET', '/notifications', quiet.principal);
    expect(notifications(listed)).toEqual([]);
    const status = await call(
      'getNotificationDeliveryStatus',
      'GET',
      `/manage/notifications/${id}/delivery-status`,
      staff.principal,
    );
    expect(status.status).toBe(200);
    expect(status.data).toMatchObject({ state: 'QUEUED', attempts: [], awaiting: null });
  });

  test('review m4: an ACTIVE account without the role that reads notices, topic switched on, gets nothing delivered', async () => {
    const reader = await activeUser(a());
    await optIn(reader);
    await dropHomeownerRole(reader.userId);
    const id = await queuedFor(reader.userId);
    const sent = await deliver(id);
    expect([sent.outcome, sent.data.withheld_reason]).toEqual(['withheld', 'CONSENT_NOT_GRANTED']);
    const status = await call(
      'getNotificationDeliveryStatus',
      'GET',
      `/manage/notifications/${id}/delivery-status`,
      staff.principal,
    );
    expect(status.data).toMatchObject({ state: 'QUEUED', attempts: [] });
  });

  test('AC-2: the consent port failing or timing out sends nothing', async () => {
    await optIn(homeowner);
    const id = await queuedFor(homeowner.userId);
    a().engagement.contactFacts.fail(new Error('timeout exceeded when trying to connect'));
    try {
      await expect(deliver(id)).rejects.toMatchObject({ code: 'ENGAGEMENT_PORT_UNAVAILABLE' });
    } finally {
      a().engagement.contactFacts.fail(undefined);
    }
    const status = await call(
      'getNotificationDeliveryStatus',
      'GET',
      `/manage/notifications/${id}/delivery-status`,
      staff.principal,
    );
    expect(status.data).toMatchObject({ state: 'QUEUED', attempts: [] });
  });

  test('the staff routes: staff only; a homeowner is refused; a suppression withholds the next send', async () => {
    const refused = await call(
      'createSuppression',
      'POST',
      '/manage/suppressions',
      homeowner.principal,
      { user_id: homeowner.userId, channel: 'IN_APP', reason_code: 'COMPLAINT' },
    );
    expect(refused.status).toBe(403);
    const status = await call(
      'getNotificationDeliveryStatus',
      'GET',
      `/manage/notifications/${randomUUID()}/delivery-status`,
      homeowner.principal,
    );
    expect(status.status).toBe(403);
    const missing = await call(
      'getNotificationDeliveryStatus',
      'GET',
      `/manage/notifications/${randomUUID()}/delivery-status`,
      staff.principal,
    );
    expect([missing.status, missing.code]).toEqual([404, 'ENGAGEMENT_NOTIFICATION_NOT_FOUND']);
    const template = await call(
      'createMessageTemplateVersion',
      'POST',
      '/manage/message-template-versions',
      homeowner.principal,
      { template_key: 'WORK_COMPLETED', channel: 'IN_APP', body: 'x' },
    );
    expect(template.status).toBe(403);
    const person = await activeUser(a());
    await optIn(person);
    const made = await call('createSuppression', 'POST', '/manage/suppressions', staff.principal, {
      user_id: person.userId,
      channel: 'IN_APP',
      reason_code: 'COMPLAINT',
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(Object.keys(made.data).sort()).toEqual(['channel', 'effective_at', 'id', 'reason_code']);
    const id = await queuedFor(person.userId);
    const sent = await deliver(id);
    expect(sent.data.withheld_reason).toBe('SUPPRESSED');
    const badKey = await call(
      'createMessageTemplateVersion',
      'POST',
      '/manage/message-template-versions',
      staff.principal,
      { template_key: 'MARKETING_OFFER', channel: 'IN_APP', body: 'x' },
    );
    expect([badKey.status, badKey.code]).toEqual([400, 'ENGAGEMENT_REQUEST_INVALID']);
  });

  /**
   * FIX-HO-014 Part 4 (plan section 12, P4-3, P4-5, P4-6): the feedback of the person asked. The
   * request is what the `CUSTOMER_SIGNED_OFF` consumer makes after sign-off (proved end to end with
   * the real outbox in Engagement's `review-feedback.integration.test.ts`); before it there is no
   * request, and the routes answer exactly as for another person's.
   */
  test('feedback: only the person asked, only once a request exists after sign-off; a replay is the stored answer; no second submission; a stale version and a non-code answer are refused', async () => {
    const asker = Object.freeze({
      type: 'system' as const,
      id: systemActorId('engagement.customer-signed-off', SYSTEM_ACTORS),
    });
    const workOrderId = randomUUID();
    const reviewPath = `/work-orders/${workOrderId}/review`;
    const forbidden = answer(
      await call('submitReview', 'POST', `/reviews/${randomUUID()}/submit`, homeowner.principal, {
        expected_version: 1,
        answers: {},
      }),
    );
    expect(forbidden).toEqual({
      status: 403,
      error: expect.objectContaining({ code: 'AUTH_FORBIDDEN' }) as unknown,
    });
    // before sign-off: no request, the same answer as another person's
    expect(
      answer(await call('getWorkOrderReview', 'GET', reviewPath, homeowner.principal)),
    ).toEqual(forbidden);
    const requested = await run(() =>
      a().faults.transaction((tx) =>
        app().commands.requestReview(tx, {
          actor: asker,
          workOrderId,
          requestedOfUserId: homeowner.userId,
        }),
      ),
    );
    const reviewId = requested.aggregateId;
    const submitPath = `/reviews/${reviewId}/submit`;
    const read = await call('getWorkOrderReview', 'GET', reviewPath, homeowner.principal);
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    expect(read.data).toEqual({
      id: reviewId,
      work_order_id: workOrderId,
      state: 'REQUESTED',
      requested_at: expect.any(String) as string,
      submitted_at: null,
      answers: {
        arrived_in_window: null,
        work_explained: null,
        problem_fixed: null,
        area_left_clean: null,
        would_book_again: null,
      },
      version: 1,
    });
    // only the person asked: another homeowner reads and sends nothing, byte for byte alike
    expect(answer(await call('getWorkOrderReview', 'GET', reviewPath, stranger.principal))).toEqual(
      forbidden,
    );
    expect(
      answer(
        await call('submitReview', 'POST', submitPath, stranger.principal, {
          expected_version: 1,
          answers: { would_book_again: 'NO' },
        }),
      ),
    ).toEqual(forbidden);
    // closed answers: an unknown question, null and a value outside the codes; no free text
    const bad = await call('submitReview', 'POST', submitPath, homeowner.principal, {
      expected_version: 1,
      answers: { problem_fixed: 'Fixed it great', stars: 5, area_left_clean: null },
    });
    expect([bad.status, bad.code]).toEqual([400, 'ENGAGEMENT_REQUEST_INVALID']);
    const missing = await call('submitReview', 'POST', submitPath, homeowner.principal, {
      expected_version: 1,
    });
    expect([missing.status, missing.code]).toEqual([400, 'ENGAGEMENT_REQUEST_INVALID']);
    const stale = await call('submitReview', 'POST', submitPath, homeowner.principal, {
      expected_version: 2,
      answers: {},
    });
    expect([stale.status, stale.code]).toEqual([409, 'VERSION_CONFLICT']);
    // the submission, then its HTTP replay with the same key: the stored answer, nothing new
    const key = randomUUID();
    const body = {
      expected_version: 1,
      answers: { arrived_in_window: 'YES', problem_fixed: 'TOO_EARLY_TO_TELL' },
    };
    const send = () =>
      a().call({
        operationId: 'submitReview',
        method: 'POST',
        path: `/api/v1${submitPath}`,
        principal: homeowner.principal,
        key,
        body,
      });
    const sent = await send();
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    expect(sent.data).toMatchObject({
      state: 'SUBMITTED',
      version: 2,
      answers: {
        arrived_in_window: 'YES',
        work_explained: null,
        problem_fixed: 'TOO_EARLY_TO_TELL',
        area_left_clean: null,
        would_book_again: null,
      },
    });
    const replay = await send();
    expect([replay.status, replay.headers.get('idempotency-replayed')]).toEqual([200, 'true']);
    expect(replay.data).toEqual(sent.data);
    // no double feedback: a second submission under a new key changes nothing
    const again = await call('submitReview', 'POST', submitPath, homeowner.principal, {
      expected_version: 2,
      answers: { would_book_again: 'NO' },
    });
    expect([again.status, again.code]).toEqual([409, 'ENGAGEMENT_INVALID_STATE_TRANSITION']);
    const after = await call('getWorkOrderReview', 'GET', reviewPath, homeowner.principal);
    expect(after.data).toEqual(sent.data);
    const [events] = await world.sql<{ n: string }>(
      "SELECT count(*)::text AS n FROM platform.outbox_events WHERE aggregate_id = $1 AND event_type = 'fixora.engagement.review_submitted'",
      [reviewId],
    );
    expect(events?.n).toBe('1');
  });

  test('FIX-ENG-008: a person creates their one referral, reads it, reports the share; a replay and a second call answer the same referral; a sign-up through it shows the state and nothing about who joined', async () => {
    const none = await call('getReferral', 'GET', '/referral', stranger.principal);
    expect([none.status, none.code]).toEqual([404, 'ENGAGEMENT_REFERRAL_NOT_FOUND']);
    const unshared = await call(
      'markReferralShared',
      'POST',
      '/referral/shared',
      stranger.principal,
    );
    expect([unshared.status, unshared.code]).toEqual([404, 'ENGAGEMENT_REFERRAL_NOT_FOUND']);

    const key = randomUUID();
    const create = (k: string) =>
      a().call({
        operationId: 'createReferral',
        method: 'POST',
        path: '/api/v1/referral',
        principal: stranger.principal,
        key: k,
        body: {},
      });
    const made = await create(key);
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(Object.keys(made.data).sort()).toEqual(['created_at', 'reference', 'state']);
    expect(made.data.reference).toMatch(/^[A-Za-z0-9_-]{27}$/);
    expect(made.data.state).toBe('CREATED');
    const replay = await create(key);
    expect([replay.status, replay.headers.get('idempotency-replayed')]).toEqual([201, 'true']);
    expect(replay.data).toEqual(made.data);
    const again = await create(randomUUID());
    expect(again.status).toBe(200);
    expect(again.data).toEqual(made.data);
    // a body field is refused: nobody names a referrer, a reference or a state
    const named = await call('createReferral', 'POST', '/referral', stranger.principal, {
      referrer_user_id: homeowner.userId,
    });
    expect([named.status, named.code]).toEqual([400, 'ENGAGEMENT_REQUEST_INVALID']);

    const shared = await call('markReferralShared', 'POST', '/referral/shared', stranger.principal);
    expect(shared.status, JSON.stringify(shared.body)).toBe(200);
    expect(shared.data).toEqual({ ...made.data, state: 'SHARED' });

    // a neighbour signs up through the link (the consumer's command; Part B wires the event)
    const neighbour = randomUUID();
    const attributed = await run(() =>
      a().faults.transaction((tx) =>
        app().commands.attributeReferral(tx, {
          actor: SYSTEM,
          reference: made.data.reference,
          referredUserId: neighbour,
          sourceEventId: randomUUID(),
          attributedAt: new Date(),
        }),
      ),
    );
    expect(attributed).toEqual({ outcome: 'ATTRIBUTED' });
    const read = await call('getReferral', 'GET', '/referral', stranger.principal);
    expect(read.status).toBe(200);
    expect(read.data).toEqual({ ...made.data, state: 'ATTRIBUTED' });
    expect(JSON.stringify(read.body)).not.toContain(neighbour);
    // another person still has none: the link is never shown to anyone but its owner
    const other = await call('getReferral', 'GET', '/referral', homeowner.principal);
    expect([other.status, other.code]).toEqual([404, 'ENGAGEMENT_REFERRAL_NOT_FOUND']);
    // one event for this referral, and its payload names neither the person nor the reference
    const [mine] = await world.sql<{ id: string }>(
      'SELECT id FROM engagement.referrals WHERE referrer_user_id = $1',
      [stranger.userId],
    );
    const events = await world.sql<{ event_type: string; payload: string }>(
      'SELECT event_type, payload_json::text AS payload FROM platform.outbox_events WHERE aggregate_id = $1',
      [mine?.id ?? ''],
    );
    expect(events.map((e) => e.event_type)).toEqual(['fixora.engagement.referral_created']);
    expect(Object.keys(JSON.parse(events[0]?.payload ?? '{}') as object).sort()).toEqual([
      'created_at',
      'referral_id',
    ]);
    for (const needle of [stranger.userId, neighbour, String(made.data.reference)]) {
      expect(events[0]?.payload).not.toContain(needle);
    }
  });
});
