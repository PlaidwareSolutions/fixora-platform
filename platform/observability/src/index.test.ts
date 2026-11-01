import { describe, expect, test } from 'vitest';

import * as entry from './index.js';

describe('the entry point', () => {
  test('exposes exactly the public contract', () => {
    expect(Object.keys(entry).sort()).toEqual([
      'CORRELATION_HEADERS',
      'HEALTH_CHECK_STATUSES',
      'LOG_LEVELS',
      'MAX_IDENTIFIER_LENGTH',
      'REDACTED',
      'RESERVED_LOG_KEYS',
      'configSummaryFields',
      'continueCorrelation',
      'correlationHeaders',
      'createJsonLineSink',
      'createLogger',
      'createMemorySink',
      'createRequestContext',
      'createStdoutSink',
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
