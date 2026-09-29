import { describe, expect, test } from 'vitest';

import * as entry from './index.js';

describe('the entry point', () => {
  test('exposes exactly the public contract', () => {
    expect(Object.keys(entry).sort()).toEqual([
      'CORRELATION_HEADERS',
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
      'extendContext',
      'getContext',
      'isCorrelationIds',
      'isLogLevel',
      'isRequestContext',
      'readCorrelationHeaders',
      'runWithContext',
      'serviceIdentityFrom',
    ]);
  });
});
