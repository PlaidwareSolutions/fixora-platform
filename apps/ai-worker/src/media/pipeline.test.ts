import { createLogger, createMemorySink, createTelemetry } from '@fixora/platform-observability';
import { createMemoryExporter } from '@fixora/platform-observability/testing';
import { describe, expect, test } from 'vitest';

import { createFakeToolkit, createFakeWriter } from '../test-support/media-fakes.js';
import { MediaStepError, createMediaPipeline, isMediaStepError } from './pipeline.js';

const identity = {
  service_name: 'fixora-ai-worker',
  service_version: 'test',
  environment: 'development',
} as const;

describe('FIX-DIAG-006 media pipeline construction', () => {
  const base = () => ({
    database: { transaction: () => Promise.reject(new Error('unused')) },
    diagnosis: {} as never,
    store: {} as never,
    toolkit: createFakeToolkit(),
    writer: createFakeWriter({} as never),
    logger: createLogger({ identity, sink: createMemorySink() }),
    telemetry: createTelemetry({ identity, exporter: createMemoryExporter() }),
  });

  test('every operating setting is required and positive: there is no default (plan D-10)', () => {
    expect(() =>
      createMediaPipeline({ ...base(), settings: { stepTimeoutMs: 0, readLinkSeconds: 60 } }),
    ).toThrow(/stepTimeoutMs/);
    expect(() =>
      createMediaPipeline({ ...base(), settings: { stepTimeoutMs: 100, readLinkSeconds: 1.5 } }),
    ).toThrow(/readLinkSeconds/);
    expect(() =>
      createMediaPipeline({ ...base(), settings: { stepTimeoutMs: 100 } as never }),
    ).toThrow(/readLinkSeconds/);
    expect(
      createMediaPipeline({ ...base(), settings: { stepTimeoutMs: 100, readLinkSeconds: 60 } }),
    ).toBeDefined();
  });

  test('a step error carries the step and a stable code, and a fixed message that names no value', () => {
    const error = new MediaStepError(
      'TranscribeMedia',
      'AI_MEDIA_STEP_TIMEOUT',
      new Error('secret'),
    );
    expect(isMediaStepError(error)).toBe(true);
    expect(error.step).toBe('TranscribeMedia');
    expect(error.message).toBe('A media processing step failed.');
    expect(error.message).not.toContain('secret');
  });
});
