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
    expect(await h().app.queries.getCommunicationPreferences(user.userId)).toEqual({
      preferences: [
        { channel: 'email', topic: 'marketing', enabled: true },
        { channel: 'sms', topic: 'marketing', enabled: true },
      ],
    });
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
    // D11: a topic other than marketing is refused before any write
    const other = await h().run((tx) =>
      h().app.commands.updateCommunicationPreference(tx, {
        actor: as(user.userId),
        channel: 'email',
        topic: 'service_updates',
        body: { enabled: false },
      }),
    );
    expect(codeOf(other)).toBe('IDENTITY_REQUEST_INVALID');
  });
});
