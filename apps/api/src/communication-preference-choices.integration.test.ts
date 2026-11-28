import { randomUUID } from 'node:crypto';

import { SYSTEM_ACTORS } from '@fixora/platform-events';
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
 * FIX-HO-017 Part 2 through the real pipeline, PostgreSQL, the composed Customer & Identity
 * `Authorizer` and the real `ContactFacts` adapter (plan D-13 to D-16, section 9.3): the preference
 * read states the choices (every answer held to the published schema by `call`); `can_enable` agrees
 * with what the real route answers, the route's permission step included; no choice names a channel
 * that is not switched on (AC-3); and a change the server confirmed is what the next delivery's
 * recheck reads (AC-2): switched off, the next notice is withheld; switched on, it is delivered.
 */

// a registered, non-anonymous system actor of the real registry (as the FIX-ENG-002 suite)
const SYSTEM_ACTOR_ID =
  SYSTEM_ACTORS.entries.find((entry) => entry.kind !== 'anonymous')?.actor_id ?? '';
const SYSTEM = Object.freeze({ type: 'system' as const, id: SYSTEM_ACTOR_ID });

interface Choice {
  readonly channel: string;
  readonly topic: string;
  readonly enabled: boolean;
  readonly can_enable: boolean;
}

describe('FIX-HO-017 Part 2: the preference choices with the real Authorizer and the real recheck', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let world: SupplyWorld;

  const run = <T>(fn: () => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: `request-${randomUUID()}` }, fn);
  const app = () => a().engagement.application;
  const readChoices = async (principal: Principal) => {
    const answer = await a().call({
      operationId: 'getCommunicationPreferences',
      method: 'GET',
      path: '/api/v1/me/communication-preferences',
      principal,
    });
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    return answer.data as { preferences: unknown[]; choices: Choice[] };
  };
  const put = (principal: Principal, channel: string, topic: string, enabled: boolean) =>
    a().call({
      operationId: 'updateCommunicationPreference',
      method: 'PUT',
      path: `/api/v1/me/communication-preferences/${channel}/${topic}`,
      principal,
      key: randomUUID(),
      body: { enabled },
    });

  /** One in-app notice under `service_updates` (WORK_COMPLETED), created, queued and sent through the real commands. */
  async function nextDelivery(userId: string) {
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
    return run(() =>
      app().deliverInApp({
        actor: SYSTEM,
        operationId: randomUUID(),
        notificationId: created.aggregateId,
      }),
    );
  }

  beforeAll(async () => {
    expect(SYSTEM_ACTOR_ID).not.toBe('');
    api = await startIdentityApi();
    world = new SupplyWorld(a());
    await world.start();
    const template = await a().call({
      operationId: 'createMessageTemplateVersion',
      method: 'POST',
      path: '/api/v1/manage/message-template-versions',
      principal: world.reviewer.principal,
      key: randomUUID(),
      body: { template_key: 'WORK_COMPLETED', channel: 'IN_APP', body: 'You have an update.' },
    });
    expect(template.status, JSON.stringify(template.body)).toBe(201);
  });

  afterAll(async () => {
    await api?.close();
  });

  test('AC-2: switched off through the route, the next notice is withheld by the recheck; switched on, it is delivered', async () => {
    const person = await activeUser(a());
    const on = await put(person.principal, 'in_app', 'service_updates', true);
    expect([on.status, on.data]).toEqual([
      200,
      { channel: 'in_app', topic: 'service_updates', enabled: true },
    ]);
    expect(
      (await readChoices(person.principal)).choices.find((c) => c.topic === 'service_updates')
        ?.enabled,
    ).toBe(true);
    const delivered = await nextDelivery(person.userId);
    expect(delivered.data.notification.state).toBe('DELIVERED');

    const off = await put(person.principal, 'in_app', 'service_updates', false);
    expect([off.status, off.data]).toEqual([
      200,
      { channel: 'in_app', topic: 'service_updates', enabled: false },
    ]);
    // the server's read reflects the change before the next delivery
    expect(
      (await readChoices(person.principal)).choices.find((c) => c.topic === 'service_updates'),
    ).toEqual({ channel: 'in_app', topic: 'service_updates', enabled: false, can_enable: true });
    const withheld = await nextDelivery(person.userId);
    expect([withheld.outcome, withheld.data.withheld_reason]).toEqual([
      'withheld',
      'PREFERENCE_NOT_ENABLED',
    ]);
    const inbox = await a().call({
      operationId: 'listNotifications',
      method: 'GET',
      path: '/api/v1/notifications',
      principal: person.principal,
    });
    const ids = (inbox.data.notifications as { id: string }[]).map((n) => n.id);
    expect(ids).toContain(delivered.data.notification.id);
    expect(ids).not.toContain(withheld.data.notification.id);

    // switched on again, the next one is delivered: the read and the recheck follow the server
    expect((await put(person.principal, 'in_app', 'service_updates', true)).status).toBe(200);
    expect((await nextDelivery(person.userId)).data.notification.state).toBe('DELIVERED');
  });

  test('AC-3: an email row stored through the route is a preference, never a choice', async () => {
    const person = await activeUser(a());
    expect((await put(person.principal, 'email', 'service_updates', true)).status).toBe(200);
    const read = await readChoices(person.principal);
    expect(read.preferences).toEqual([
      { channel: 'email', topic: 'service_updates', enabled: true },
    ]);
    expect(read.choices).toEqual([
      { channel: 'in_app', topic: 'account_notices', enabled: false, can_enable: true },
      { channel: 'in_app', topic: 'marketing', enabled: false, can_enable: false },
      { channel: 'in_app', topic: 'service_updates', enabled: false, can_enable: true },
    ]);
  });

  test('D-16: can_enable agrees with the route for each choice, marketing with and without the consent', async () => {
    const person = await activeUser(a());
    const agree = async () => {
      const { choices } = await readChoices(person.principal);
      for (const choice of choices) {
        const answer = await put(person.principal, choice.channel, choice.topic, true);
        expect(answer.status === 200, `${choice.topic}: ${String(answer.status)}`).toBe(
          choice.can_enable,
        );
        if (!choice.can_enable) {
          expect([answer.status, answer.code]).toEqual([
            422,
            'IDENTITY_MARKETING_CONSENT_REQUIRED',
          ]);
        }
      }
      return choices.map((c) => c.can_enable);
    };
    expect(await agree()).toEqual([true, false, true]);
    const granted = await a().call({
      operationId: 'grantConsent',
      method: 'POST',
      path: '/api/v1/me/consents/marketing/grant',
      principal: person.principal,
      key: randomUUID(),
      body: {},
    });
    expect(granted.status, JSON.stringify(granted.body)).toBe(200);
    expect(await agree()).toEqual([true, true, true]);
    const withdrawn = await a().call({
      operationId: 'withdrawConsent',
      method: 'POST',
      path: '/api/v1/me/consents/marketing/withdraw',
      principal: person.principal,
      key: randomUUID(),
      body: {},
    });
    expect(withdrawn.status, JSON.stringify(withdrawn.body)).toBe(200);
    const marketing = (await readChoices(person.principal)).choices.find(
      (c) => c.topic === 'marketing',
    );
    // FD-14 statement 1: the withdrawal switched marketing off; it cannot be switched on again
    expect(marketing).toEqual({
      channel: 'in_app',
      topic: 'marketing',
      enabled: false,
      can_enable: false,
    });
  });

  test('D-16 step 1: with the read permission but not the update one, nothing is offered, and the route refuses', async () => {
    const person = await activeUser(a());
    const link =
      "FROM identity.roles r, identity.permissions p WHERE r.key = 'homeowner' AND p.key = 'communication-preference.update'";
    // the update key leaves the homeowner role for this test only (restored below)
    await world.sql(
      `DELETE FROM identity.role_permissions rp USING identity.roles r, identity.permissions p WHERE rp.role_id = r.id AND rp.permission_id = p.id AND r.key = 'homeowner' AND p.key = 'communication-preference.update'`,
      [],
    );
    try {
      const read = await readChoices(person.principal);
      expect(read.choices.map((c) => c.can_enable)).toEqual([false, false, false]);
      const answer = await put(person.principal, 'in_app', 'service_updates', true);
      expect([answer.status, answer.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    } finally {
      await world.sql(
        `INSERT INTO identity.role_permissions (role_id, permission_id) SELECT r.id, p.id ${link} ON CONFLICT DO NOTHING`,
        [],
      );
    }
    expect((await readChoices(person.principal)).choices.map((c) => c.can_enable)).toEqual([
      true,
      false,
      true,
    ]);
  });
});
