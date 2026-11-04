import { describe, expect, test } from 'vitest';

import { createEventJobWorker, eventJobBackoffMs } from './event-worker.js';

const SETTINGS = {
  concurrency: 4,
  maxAttempts: 8,
  backoffBaseMs: 1000,
  backoffMaxMs: 60_000,
  jobTimeoutMs: 30_000,
  jobRetentionMs: 86_400_000,
};

describe('the event job worker (FIX-ID-004 D8)', () => {
  test('the back-off doubles from the base and stops at the maximum', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8].map((attempt) => eventJobBackoffMs(SETTINGS, attempt))).toEqual(
      [1000, 2000, 4000, 8000, 16_000, 32_000, 60_000, 60_000],
    );
    expect(eventJobBackoffMs(SETTINGS, 1_000)).toBe(60_000);
  });

  test('construction refuses a bad connection, logger, callback or setting before opening anything', () => {
    const logger = { warn: () => undefined } as never;
    const connection = { close: () => Promise.resolve(), client: {} } as never;
    const base = {
      connection,
      environment: 'development' as const,
      logger,
      settings: SETTINGS,
      process: () => Promise.resolve(),
      onExhausted: () => Promise.resolve(),
    };
    expect(() => createEventJobWorker({ ...base, connection: {} as never })).toThrow(TypeError);
    expect(() => createEventJobWorker({ ...base, logger: {} as never })).toThrow(TypeError);
    expect(() => createEventJobWorker({ ...base, process: undefined as never })).toThrow(TypeError);
    for (const bad of [
      { ...SETTINGS, concurrency: 0 },
      { ...SETTINGS, maxAttempts: 1.5 },
      { ...SETTINGS, backoffMaxMs: 500 },
    ]) {
      expect(() => createEventJobWorker({ ...base, settings: bad })).toThrow(TypeError);
    }
    expect(() => createEventJobWorker({ ...base, queue: 'other' as never })).toThrow(TypeError);
    for (const bad of [0, -1, 1.5, Number.NaN]) {
      expect(() => createEventJobWorker({ ...base, stalledIntervalMs: bad })).toThrow(TypeError);
    }
  });
});
