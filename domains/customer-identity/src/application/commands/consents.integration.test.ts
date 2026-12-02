import { randomUUID } from 'node:crypto';

import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Database } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  type RecordingDatabase,
  assertSingleDomainWrites,
  createDatabaseTestAdmin,
  recordTransactionWrites,
} from '@fixora/platform-database/testing';
import { systemActorId } from '@fixora/platform-events';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type Harness,
  codeOf,
  createHarness,
  userAt,
  valueOf,
} from './application-integration.test-support.js';
import { createCustomerIdentityFacade } from '../../contracts/public.js';
import { CONSENT_TYPES } from '../../domain/aggregates/consent-ledger.js';
import { consentLedgerRepository } from '../../infrastructure/repositories/consent-ledger-repository.js';
import { connectTestDatabase } from '../../infrastructure/repositories/identity.test-support.js';

/**
 * FIX-ID-002 consent, terms and preference commands against a real PostgreSQL (decisions D6, D11,
 * D15; FD-14 statement 1; AC-06, AC-10): each of the five consent types granted and withdrawn on
 * its own, reflected at once by `GetEffectiveConsent` and the facade; a repeat writes no record and
 * no audit row; terms record their document type; a marketing preference needs marketing consent,
 * and withdrawing it disables the preference in the same transaction.
 */

