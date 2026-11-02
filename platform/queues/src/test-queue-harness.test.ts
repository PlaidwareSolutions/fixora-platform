import { SecretValue } from '@fixora/platform-config';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { describe, expect, test } from 'vitest';

import { createQueueConnection } from './queue-connection.js';
import { createTestQueueHarness } from './test-queue-harness.js';

const logger = createLogger({
  identity: { service_name: 'fixora-worker', service_version: 'test', environment: 'development' },
  sink: createMemorySink(),
});
// lazyConnect: nothing below reaches a server
const connection = createQueueConnection({
  config: { REDIS_URL: new SecretValue('redis://127.0.0.1:1') },
  logger,
});

describe('createTestQueueHarness (test-only)', () => {
  test('puts everything under the run-specific queue prefix', () => {
    const harness = createTestQueueHarness({
      connection,
      environment: 'development',
      logger,
      run: 'wave1-0a1b2c3d',
    });
    expect(harness.prefix).toBe('fixora:development:queue:wave1-0a1b2c3d');
  });

  test('refuses a run that is not one key segment, a connection or a logger that is not one', () => {
    const base = { connection, environment: 'development' as const, logger, run: 'ok-run' };
    expect(() => createTestQueueHarness({ ...base, run: 'has:colon' })).toThrow(TypeError);
    expect(() => createTestQueueHarness({ ...base, run: '' })).toThrow(TypeError);
    expect(() => createTestQueueHarness({ ...base, connection: {} as never })).toThrow(TypeError);
    expect(() => createTestQueueHarness({ ...base, logger: {} as never })).toThrow(TypeError);
    expect(() => createTestQueueHarness({ ...base, environment: 'nowhere' as never })).toThrow(
      TypeError,
    );
  });

  test('refuses a queue outside the approved four before touching Redis', async () => {
    const harness = createTestQueueHarness({
      connection,
      environment: 'development',
      logger,
      run: 'wave1-refusal',
    });
    await expect(harness.takeNext('elsewhere' as never)).rejects.toThrow(TypeError);
    await expect(harness.counts('elsewhere' as never)).rejects.toThrow(TypeError);
  });
});
