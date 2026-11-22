import { ConfigError, loadServerConfig } from '@fixora/platform-config';
import { describe, expect, test } from 'vitest';

import {
  privacyExportSection,
  privacyExportSettingsFrom,
  privacyExportWithoutStorage,
} from './index.js';

const base = {
  APP_ENV: 'development',
  NODE_ENV: 'test',
  SERVICE_NAME: 'fixora-api',
  SERVICE_VERSION: 'test',
};
const full = {
  PRIVACY_EXPORT_FAIL_AFTER_MS: '2592000000',
  PRIVACY_EXPORT_READY_WINDOW_MS: '604800000',
  PRIVACY_EXPORT_DOWNLOAD_LINK_SECONDS: '300',
  PRIVACY_EXPORT_STORAGE_TIMEOUT_MS: '10000',
};
const load = (extra: Record<string, string>) =>
  loadServerConfig({ source: { ...base, ...extra }, sections: [privacyExportSection] }).config
    .privacy_export;

describe('privacyExportSection (FIX-ID-006 Part C activation)', () => {
  test('all four keys give the runtime settings', () => {
    expect(privacyExportSettingsFrom(load(full))).toEqual({
      failAfterMs: 2_592_000_000,
      readyWindowMs: 604_800_000,
      downloadLinkSeconds: 300,
      storageTimeoutMs: 10_000,
    });
  });

  test('no key gives no settings: the export stays not composed', () => {
    expect(privacyExportSettingsFrom(load({}))).toBeUndefined();
  });

  test('a partial set is refused, one finding per absent key, naming keys only', () => {
    for (const absent of Object.keys(full)) {
      const partial = Object.fromEntries(Object.entries(full).filter(([key]) => key !== absent));
      let error: unknown;
      try {
        privacyExportSettingsFrom(load(partial));
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(ConfigError);
      expect((error as ConfigError).findings.map((f) => [f.code, f.section, f.key])).toEqual([
        ['CONFIG_MISSING', 'privacy_export', absent],
      ]);
    }
  });

  test('the bounds hold: a download link above 600 seconds and a zero timeout are refused at load', () => {
    for (const [key, value] of [
      ['PRIVACY_EXPORT_DOWNLOAD_LINK_SECONDS', '601'],
      ['PRIVACY_EXPORT_DOWNLOAD_LINK_SECONDS', '0'],
      ['PRIVACY_EXPORT_STORAGE_TIMEOUT_MS', '0'],
      ['PRIVACY_EXPORT_FAIL_AFTER_MS', '1'],
      ['PRIVACY_EXPORT_READY_WINDOW_MS', 'seven days'],
    ] as const) {
      let error: unknown;
      try {
        load({ ...full, [key]: value });
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(ConfigError);
      expect((error as ConfigError).findings.map((f) => f.key)).toEqual([key]);
    }
  });

  test('the export keys without a store name the storage section, never a value', () => {
    const error = privacyExportWithoutStorage();
    expect(error.findings.map((f) => [f.code, f.section, f.key])).toEqual([
      ['CONFIG_MISSING', 'storage', 'R2_BUCKET'],
    ]);
  });
});
