import { ConfigError } from '@fixora/platform-config';
import { describe, expect, test } from 'vitest';

import { startApi } from './bootstrap.js';

describe('startApi', () => {
  test('refuses an incomplete configuration before opening anything, naming the keys and never a value', async () => {
    const controller = new AbortController();
    const source = {
      APP_ENV: 'development',
      NODE_ENV: 'test',
      SERVICE_NAME: 'fixora-api',
      SERVICE_VERSION: 'test',
      DATABASE_URL: ['postgres://fixture-user', 'fixture-secret@localhost:5432/fixture_db'].join(
        ':',
      ), // assembled so no credential URL is in the source
      PORT: '0',
      API_CORS_ALLOWED_ORIGINS: 'none',
      // API_BODY_LIMIT_BYTES and API_REQUEST_TIMEOUT_MS are missing
    };
    const error = await startApi({ source, signal: controller.signal }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConfigError);
    const text = JSON.stringify((error as ConfigError).findings);
    expect(text).toContain('API_BODY_LIMIT_BYTES');
    expect(text).toContain('API_REQUEST_TIMEOUT_MS');
    expect(text).not.toContain('fixture-secret');
  });
});
