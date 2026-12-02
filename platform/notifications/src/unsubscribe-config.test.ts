import { ConfigError, SecretValue } from '@fixora/platform-config';
import { describe, expect, test } from 'vitest';

import {
  type EngagementUnsubscribeConfig,
  engagementUnsubscribeSection,
  unsubscribeLinkSettingsFrom,
} from './unsubscribe-config.js';

/** FIX-ENG-007 plan D-10: nothing has a default; the keys stay sealed; addresses are plain https. */
const EMPTY: EngagementUnsubscribeConfig = {
  ENGAGEMENT_UNSUBSCRIBE_SIGNING_KEYS: undefined,
  ENGAGEMENT_UNSUBSCRIBE_LINK_LIFETIME: undefined,
  ENGAGEMENT_UNSUBSCRIBE_BASE_URL: undefined,
  ENGAGEMENT_UNSUBSCRIBE_POST_URL: undefined,
};
const NEEDLE = 'a1:TkVFRExFLXNpZ25pbmcta2V5LW5ldmVyLWxvZ2dlZC0wMDAwMDA=';

describe('the engagement_unsubscribe section', () => {
  test('no key has a default, and the signing keys are a secret', () => {
    for (const [key, f] of Object.entries(engagementUnsubscribeSection.fields)) {
      expect(f.spec.presence, key).toBe('optional');
    }
    expect(
      engagementUnsubscribeSection.fields.ENGAGEMENT_UNSUBSCRIBE_SIGNING_KEYS.spec.secret,
    ).toBe(true);
    const lifetime = engagementUnsubscribeSection.fields.ENGAGEMENT_UNSUBSCRIBE_LINK_LIFETIME.spec;
    expect(lifetime.parse('2592000').ok).toBe(true);
    expect(lifetime.parse('0').ok).toBe(false);
    expect(lifetime.parse('63072001').ok).toBe(false);
    expect(lifetime.parse('30d').ok).toBe(false);
  });

  test('without a sealed key nothing is composed; with one, absent settings stay null', () => {
    expect(unsubscribeLinkSettingsFrom(EMPTY)).toBeUndefined();
    expect(
      unsubscribeLinkSettingsFrom({ ...EMPTY, ENGAGEMENT_UNSUBSCRIBE_LINK_LIFETIME: 3600 }),
    ).toBeUndefined();
    const keys = new SecretValue(NEEDLE);
    const settings = unsubscribeLinkSettingsFrom({
      ...EMPTY,
      ENGAGEMENT_UNSUBSCRIBE_SIGNING_KEYS: keys,
    });
    expect(settings).toEqual({
      signingKeys: keys,
      lifetimeSeconds: null,
      baseUrl: null,
      postUrl: null,
    });
    expect(JSON.stringify(settings)).not.toContain('TkVFRExF');
    expect(
      unsubscribeLinkSettingsFrom({
        ENGAGEMENT_UNSUBSCRIBE_SIGNING_KEYS: keys,
        ENGAGEMENT_UNSUBSCRIBE_LINK_LIFETIME: 3600,
        ENGAGEMENT_UNSUBSCRIBE_BASE_URL: 'https://app.fixora.example/unsubscribe',
        ENGAGEMENT_UNSUBSCRIBE_POST_URL:
          'https://api.fixora.example/api/v1/engagement/unsubscribe/one-click',
      }),
    ).toMatchObject({
      lifetimeSeconds: 3600,
      baseUrl: 'https://app.fixora.example/unsubscribe',
      postUrl: 'https://api.fixora.example/api/v1/engagement/unsubscribe/one-click',
    });
  });

  test('an address that is not plain https is refused by key, never by value', () => {
    for (const bad of [
      'http://app.fixora.example/unsubscribe',
      'app.fixora.example/unsubscribe',
      'https://app.fixora.example/unsubscribe?token=x',
      'https://app.fixora.example/unsubscribe#x',
      'https://app.fixora.example/a,b',
      'https://app.fixora.example/<x>',
    ]) {
      for (const key of [
        'ENGAGEMENT_UNSUBSCRIBE_BASE_URL',
        'ENGAGEMENT_UNSUBSCRIBE_POST_URL',
      ] as const) {
        let error: unknown;
        try {
          unsubscribeLinkSettingsFrom({ ...EMPTY, [key]: bad });
        } catch (thrown) {
          error = thrown;
        }
        expect(error, bad).toBeInstanceOf(ConfigError);
        const found = (error as ConfigError).findings;
        expect(found.map((f) => `${f.code} ${f.key}`)).toEqual([`CONFIG_INVALID ${key}`]);
        expect(JSON.stringify(found)).not.toContain('fixora.example');
      }
    }
  });
});
