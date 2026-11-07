import { ConfigError, loadServerConfig } from '@fixora/platform-config';
import { describe, expect, test } from 'vitest';

import {
  organizationInvitationSettingsFrom,
  organizationInvitationsSection,
} from './event-consumer-config.js';

/**
 * FIX-ID-007 AC-06 (OD-W3-08): the invitation settings of the worker have no default and no value in
 * code. With none set the worker composes no expiry job; a partial set, or a run bound not shorter
 * than the interval, is a configuration error that names the key.
 */
const RUNTIME = {
  APP_ENV: 'development',
  NODE_ENV: 'development',
  SERVICE_NAME: 'fixora-worker',
  SERVICE_VERSION: 'test',
};

const settingsOf = (source: Record<string, string>) =>
  organizationInvitationSettingsFrom(
    loadServerConfig({
      source: { ...RUNTIME, ...source },
      sections: [organizationInvitationsSection],
    }).config.organization_invitations,
  );

describe('FIX-ID-007 the organization invitation settings of the worker', () => {
  test('none set: no settings, so no lifetime in code and no expiry job', () => {
    expect(settingsOf({})).toBeUndefined();
    for (const field of Object.values(organizationInvitationsSection.fields)) {
      expect(field.spec.presence).toBe('optional');
      expect(field.spec.defaultValue).toBeUndefined();
    }
  });

  test('all three set: the lifetime and the cadence', () => {
    expect(
      settingsOf({
        ORGANIZATION_INVITATION_LIFETIME_MS: '3600000',
        ORGANIZATION_INVITATION_EXPIRY_INTERVAL_MS: '60000',
        ORGANIZATION_INVITATION_EXPIRY_RUN_BOUND_MS: '5000',
      }),
    ).toEqual({ lifetimeMs: 3_600_000, expiry: { intervalMs: 60_000, runBoundMs: 5_000 } });
  });

  test('a partial set, or a bound not shorter than the interval, is refused naming the key', () => {
    for (const source of [
      { ORGANIZATION_INVITATION_LIFETIME_MS: '3600000' },
      { ORGANIZATION_INVITATION_EXPIRY_INTERVAL_MS: '60000' },
      {
        ORGANIZATION_INVITATION_LIFETIME_MS: '3600000',
        ORGANIZATION_INVITATION_EXPIRY_INTERVAL_MS: '60000',
        ORGANIZATION_INVITATION_EXPIRY_RUN_BOUND_MS: '60000',
      },
    ]) {
      expect(() => settingsOf(source)).toThrow(ConfigError);
    }
  });
});
