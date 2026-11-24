import { ConfigError, loadServerConfig } from '@fixora/platform-config';
import { describe, expect, test } from 'vitest';

import {
  FULFILLMENT_JOB_SETTINGS,
  FULFILLMENT_RETRY_SETTINGS,
  MATCHING_SWITCHED_OFF,
  fulfillmentMatchingModeFrom,
  fulfillmentMatchingSection,
} from './fulfillment-config.js';

/**
 * FIX-FUL-009 decision D-2: automatic matching is a per-environment switch of `fixora-worker`, off
 * unless set to `true`, refused as `true` in production; the cadence and bounds of the jobs stay
 * engineering constants (FIX-FUL-004 H-11).
 */
const load = (source: Record<string, string>) =>
  loadServerConfig({ source, sections: [fulfillmentMatchingSection] }).config.fulfillment_matching;

describe('FULFILLMENT_MATCHING_ENABLED', () => {
  test('absent is off: the matching jobs are deferred with the truthful reason', () => {
    const base = {
      APP_ENV: 'development',
      NODE_ENV: 'test',
      SERVICE_NAME: 'fixora-worker',
      SERVICE_VERSION: 'test',
    };
    expect(fulfillmentMatchingModeFrom(load(base), 'development')).toEqual({
      wired: false,
      deferredReason: MATCHING_SWITCHED_OFF,
    });
    expect(
      fulfillmentMatchingModeFrom(
        load({ ...base, FULFILLMENT_MATCHING_ENABLED: 'false' }),
        'staging',
      ).wired,
    ).toBe(false);
  });

  test('true turns matching on in development and staging', () => {
    for (const environment of ['development', 'staging'] as const) {
      expect(
        fulfillmentMatchingModeFrom({ FULFILLMENT_MATCHING_ENABLED: true }, environment).wired,
      ).toBe(true);
    }
  });

  test('true in production is a configuration error naming the key, never a silent start', () => {
    let error: unknown;
    try {
      fulfillmentMatchingModeFrom({ FULFILLMENT_MATCHING_ENABLED: true }, 'production');
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as ConfigError).findings.map((f) => [f.section, f.key, f.code])).toEqual([
      ['fulfillment_matching', 'FULFILLMENT_MATCHING_ENABLED', 'CONFIG_INVALID'],
    ]);
    // off in production is fine
    expect(
      fulfillmentMatchingModeFrom({ FULFILLMENT_MATCHING_ENABLED: false }, 'production').wired,
    ).toBe(false);
  });

  test('anything but true or false is refused', () => {
    expect(() =>
      load({
        APP_ENV: 'development',
        NODE_ENV: 'test',
        SERVICE_NAME: 'fixora-worker',
        SERVICE_VERSION: 'test',
        FULFILLMENT_MATCHING_ENABLED: 'yes',
      }),
    ).toThrow(ConfigError);
  });

  test('the cadence and bounds stay the FIX-FUL-004 engineering constants', () => {
    expect(FULFILLMENT_JOB_SETTINGS).toEqual({
      intervalMs: 60_000,
      runBoundMs: 45_000,
      pageSize: 100,
    });
    expect(FULFILLMENT_RETRY_SETTINGS).toEqual({
      maxConsecutiveFailures: 3,
      backoffBaseMs: 60_000,
      backoffMaxMs: 900_000,
    });
  });
});
