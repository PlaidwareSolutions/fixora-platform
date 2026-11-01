import { describe, expect, test } from 'vitest';

import * as entry from './index.js';

describe('the entry point', () => {
  test('exposes exactly the public contract', () => {
    expect(Object.keys(entry).sort()).toEqual([
      'CORRELATION_HEADERS',
      'HEALTH_CHECK_STATUSES',
      'LOG_LEVELS',
      'MAX_IDENTIFIER_LENGTH',
      'NOOP_EXPORTER',
      'NOOP_TELEMETRY',
      'REDACTED',
      'RESERVED_LOG_KEYS',
      'TELEMETRY_UNITS',
      'configSummaryFields',
      'continueCorrelation',
      'correlationHeaders',
      'createJsonLineSink',
      'createLogExporter',
      'createLogger',
      'createMemorySink',
      'createRequestContext',
      'createStdoutSink',
      'createTelemetry',
      'defineCounter',
      'defineGauge',
      'defineHistogram',
      'describeError',
      'evaluateReadiness',
      'extendContext',
      'getContext',
      'isCorrelationIds',
      'isLogLevel',
      'isRequestContext',
      'readCorrelationHeaders',
      'runWithContext',
      'serviceIdentityFrom',
      'singleFlight',
    ]);
  });
});
