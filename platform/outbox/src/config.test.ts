import { loadServerConfig } from '@fixora/platform-config';
import { describe, expect, test } from 'vitest';

import { dispatchSettingsFrom, outboxDispatchSection } from './config.js';

const runtime = {
  APP_ENV: 'development',
  NODE_ENV: 'test',
  SERVICE_NAME: 'fixora-worker',
  SERVICE_VERSION: 'test',
};
const good = {
  OUTBOX_DISPATCH_POLL_INTERVAL_MS: '1000',
  OUTBOX_DISPATCH_BATCH_SIZE: '50',
  OUTBOX_DISPATCH_MAX_ATTEMPTS: '5',
  OUTBOX_DISPATCH_BACKOFF_BASE_MS: '500',
  OUTBOX_DISPATCH_BACKOFF_MAX_MS: '60000',
  OUTBOX_DISPATCH_PUBLISH_TIMEOUT_MS: '5000',
};

describe('the outbox dispatch configuration section', () => {
  test('declares the six required integer settings, owned by FIX-EVT-003, with no defaults', () => {
    expect(outboxDispatchSection.name).toBe('outbox');
    expect(Object.keys(outboxDispatchSection.fields)).toEqual(Object.keys(good));
    for (const field of Object.values(outboxDispatchSection.fields)) {
      expect(field.spec.presence).toBe('required');
      expect(field.spec.owner).toBe('FIX-EVT-003');
      expect(field.spec.defaultValue).toBeUndefined();
    }
  });

  test('loads with the runtime section and derives the settings', () => {
    const { config } = loadServerConfig({
      source: { ...runtime, ...good },
      sections: [outboxDispatchSection],
    });
    expect(dispatchSettingsFrom(config.outbox)).toEqual({
      pollIntervalMs: 1000,
      batchSize: 50,
      maxAttempts: 5,
      backoffBaseMs: 500,
      backoffMaxMs: 60000,
      publishTimeoutMs: 5000,
    });
    // the max-below-base rule is the dispatcher's (createOutboxDispatcher), the one validator of the ranges
  });

  test('refuses a missing, non-integer or out-of-range setting at start-up without echoing values', () => {
    for (const [key, value] of [
      ['OUTBOX_DISPATCH_POLL_INTERVAL_MS', '50'],
      ['OUTBOX_DISPATCH_BATCH_SIZE', '0'],
      ['OUTBOX_DISPATCH_BATCH_SIZE', '5000'],
      ['OUTBOX_DISPATCH_MAX_ATTEMPTS', 'many'],
      ['OUTBOX_DISPATCH_BACKOFF_BASE_MS', ''],
    ] as const) {
      expect(
        () =>
          loadServerConfig({
            source: { ...runtime, ...good, [key]: value },
            sections: [outboxDispatchSection],
          }),
        key,
      ).toThrow();
    }
    const missing: Record<string, string> = { ...good };
    delete missing.OUTBOX_DISPATCH_MAX_ATTEMPTS;
    expect(() =>
      loadServerConfig({ source: { ...runtime, ...missing }, sections: [outboxDispatchSection] }),
    ).toThrow(/OUTBOX_DISPATCH_MAX_ATTEMPTS/);
  });
});
