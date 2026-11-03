import { createStaticWaitlistConsent } from '@fixora/domain-home-intelligence/application';
import type { Database } from '@fixora/platform-database';
import { NOOP_TELEMETRY, createLogger, createMemorySink } from '@fixora/platform-observability';
import { describe, expect, test } from 'vitest';

import {
  composeHomeIntelligence,
  homeIntelligenceApplicationOptions,
} from './home-intelligence.js';
import { createWaitlistConsentAdapter } from './waitlist-consent.js';

/**
 * FIX-HOME-002 decisions D1 and D11 and FIX-HOME-006 D8: the production composition passes the
 * application nothing but the database, the logger, the telemetry and the waitlist-consent port
 * (never the test-only fixed clock or system-actor override), and composes eighteen commands and
 * ten queries.
 */
const logger = createLogger({
  identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
  sink: createMemorySink(),
});
const database = {
  transaction: () => Promise.reject(new Error('no transaction in this unit test')),
} as unknown as Database;
const waitlistConsent = createStaticWaitlistConsent();

describe('composeHomeIntelligence', () => {
  test('the application options are exactly database, logger, telemetry and the consent port', () => {
    const deps = { database, logger, telemetry: NOOP_TELEMETRY, waitlistConsent };
    const options = homeIntelligenceApplicationOptions({
      ...deps,
      clock: () => new Date(0),
      systemActors: {},
    } as typeof deps);
    expect(Object.keys(options).sort()).toEqual([
      'database',
      'logger',
      'telemetry',
      'waitlistConsent',
    ]);
    expect(options.waitlistConsent).toBe(waitlistConsent);
  });

  test('composes the Wave 1 commands and queries, and refuses missing dependencies', () => {
    const application = composeHomeIntelligence({
      database,
      logger,
      telemetry: NOOP_TELEMETRY,
      waitlistConsent,
    });
    expect(Object.keys(application.commands)).toHaveLength(18);
    expect(Object.keys(application.queries)).toHaveLength(10);
    expect(() => composeHomeIntelligence(undefined as never)).toThrow(TypeError);
  });
});

describe('the waitlist-consent adapter (FIX-HOME-006 D8)', () => {
  const view = (status: string | undefined) => ({
    getEffectiveConsent: (userId: string) =>
      Promise.resolve({
        userId,
        consents:
          status === undefined
            ? [{ consentType: 'marketing', scope: 'homeowner_account', status: 'GRANTED' }]
            : [
                { consentType: 'marketing', scope: 'homeowner_account', status: 'GRANTED' },
                { consentType: 'waitlist', scope: 'homeowner_account', status },
              ],
      }),
  });
  const user = '0b8c0b1e-6c2a-4c55-9a43-5f1f8b0a8a11';

  test('maps the waitlist row only: granted, withdrawn and not granted', async () => {
    await expect(
      createWaitlistConsentAdapter(view('GRANTED')).readWaitlistConsent(user),
    ).resolves.toBe('GRANTED');
    await expect(
      createWaitlistConsentAdapter(view('WITHDRAWN')).readWaitlistConsent(user),
    ).resolves.toBe('NOT_GRANTED');
    await expect(
      createWaitlistConsentAdapter(view('NOT_GRANTED')).readWaitlistConsent(user),
    ).resolves.toBe('NOT_GRANTED');
  });

  test('an unknown answer rejects (fail closed): no waitlist row, an unknown status, a failed read', async () => {
    await expect(
      createWaitlistConsentAdapter(view(undefined)).readWaitlistConsent(user),
    ).rejects.toThrow();
    await expect(
      createWaitlistConsentAdapter(view('PENDING')).readWaitlistConsent(user),
    ).rejects.toThrow();
    await expect(
      createWaitlistConsentAdapter({
        getEffectiveConsent: () => Promise.reject(new Error('down')),
      }).readWaitlistConsent(user),
    ).rejects.toThrow('down');
  });
});