describe('FIX-ID-002 consent, terms and preference commands against a real PostgreSQL', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  let recording: RecordingDatabase | undefined;
  let harness: Harness | undefined;
  const h = (): Harness => {
    if (harness === undefined) throw new Error('harness not initialised');
    return harness;
  };
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const t1 = (): void => {
    assertSingleDomainWrites(recording?.writes ?? [], { domain: 'identity' });
  };
  const as = (userId: string) => ({ type: 'user' as const, userId });
  const statusOf = async (userId: string, consentType: string) =>
    (await h().app.queries.getEffectiveConsent(userId)).consents.find(
      (consent) => consent.consent_type === consentType,
    )?.status;

  beforeAll(async () => {
    database = connectTestDatabase();
    admin = createDatabaseTestAdmin(database, {
      applyBundledMigrations: true,
      tables: BUNDLED_MIGRATION_TABLES,
      functions: BUNDLED_MIGRATION_FUNCTIONS,
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
    recording = recordTransactionWrites(database);
    harness = createHarness(recording);
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('AC-06: each of the five types is granted and withdrawn on its own; queries and the facade see it at once', async () => {
    const user = await userAt(h(), 'ACTIVE');
    const facade = createCustomerIdentityFacade({ database: db() });
    expect((await h().app.queries.getEffectiveConsent(user.userId)).consents).toEqual(
      CONSENT_TYPES.map((consentType) => ({
        consent_type: consentType,
        scope: 'homeowner_account',
        status: 'NOT_GRANTED',
      })),
    );
    for (const consentType of CONSENT_TYPES) {
      const granted = await h().run((tx) =>
        h().app.commands.grantConsent(tx, {
          actor: as(user.userId),
          consentType,
          body: { policy_or_terms_version: 'privacy-2026-11' },
        }),
      );
      expect(valueOf(granted).data.status).toBe('GRANTED');
      expect(granted.tables).toEqual([
        'identity.consents',
        'platform.audit_events',
        'platform.outbox_events',
      ]);
      t1();
      expect(await statusOf(user.userId, consentType)).toBe('GRANTED');
      const others = (await h().app.queries.getEffectiveConsent(user.userId)).consents.filter(
        (consent) => consent.consent_type !== consentType,
      );
      expect(others.every((consent) => consent.status !== 'GRANTED')).toBe(true);
      const view = await facade.getEffectiveConsent(user.userId);
      expect(view.consents.find((consent) => consent.consentType === consentType)?.status).toBe(
        'GRANTED',
      );
      valueOf(
        await h().run((tx) =>
          h().app.commands.withdrawConsent(tx, { actor: as(user.userId), consentType }),
        ),
      );
      t1();
      expect(await statusOf(user.userId, consentType)).toBe('WITHDRAWN');
    }
    const audit = await readAuditEvents(db(), { actorId: user.userId });
    expect(audit.filter((row) => row.action.startsWith('identity.consent.'))).toHaveLength(10);
  });

  test('D6: a repeat grant returns the state and writes no consent record and no audit row', async () => {
    const user = await userAt(h(), 'ACTIVE');
    const grant = () =>
      h().run((tx) =>
        h().app.commands.grantConsent(tx, {
          actor: as(user.userId),
          consentType: 'audio_narration',
        }),
      );
    valueOf(await grant());
    const records = await db().transaction((tx) =>
      consentLedgerRepository.listConsents(tx, user.userId),
    );
    const audit = await readAuditEvents(db(), { actorId: user.userId });
    const repeat = await grant();
    expect(valueOf(repeat)).toMatchObject({ outcome: 'unchanged', event: null });
    expect(repeat.tables).toEqual([]);
    expect(
      await db().transaction((tx) => consentLedgerRepository.listConsents(tx, user.userId)),
    ).toEqual(records);
    expect(await readAuditEvents(db(), { actorId: user.userId })).toEqual(audit);
  });

  test('AcceptTerms records the document type and version, and grants no consent', async () => {
    const user = await userAt(h(), 'ACTIVE');
    const ran = await h().run((tx) =>
      h().app.commands.acceptTerms(tx, {
        actor: as(user.userId),
        body: { document_type: 'privacy_policy', version: '2026-11-01' },
      }),
    );
    expect(valueOf(ran).data).toMatchObject({
      document_type: 'privacy_policy',
      version: '2026-11-01',
    });
    expect(ran.tables).toEqual([
      'identity.terms_acceptances',
      'platform.audit_events',
      'platform.outbox_events',
    ]);
    t1();
    const stored = await db().transaction((tx) =>
      consentLedgerRepository.listTermsAcceptances(tx, user.userId),
    );
    expect(stored.map((row) => [row.documentType, row.termsVersion])).toEqual([
      ['privacy_policy', '2026-11-01'],
    ]);
    expect(
      (await h().app.queries.getEffectiveConsent(user.userId)).consents.every(
        (consent) => consent.status === 'NOT_GRANTED',
      ),
    ).toBe(true);
  });

  test('invariant 4: a marketing preference needs marketing consent; withdrawing it disables the preference', async () => {
    const user = await userAt(h(), 'ACTIVE');
    const enable = (channel: string) =>
      h().run((tx) =>
        h().app.commands.updateCommunicationPreference(tx, {
          actor: as(user.userId),
          channel,
          topic: 'marketing',
          body: { enabled: true },
        }),
      );
    expect(codeOf(await enable('email'))).toBe('IDENTITY_MARKETING_CONSENT_REQUIRED');
    valueOf(
      await h().run((tx) =>
        h().app.commands.grantConsent(tx, { actor: as(user.userId), consentType: 'marketing' }),
      ),
    );
    const sms = await enable('sms');
    expect(sms.tables).toEqual([
      'identity.communication_preferences',
      'platform.audit_events',
      'platform.outbox_events',
    ]);
    t1();
    valueOf(await enable('email'));
    // the stored rows (FIX-HO-017 Part 2 adds `choices`, proved in communication-choices.integration)
    expect((await h().app.queries.getCommunicationPreferences(user.userId)).preferences).toEqual([
      { channel: 'email', topic: 'marketing', enabled: true },
      { channel: 'sms', topic: 'marketing', enabled: true },
    ]);
    const withdrawn = await h().run((tx) =>
      h().app.commands.withdrawConsent(tx, { actor: as(user.userId), consentType: 'marketing' }),
    );
    expect(withdrawn.tables).toEqual([
      'identity.communication_preferences',
      'identity.consents',
      'platform.audit_events',
      'platform.outbox_events',
    ]);
    t1();
    expect(
      (await h().app.queries.getCommunicationPreferences(user.userId)).preferences.map(
        (preference) => preference.enabled,
      ),
    ).toEqual([false, false]);
    const audit = (await readAuditEvents(db(), { actorId: user.userId })).at(-1);
    expect(audit?.after_summary).toMatchObject({
      disabled_preferences: [
        { channel: 'email', topic: 'marketing' },
        { channel: 'sms', topic: 'marketing' },
      ],
    });
    // D11 (IDN2-F2 closed by FIX-ENG-002): a topic outside the vocabulary is refused before any write
    const other = await h().run((tx) =>
      h().app.commands.updateCommunicationPreference(tx, {
        actor: as(user.userId),
        channel: 'email',
        topic: 'promotions',
        body: { enabled: false },
      }),
    );
    expect(codeOf(other)).toBe('IDENTITY_REQUEST_INVALID');
  });

  test('FIX-ENG-002 GetContactFacts: the transactional topics, the in-app basis, external channels undecided, unknown users told nothing', async () => {
    const facade = createCustomerIdentityFacade({ database: db() });
    const user = await userAt(h(), 'ACTIVE');
    const facts = (userId: string, channel: string, topic: string) =>
      facade.getContactFacts(userId, { channel, topic });
    // OD-ENG-002-01 (review m1): the in-app basis is NOT_REQUIRED, never a GRANTED consent nobody gave
    expect(await facts(user.userId, 'in_app', 'service_updates')).toMatchObject({
      consent: 'NOT_REQUIRED',
      preference: 'NOT_SET',
    });
    // review m2: only a topic of the vocabulary that is not marketing has the in-app basis
    expect(await facts(user.userId, 'in_app', 'promotions')).toMatchObject({
      consent: 'UNDECIDED',
    });
    const set = (topic: string, enabled: boolean) =>
      h().run((tx) =>
        h().app.commands.updateCommunicationPreference(tx, {
          actor: as(user.userId),
          channel: 'in_app',
          topic,
          body: { enabled },
        }),
      );
    // IDN2-F2 closed: the transactional topics need no marketing consent to be switched on
    valueOf(await set('service_updates', true));
    valueOf(await set('account_notices', false));
    expect(codeOf(await set('promotions', true))).toBe('IDENTITY_REQUEST_INVALID');
    expect(await facts(user.userId, 'in_app', 'service_updates')).toMatchObject({
      consent: 'NOT_REQUIRED',
      preference: 'ENABLED',
    });
    expect(await facts(user.userId, 'in_app', 'account_notices')).toMatchObject({
      preference: 'DISABLED',
    });
    // OD-W7-12: counsel has not answered for any external channel
    expect(await facts(user.userId, 'email', 'service_updates')).toMatchObject({
      consent: 'UNDECIDED',
    });
    // marketing is the FD-14 marketing consent, whatever the channel
    expect(await facts(user.userId, 'in_app', 'marketing')).toMatchObject({
      consent: 'NOT_GRANTED',
    });
    valueOf(
      await h().run((tx) =>
        h().app.commands.grantConsent(tx, { actor: as(user.userId), consentType: 'marketing' }),
      ),
    );
    expect(await facts(user.userId, 'email', 'marketing')).toMatchObject({ consent: 'GRANTED' });
    // FIX-ENG-007 H-4 item 2: on in_app, the marketing consent is answered as for a transactional
    // topic: an ACTIVE account that can read its notifications
    expect(await facts(user.userId, 'in_app', 'marketing')).toMatchObject({ consent: 'GRANTED' });
    // OD-ENG-002-01: the in-app basis is an ACTIVE account; an unverified or closed one is told nothing
    for (const status of ['PENDING_VERIFICATION', 'CLOSED'] as const) {
      const other = await userAt(h(), status);
      expect(await facts(other.userId, 'in_app', 'service_updates'), status).toMatchObject({
        consent: 'NOT_GRANTED',
      });
    }
    // review m4: an ACTIVE account that cannot read notifications (no homeowner role) is never told
    const noReader = await userAt(h(), 'ACTIVE');
    await db().transaction((tx) =>
      tx.query('UPDATE identity.role_assignments SET revoked_at = now() WHERE user_id = $1', [
        noReader.userId,
      ]),
    );
    expect(await facts(noReader.userId, 'in_app', 'service_updates')).toMatchObject({
      consent: 'UNDECIDED',
    });
    // FIX-ENG-007 H-4 item 2: a marketing consent is never GRANTED on in_app without the read
    // permission, nor on any channel for an account that is not ACTIVE
    const marketer = await userAt(h(), 'ACTIVE');
    valueOf(
      await h().run((tx) =>
        h().app.commands.grantConsent(tx, { actor: as(marketer.userId), consentType: 'marketing' }),
      ),
    );
    expect(await facts(marketer.userId, 'in_app', 'marketing')).toMatchObject({
      consent: 'GRANTED',
    });
    await db().transaction((tx) =>
      tx.query('UPDATE identity.role_assignments SET revoked_at = now() WHERE user_id = $1', [
        marketer.userId,
      ]),
    );
    expect(await facts(marketer.userId, 'in_app', 'marketing')).toMatchObject({
      consent: 'UNDECIDED',
    });
    expect(await facts(marketer.userId, 'email', 'marketing')).toMatchObject({
      consent: 'GRANTED',
    });
    await db().transaction((tx) =>
      tx.query("UPDATE identity.users SET status = 'SUSPENDED' WHERE id = $1", [marketer.userId]),
    );
    expect(await facts(marketer.userId, 'email', 'marketing')).toMatchObject({
      consent: 'NOT_GRANTED',
    });
    expect(
      await facts('00000000-0000-4000-8000-0000000000aa', 'in_app', 'service_updates'),
    ).toEqual({
      userId: '00000000-0000-4000-8000-0000000000aa',
      channel: 'in_app',
      topic: 'service_updates',
      consent: 'NOT_GRANTED',
      preference: 'NOT_SET',
    });
  });

  test('FIX-ENG-007 H-4: RecordMarketingOptOut switches marketing off on every channel, once, for the forward job alone', async () => {
    const user = await userAt(h(), 'ACTIVE');
    const actor = {
      type: 'system' as const,
      id: systemActorId('engagement.marketing-opt-out-forward'),
    };
    const set = (channel: string, topic: string, enabled: boolean) =>
      h().run((tx) =>
        h().app.commands.updateCommunicationPreference(tx, {
          actor: as(user.userId),
          channel,
          topic,
          body: { enabled },
        }),
      );
    const optOut = (occurredAt: Date, by: unknown = actor, userId: string = user.userId) =>
      h().run((tx) =>
        h().app.commands.recordMarketingOptOut(tx, {
          actor: by,
          userId,
          operationId: randomUUID(),
          occurredAt,
        }),
      );
    valueOf(
      await h().run((tx) =>
        h().app.commands.grantConsent(tx, { actor: as(user.userId), consentType: 'marketing' }),
      ),
    );
    valueOf(await set('email', 'marketing', true));
    valueOf(await set('in_app', 'marketing', true));
    valueOf(await set('in_app', 'service_updates', true));

    // only the forward job: a user, another registered system actor and the anonymous actor are
    // refused before any statement
    for (const other of [
      as(user.userId),
      { type: 'system', id: systemActorId('engagement.send-notification') },
      { type: 'system', id: systemActorId('engagement.unsubscribe-link') },
      { type: 'anonymous' },
      null,
    ]) {
      const refused = await optOut(new Date(), other);
      expect(refused.ok).toBe(false);
      expect(!refused.ok && refused.error).toBeInstanceOf(TypeError);
      expect(refused.tables).toEqual([]);
    }

    // an opt-out made BEFORE the person's latest choice changes nothing (a late call never undoes it)
    const early = valueOf(await optOut(new Date(Date.now() - 3_600_000)));
    expect(early.outcome).toBe('unchanged');
    expect(early.data.disabled_preferences).toEqual([]);

    const done = await optOut(new Date(Date.now() + 1_000));
    expect(valueOf(done).outcome).toBe('changed');
    expect(valueOf(done).data).toEqual({
      user_id: user.userId,
      disabled_preferences: [
        { channel: 'email', topic: 'marketing' },
        { channel: 'in_app', topic: 'marketing' },
      ],
    });
    expect(done.tables).toEqual([
      'identity.communication_preferences',
      'platform.audit_events',
      'platform.outbox_events',
    ]);
    t1();
    // marketing is off on every channel; the service topic and the consent record are untouched
    expect((await h().app.queries.getCommunicationPreferences(user.userId)).preferences).toEqual([
      { channel: 'email', topic: 'marketing', enabled: false },
      { channel: 'in_app', topic: 'marketing', enabled: false },
      { channel: 'in_app', topic: 'service_updates', enabled: true },
    ]);
    expect(await statusOf(user.userId, 'marketing')).toBe('GRANTED');
    const preferenceIds = await db().transaction(
      async (tx) =>
        (
          await tx.query<{ id: string }>(
            `SELECT id::text AS id FROM identity.communication_preferences
             WHERE user_id = $1 AND topic = 'marketing'`,
            [user.userId],
          )
        ).rows,
    );
    const events = (
      await Promise.all(preferenceIds.map((row) => readOutboxEvents(db(), { aggregateId: row.id })))
    )
      .flat()
      .map((event) => ({
        ...(event.payload_json as { channel: string; topic: string; enabled: boolean }),
        actor_id: event.actor_id,
      }))
      .filter((event) => !event.enabled)
      .sort((a, b) => a.channel.localeCompare(b.channel));
    expect(events.map((e) => [e.channel, e.topic, e.actor_id])).toEqual([
      ['email', 'marketing', actor.id],
      ['in_app', 'marketing', actor.id],
    ]);
    const audit = (await readAuditEvents(db(), { actorId: actor.id })).at(-1);
    expect(audit?.action).toBe('identity.communication_preference.marketing-opt-out');
    expect(audit?.resource_id).toBe(user.userId);

    // a replay, an unknown user and a later opt-in the person made are each left alone
    const replay = await optOut(new Date(Date.now() + 1_000));
    expect(valueOf(replay).outcome).toBe('unchanged');
    expect(replay.tables).toEqual([]);
    expect(valueOf(await optOut(new Date(), actor, randomUUID())).outcome).toBe('unchanged');
    valueOf(await set('email', 'marketing', true));
    expect(valueOf(await optOut(new Date(Date.now() - 60_000))).outcome).toBe('unchanged');
    expect(
      (await h().app.queries.getCommunicationPreferences(user.userId)).preferences.find(
        (p) => p.channel === 'email',
      )?.enabled,
    ).toBe(true);
  });
});
