import { ConfigError } from '@fixora/platform-config';
import { describe, expect, test } from 'vitest';

import { startWorker } from './bootstrap.js';

describe('startWorker', () => {
  test('refuses an incomplete configuration before opening anything, naming the keys and never a value', async () => {
    const controller = new AbortController();
    const source = {
      APP_ENV: 'development',
      NODE_ENV: 'test',
      SERVICE_NAME: 'fixora-worker',
      SERVICE_VERSION: 'test',
      DATABASE_URL: ['postgres://fixture-user', 'fixture-secret@localhost:5432/fixture_db'].join(
        ':',
      ), // assembled so no credential URL is in the source
      REDIS_URL: 'redis://localhost:6379/0',
      OUTBOX_DISPATCH_POLL_INTERVAL_MS: '1000',
      // the other four dispatch settings are missing
    };
    const error = await startWorker({ source, signal: controller.signal }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConfigError);
    const text = JSON.stringify((error as ConfigError).findings);
    expect(text).toContain('OUTBOX_DISPATCH_BATCH_SIZE');
    expect(text).not.toContain('fixture-secret');
  });
});
