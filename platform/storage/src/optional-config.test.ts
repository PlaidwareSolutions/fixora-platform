import { ConfigError, loadServerConfig } from '@fixora/platform-config';
import { describe, expect, test } from 'vitest';

import { createR2ObjectStore } from './r2.js';
import { optionalStorageSection, optionalStorageSettingsFrom, storageSection } from './index.js';

const ACCOUNT = '0123456789abcdef0123456789abcdef';
const base = {
  APP_ENV: 'development',
  NODE_ENV: 'test',
  SERVICE_NAME: 'fixora-api',
  SERVICE_VERSION: 'test',
};
const full = {
  ...base,
  R2_ACCOUNT_ID: ACCOUNT,
  R2_BUCKET: 'fixora-development-private',
  R2_ACCESS_KEY: 'fixture-access-key-value',
  R2_SECRET_KEY: 'fixture-secret-key-value',
  STORAGE_SIGNED_URL_TTL_SECONDS: '900',
};
const without = (source: Record<string, string>, ...keys: string[]): Record<string, string> =>
  Object.fromEntries(Object.entries(source).filter(([key]) => !keys.includes(key)));
const load = (source: Record<string, string | undefined>) =>
  optionalStorageSettingsFrom(
    loadServerConfig({ source, sections: [optionalStorageSection] }).config.storage,
  );
const refusal = (source: Record<string, string | undefined>): ConfigError => {
  try {
    load(source);
  } catch (error) {
    if (error instanceof ConfigError) return error;
    throw error;
  }
  throw new Error('expected a ConfigError');
};

describe('FIX-VS-002 Part 2: the optional storage section', () => {
  test('declares the same five keys, validators and secrecy as the required section, all optional', () => {
    expect(Object.keys(optionalStorageSection.fields)).toEqual(Object.keys(storageSection.fields));
    for (const [key, f] of Object.entries(optionalStorageSection.fields)) {
      const required = storageSection.fields[key as keyof typeof storageSection.fields];
      expect(f.spec.presence, key).toBe('optional');
      expect(f.spec.secret, key).toBe(required.spec.secret);
      expect(f.spec.expected, key).toBe(required.spec.expected);
    }
  });

  test('absent: all five keys missing yields no settings, so no store is composed', () => {
    expect(load(base)).toBeUndefined();
  });

  test('valid: all five keys give the adapter settings, the two credentials kept redacted', () => {
    const settings = load(full);
    if (settings === undefined) throw new Error('expected settings');
    expect(settings.bucket).toBe('fixora-development-private');
    expect(settings.accountId).toBe(ACCOUNT);
    expect(settings.signedUrlTtlSeconds).toBe(900);
    expect(settings.accessKeyId.reveal()).toBe('fixture-access-key-value');
    expect(JSON.stringify(settings)).not.toContain('fixture-secret-key-value');
    expect(String(settings.secretAccessKey)).not.toContain('fixture-secret-key-value');
    // the settings build the real adapter, which signs without any network call
    const store = createR2ObjectStore({ settings });
    expect(store.bucket).toBe('fixora-development-private');
  });

  test('partial: a missing key is refused by name, never by value, even when the others are valid', () => {
    const partial = without(full, 'R2_SECRET_KEY', 'STORAGE_SIGNED_URL_TTL_SECONDS');
    const error = refusal(partial);
    expect(error.findings.map((f) => `${f.code} ${f.key}`).sort()).toEqual([
      'CONFIG_MISSING R2_SECRET_KEY',
      'CONFIG_MISSING STORAGE_SIGNED_URL_TTL_SECONDS',
    ]);
    const text = JSON.stringify(error.findings) + error.message;
    for (const value of [ACCOUNT, 'fixture-access-key-value', 'fixora-development-private']) {
      expect(text).not.toContain(value);
    }
  });

  test('a lone credential is refused as partial', () => {
    const error = refusal({ ...base, R2_SECRET_KEY: 'fixture-secret-key-value' });
    expect(error.findings.map((f) => f.key).sort()).toEqual([
      'R2_ACCESS_KEY',
      'R2_ACCOUNT_ID',
      'R2_BUCKET',
      'STORAGE_SIGNED_URL_TTL_SECONDS',
    ]);
  });

  test.each([
    ['R2_ACCOUNT_ID', 'not-an-account-id'],
    ['R2_BUCKET', 'Bad_Bucket'],
    ['STORAGE_SIGNED_URL_TTL_SECONDS', '-17'],
    ['STORAGE_SIGNED_URL_TTL_SECONDS', '604801'],
    ['STORAGE_SIGNED_URL_TTL_SECONDS', 'fifteen'],
  ])('malformed: %s=%s is refused naming the key, never the value', (key, value) => {
    const error = refusal({ ...full, [key]: value });
    expect(error.findings.map((f) => f.key)).toEqual([key]);
    expect(JSON.stringify(error.findings) + error.message).not.toContain(value);
  });
});
