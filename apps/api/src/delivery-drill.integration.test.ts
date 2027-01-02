import { randomUUID } from 'node:crypto';

import { SYSTEM_ACTORS, systemActorId } from '@fixora/platform-events';
import { runWithContext } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { homeowner } from './test-support/home-api.js';
import {
  type IdentityApi,
  type Principal,
  sessionAs,
  startIdentityApi,
} from './test-support/identity-api.js';
import { type Person, SupplyWorld } from './test-support/supply-world.js';

/**
 * FIX-VS-010 plan section 12: the delivery drill over the real HTTP pipeline, in an API that names
 * one test customer (no deployment on `main` does; `engagement-matrix.integration.test.ts` has the
 * API that names nobody). Who may ask, and what a second and a third call under one idempotency key
 * do: "not there yet" may be asked again, a success is answered once and replayed.
 */
const CONSUMER = Object.freeze({
  type: 'system' as const,
  id: systemActorId('engagement.privacy-export-ready', SYSTEM_ACTORS),
});

describe('FIX-VS-010: POST /manage/notifications/delivery-drill with a named test customer', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let world: SupplyWorld;
  let customer: { readonly principal: Principal; readonly userId: string };
  let agent: Person;
  // named once the person is registered; until then nobody
  let named = randomUUID() as string;
  const run = <T>(fn: () => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: `job-${randomUUID()}` }, fn);

  beforeAll(async () => {
    api = await startIdentityApi({
      sessions: {
        'not-recent': {
          authenticatedAt: new Date(Date.now() - 20 * 60_000).toISOString(),
          factors: ['email_code', 'totp'],
          emailVerified: false,
          sessionStartedAt: new Date(Date.now() - 30 * 60_000).toISOString(),
        },
      },
      engagementDeliveryDrill: {
        environment: 'staging',
        get recipientUserId() {
          return named;
        },
      },
    });
    world = new SupplyWorld(a());
    await world.start();
    customer = await homeowner(a());
    named = customer.userId;
    agent = await world.user();
    await world.sql(
      "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) SELECT $1, id, 'platform' FROM identity.roles WHERE key = 'ops_agent'",
      [agent.userId],
    );
    const template = await a().call({
      operationId: 'createMessageTemplateVersion',
      method: 'POST',
      path: '/api/v1/manage/message-template-versions',
      principal: world.reviewer.principal,
      key: randomUUID(),
      body: {
        template_key: 'WORK_COMPLETED',
        channel: 'IN_APP',
        subject: 'An update',
        body: 'You have an update in Fixora.',
      },
    });
    expect(template.status, JSON.stringify(template.body)).toBe(201);
    const preference = await a().call({
      operationId: 'updateCommunicationPreference',
      method: 'PUT',
      path: '/api/v1/me/communication-preferences/in_app/service_updates',
      principal: customer.principal,
      key: randomUUID(),
      body: { enabled: true },
    });
    expect(preference.status, JSON.stringify(preference.body)).toBe(200);
  }, 180_000);
  afterAll(async () => {
    await api?.close();
  });

  async function queued(recordId: string): Promise<string> {
    const { commands } = a().engagement.application;
    const created = await run(() =>
      a().faults.transaction((tx) =>
        commands.createNotification(tx, {
          actor: CONSUMER,
          recipientUserId: customer.userId,
          notificationType: 'WORK_COMPLETED',
          channel: 'IN_APP',
          relatedRecordId: recordId,
          sourceEventId: randomUUID(),
        }),
      ),
    );
    await run(() =>
      a().faults.transaction((tx) =>
        commands.queueNotification(tx, {
          actor: CONSUMER,
          operationId: randomUUID(),
          notificationId: created.aggregateId,
        }),
      ),
    );
    return created.aggregateId;
  }
  const ask = (principal: Principal | undefined, recordId: string, key: string = randomUUID()) =>
    a().call({
      operationId: 'failNotificationForDrill',
      method: 'POST',
      path: '/api/v1/manage/notifications/delivery-drill',
      ...(principal === undefined ? {} : { principal }),
      key,
      body: {
        recipient_user_id: customer.userId,
        notification_type: 'WORK_COMPLETED',
        related_record_id: recordId,
        reason_code: 'STAGING_RUN_1',
      },
    });
  const stateOf = async (id: string) =>
    (
      await world.sql<{ state: string }>(
        'SELECT state FROM engagement.notifications WHERE id = $1',
        [id],
      )
    )[0]?.state;

  test('only a platform administrator who signed in recently may ask; everybody else changes nothing', async () => {
    const record = randomUUID();
    const id = await queued(record);
    expect((await ask(undefined, record)).status).toBe(401);
    for (const principal of [customer.principal, agent.principal]) {
      const refused = await ask(principal, record);
      expect(refused.status, JSON.stringify(refused.body)).toBe(403);
    }
    const old = await ask(sessionAs(world.reviewer.principal, 'not-recent'), record);
    expect([old.status, old.code]).toEqual([401, 'AUTH_RECENT_SIGN_IN_REQUIRED']);
    expect(await stateOf(id)).toBe('QUEUED');

    const done = await ask(world.reviewer.principal, record);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect((done.body as { data: unknown }).data).toMatchObject({
      notification_id: id,
      notification_type: 'WORK_COMPLETED',
      state: 'FAILED',
    });
    expect(JSON.stringify(done.body)).not.toContain(customer.userId);
    expect(await stateOf(id)).toBe('FAILED');
  });

  test('"not there yet" may be asked again under the same key, and the success is then replayed, not repeated', async () => {
    const record = randomUUID();
    const key = randomUUID();
    for (let i = 0; i < 2; i += 1) {
      const early = await ask(world.reviewer.principal, record, key);
      expect([early.status, early.code]).toEqual([409, 'ENGAGEMENT_DELIVERY_DRILL_NOT_READY']);
    }
    const id = await queued(record);
    const done = await ask(world.reviewer.principal, record, key);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(await stateOf(id)).toBe('FAILED');

    const replay = await ask(world.reviewer.principal, record, key);
    expect(replay.status).toBe(200);
    expect(replay.headers.get('idempotency-replayed')).toBe('true');
    const attempts = await world.sql<{ n: string }>(
      'SELECT count(*)::text AS n FROM engagement.delivery_attempts WHERE notification_id = $1',
      [id],
    );
    expect(attempts[0]?.n).toBe('1');
  });
});
