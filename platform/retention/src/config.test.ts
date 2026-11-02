import { ConfigError, loadServerConfig } from '@fixora/platform-config';
import { describe, expect, test } from 'vitest';

import { retentionExpirySection, retentionExpirySettingsFrom } from './config.js';
import { MAX_RETENTION_BATCH_SIZE } from './operation.js';

/** FIX-DATA-007 AC-03 (package half): the `retention_expiry` section and its cross-field rule (D10). */

const runtime = {
  APP_ENV: 'development',
  NODE_ENV: 'test',
  SERVICE_NAME: 'fixora-worker',
  SERVICE_VERSION: 'test',
};
const good = {
  RETENTION_EXPIRY_INTERVAL_MS: '3600000',
  RETENTION_EXPIRY_BATCH_SIZE: '500',
  RETENTION_EXPIRY_MAX_BATCHES_PER_RUN: '100',
  RETENTION_EXPIRY_RUN_BOUND_MS: '600000',
};
const load = (source: Record<string, string | undefined>) =>
  loadServerConfig({ source: { ...runtime, ...source }, sections: [retentionExpirySection] });

const findingsOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    if (error instanceof ConfigError) return error;
    throw error;
  }
  throw new Error('expected a ConfigError');
};

describe('the retention_expiry configuration section', () => {
  test('declares the four required integer settings, owned by FIX-DATA-007, with no defaults', () => {
    expect(retentionExpirySection.name).toBe('retention_expiry');
    expect(Object.keys(retentionExpirySection.fields)).toEqual(Object.keys(good));
    for (const field of Object.values(retentionExpirySection.fields)) {
      expect(field.spec.presence).toBe('required');
      expect(field.spec.owner).toBe('FIX-DATA-007');
      expect(field.spec.defaultValue).toBeUndefined();
      expect(field.spec.secret).toBe(false);
    }
  });

  test("the batch size bound is the operations' limit: the largest batch an operation accepts loads, one more is refused", () => {
    expect(MAX_RETENTION_BATCH_SIZE).toBe(10_000);
    const { config } = load({
      ...good,
      RETENTION_EXPIRY_BATCH_SIZE: String(MAX_RETENTION_BATCH_SIZE),
    });
    expect(retentionExpirySettingsFrom(config.retention_expiry).batchSize).toBe(
      MAX_RETENTION_BATCH_SIZE,
    );
    const error = findingsOf(() =>
      load({ ...good, RETENTION_EXPIRY_BATCH_SIZE: String(MAX_RETENTION_BATCH_SIZE + 1) }),
    );
    expect(error.findings.map((finding) => finding.key)).toEqual(['RETENTION_EXPIRY_BATCH_SIZE']);
  });

  test('loads and derives the settings', () => {
    const { config } = load(good);
    expect(retentionExpirySettingsFrom(config.retention_expiry)).toEqual({
      intervalMs: 3_600_000,
      batchSize: 500,
      maxBatchesPerRun: 100,
      runBoundMs: 600_000,
    });
  });

  test.each([
    ['RETENTION_EXPIRY_INTERVAL_MS', undefined, 'CONFIG_MISSING'],
    ['RETENTION_EXPIRY_INTERVAL_MS', 'hourly', 'CONFIG_INVALID'],
    ['RETENTION_EXPIRY_INTERVAL_MS', '59999', 'CONFIG_INVALID'],
    ['RETENTION_EXPIRY_INTERVAL_MS', '86400001', 'CONFIG_INVALID'], // more than one day
    ['RETENTION_EXPIRY_BATCH_SIZE', undefined, 'CONFIG_MISSING'],
    ['RETENTION_EXPIRY_BATCH_SIZE', '0', 'CONFIG_INVALID'],
    ['RETENTION_EXPIRY_BATCH_SIZE', '10001', 'CONFIG_INVALID'],
    ['RETENTION_EXPIRY_BATCH_SIZE', '2.5', 'CONFIG_INVALID'],
    ['RETENTION_EXPIRY_MAX_BATCHES_PER_RUN', '', 'CONFIG_MISSING'],
    ['RETENTION_EXPIRY_MAX_BATCHES_PER_RUN', '0', 'CONFIG_INVALID'],
    ['RETENTION_EXPIRY_MAX_BATCHES_PER_RUN', '100001', 'CONFIG_INVALID'],
    ['RETENTION_EXPIRY_RUN_BOUND_MS', undefined, 'CONFIG_MISSING'],
    ['RETENTION_EXPIRY_RUN_BOUND_MS', '999', 'CONFIG_INVALID'],
    ['RETENTION_EXPIRY_RUN_BOUND_MS', 'ten minutes', 'CONFIG_INVALID'],
  ])('%s = %s is refused (%s) without echoing the value', (key, value, code) => {
    const error = findingsOf(() => load({ ...good, [key]: value }));
    expect(error.findings).toEqual([
      expect.objectContaining({ code, section: 'retention_expiry', key, owner: 'FIX-DATA-007' }),
    ]);
    // a one-digit value would match the bounds the message states; the longer ones prove it
    if (value !== undefined && value.length > 2) expect(error.message).not.toContain(value);
  });

  test.each([
    ['equal to', '3600000'],
    ['longer than', '3600001'],
  ])(
    'a run bound %s the interval is refused with a finding naming the key, never a value',
    (_name, bound) => {
      const { config } = load({ ...good, RETENTION_EXPIRY_RUN_BOUND_MS: bound });
      const error = findingsOf(() => retentionExpirySettingsFrom(config.retention_expiry));
      expect(error.findings).toEqual([
        {
          code: 'CONFIG_INVALID',
          section: 'retention_expiry',
          key: 'RETENTION_EXPIRY_RUN_BOUND_MS',
          message: 'must be shorter than RETENTION_EXPIRY_INTERVAL_MS',
          owner: 'FIX-DATA-007',
        },
      ]);
      expect(error.message).not.toContain(bound);
    },
  );
});
