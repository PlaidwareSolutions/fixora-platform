import { describe, expect, test } from 'vitest';

import { createRequestContext } from './context.js';
import { CORRELATION_HEADERS, correlationHeaders, readCorrelationHeaders } from './http.js';

describe('correlation headers (API & Contract Specification section 4)', () => {
  test('names the two standard headers in lower case', () => {
    expect(CORRELATION_HEADERS).toEqual({
      request_id: 'x-request-id',
      correlation_id: 'x-correlation-id',
    });
    expect(Object.isFrozen(CORRELATION_HEADERS)).toBe(true);
  });

  test('reads through a getter and keeps string values only, mechanically', () => {
    const headers: Record<string, unknown> = {
      'x-request-id': 'req-9',
      'x-correlation-id': ['dup-1', 'dup-2'],
      'x-fixora-client': 'homeowner',
    };
    const inbound = readCorrelationHeaders((name) => headers[name] as string | undefined);
    expect(inbound).toEqual({ request_id: 'req-9' });
    expect(Object.isFrozen(inbound)).toBe(true);
    expect(readCorrelationHeaders(() => undefined)).toEqual({});
  });

  test('writes the response headers from the request context', () => {
    const written = correlationHeaders({ request_id: 'r', correlation_id: 'c' });
    expect(written).toEqual({ 'x-request-id': 'r', 'x-correlation-id': 'c' });
    expect(Object.isFrozen(written)).toBe(true);
  });

  test('round-trips: what a client sent comes back on the response', () => {
    const sent: Record<string, string> = { 'x-request-id': 'r-1', 'x-correlation-id': 'j-1' };
    const { context } = createRequestContext(readCorrelationHeaders((name) => sent[name]));
    expect(correlationHeaders(context)).toEqual(sent);
  });
});
