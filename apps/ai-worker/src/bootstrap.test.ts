import { ConfigError } from '@fixora/platform-config';
import { createMemorySink } from '@fixora/platform-observability';
import { describe, expect, test } from 'vitest';

import { startAiWorker } from './bootstrap.js';

describe('startAiWorker', () => {
  test('refuses an incomplete configuration before opening anything, naming the keys and never a value', async () => {
    const controller = new AbortController();
    const sink = createMemorySink();
    const source = {
      APP_ENV: 'development',
      NODE_ENV: 'test',
      SERVICE_NAME: 'fixora-ai-worker',
      // SERVICE_VERSION and REDIS_URL are missing
      DATABASE_URL: ['postgres://fixture-user', 'fixture-secret@localhost:5432/fixture_db'].join(
        ':',
      ), // assembled so no credential URL is in the source
    };
    const error = await startAiWorker({ source, signal: controller.signal, sink }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ConfigError);
    const text = JSON.stringify((error as ConfigError).findings);
    expect(text).toContain('SERVICE_VERSION');
    expect(text).toContain('REDIS_URL');
    expect(text).not.toContain('fixture-secret');
    expect(sink.records).toEqual([]); // no logger, database or Redis was created
  });

  test('refuses a malformed secret without echoing it', async () => {
    const controller = new AbortController();
    const source = {
      APP_ENV: 'development',
      NODE_ENV: 'test',
      SERVICE_NAME: 'fixora-ai-worker',
      SERVICE_VERSION: 'test',
      DATABASE_URL: ['mysql://fixture-user', 'fixture-secret@localhost:3306/fixture_db'].join(':'),
      REDIS_URL: 'redis://localhost:6379/0',
    };
    const error = await startAiWorker({ source, signal: controller.signal }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ConfigError);
    const text = JSON.stringify((error as ConfigError).findings);
    expect(text).toContain('DATABASE_URL');
    expect(text).not.toContain('fixture-secret');
  });

  test('a start-up failure logs no stop line and keeps its own error', async () => {
    const controller = new AbortController();
    const sink = createMemorySink();
    const source = {
      APP_ENV: 'development',
      NODE_ENV: 'test',
      SERVICE_NAME: 'fixora-ai-worker',
      SERVICE_VERSION: 'test',
      // nothing listens on port 1, so the schema assertion fails at once with a refused connection
      DATABASE_URL: ['postgres://fixture-user', 'fixture-secret@127.0.0.1:1/fixture_db'].join(':'),
      REDIS_URL: 'redis://127.0.0.1:1/0',
    };
    const error = await startAiWorker({ source, signal: controller.signal, sink }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(ConfigError);
    const messages = sink.records.map((r) => r.message);
    expect(messages).not.toContain(
      'fixora-ai-worker started (placeholder: no AI or media processing)',
    );
    expect(messages).not.toContain('fixora-ai-worker stopped');
    expect(JSON.stringify(sink.records)).not.toContain('fixture-secret');
  });
});
