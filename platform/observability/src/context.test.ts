import { describe, expect, test } from 'vitest';

import {
  MAX_IDENTIFIER_LENGTH,
  type RequestContext,
  bindingProblems,
  contextProblems,
  continueCorrelation,
  createRequestContext,
  isCorrelationIds,
  isIdentifier,
  isRequestContext,
} from './context.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('identifiers (S-9)', () => {
  test('any non-blank string within the safety bound is an identifier; no grammar is imposed', () => {
    for (const value of ['abc', 'trace/abc:1', 'x'.repeat(MAX_IDENTIFIER_LENGTH), '  a  ', 'ü']) {
      expect(isIdentifier(value)).toBe(true);
    }
    for (const value of ['', '   ', 'x'.repeat(MAX_IDENTIFIER_LENGTH + 1), 1, null, undefined]) {
      expect(isIdentifier(value)).toBe(false);
    }
  });

  test('isCorrelationIds and isRequestContext check the identifiers only', () => {
    expect(isCorrelationIds({ correlation_id: 'c' })).toBe(true);
    expect(isCorrelationIds({ correlation_id: 'c', causation_id: 'b' })).toBe(true);
    expect(isCorrelationIds({ correlation_id: 'c', causation_id: '' })).toBe(false);
    expect(isCorrelationIds({ correlation_id: '' })).toBe(false);
    expect(isCorrelationIds(null)).toBe(false);
    expect(isRequestContext({ correlation_id: 'c', request_id: 'r' })).toBe(true);
    expect(isRequestContext({ correlation_id: 'c' })).toBe(false);
    expect(isRequestContext({ correlation_id: 'c', request_id: ' ' })).toBe(false);
  });
});

describe('createRequestContext', () => {
  test('generates what is absent or blank and reports it', () => {
    const ids = ['gen-1', 'gen-2'];
    const created = createRequestContext({}, { generateId: () => ids.shift() ?? 'exhausted' });
    expect(created.context).toEqual({ request_id: 'gen-1', correlation_id: 'gen-2' });
    expect(created.generated).toEqual(['request_id', 'correlation_id']);
    expect(created.rejected).toEqual([]);
    expect('causation_id' in created.context).toBe(false);
    expect(Object.isFrozen(created)).toBe(true);
    expect(Object.isFrozen(created.context)).toBe(true);

    const blank = createRequestContext(
      { request_id: '   ', correlation_id: 'journey-1' },
      { generateId: () => 'gen-3' },
    );
    expect(blank.context).toEqual({ request_id: 'gen-3', correlation_id: 'journey-1' });
    expect(blank.generated).toEqual(['request_id']);
    expect(blank.rejected).toEqual([]);
  });

  test('accepts supplied identifiers verbatim; nothing is normalised or trusted here', () => {
    const created = createRequestContext(
      { request_id: 'client/req:42', correlation_id: 'journey-abc' },
      { generateId: () => 'never' },
    );
    expect(created.context).toEqual({ request_id: 'client/req:42', correlation_id: 'journey-abc' });
    expect(created.generated).toEqual([]);
    expect(created.rejected).toEqual([]);
  });

  test('replaces a value refused solely by the safety bound and makes that observable', () => {
    const created = createRequestContext(
      { request_id: 'x'.repeat(MAX_IDENTIFIER_LENGTH + 1), correlation_id: 'ok' },
      { generateId: () => 'replacement' },
    );
    expect(created.context).toEqual({ request_id: 'replacement', correlation_id: 'ok' });
    expect(created.rejected).toEqual(['request_id']);
    expect(created.generated).toEqual([]);
  });

  test('uses randomUUID by default', () => {
    const { context } = createRequestContext({});
    expect(context.request_id).toMatch(UUID);
    expect(context.correlation_id).toMatch(UUID);
    expect(context.request_id).not.toBe(context.correlation_id);
  });

  test('refuses a generator that yields no identifier', () => {
    expect(() => createRequestContext({}, { generateId: () => '' })).toThrow(TypeError);
  });
});

describe('continueCorrelation', () => {
  test('keeps the journey and names the direct cause; generates nothing', () => {
    const request: RequestContext = { request_id: 'req-1', correlation_id: 'journey-1' };
    const next = continueCorrelation(request, { causation_id: 'req-1' });
    expect(next).toEqual({ correlation_id: 'journey-1', causation_id: 'req-1' });
    expect(Object.keys(next)).toEqual(['correlation_id', 'causation_id']);
    expect(Object.isFrozen(next)).toBe(true);
    expect(contextProblems(next)).toEqual([]);
  });

  test('chains: a job caused by an event keeps the correlation of the request that caused the event', () => {
    const request: RequestContext = { request_id: 'req-1', correlation_id: 'journey-1' };
    const event = continueCorrelation(request, { causation_id: request.request_id });
    const job = continueCorrelation(event, { causation_id: 'event-9' });
    expect(job).toEqual({ correlation_id: 'journey-1', causation_id: 'event-9' });
  });

  test('fails fast on an invalid parent or cause', () => {
    expect(() => continueCorrelation({ correlation_id: '' }, { causation_id: 'x' })).toThrow(
      TypeError,
    );
    expect(() => continueCorrelation({ correlation_id: 'c' }, { causation_id: ' ' })).toThrow(
      TypeError,
    );
    expect(() =>
      continueCorrelation({ correlation_id: 'c' }, { causation_id: 'x'.repeat(300) }),
    ).toThrow(TypeError);
  });
});

describe('context and binding validation', () => {
  test('a context needs a correlation identifier and scalar values without reserved keys', () => {
    expect(contextProblems({ correlation_id: 'c', work_order_id: 'w', attempt: 1 })).toEqual([]);
    expect(contextProblems({})).toHaveLength(1);
    expect(contextProblems({ correlation_id: 'c', causation_id: '' })).toHaveLength(1);
    expect(contextProblems({ correlation_id: 'c', request_id: 7 })).toHaveLength(1);
    expect(contextProblems({ correlation_id: 'c', nested: { a: 1 } })).toHaveLength(1);
    expect(contextProblems({ correlation_id: 'c', level: 'error' })).toHaveLength(1);
    expect(contextProblems('c')).toHaveLength(1);
  });

  test('bindings refuse reserved structural keys and non-scalar values (S-6, S-7)', () => {
    expect(
      bindingProblems({ domain: 'commerce', shard: 3, dry_run: true, skip: undefined }),
    ).toEqual([]);
    expect(bindingProblems({ timestamp: 'now' })).toEqual([
      'timestamp is a reserved structural field of the log record and cannot be bound',
    ]);
    expect(bindingProblems({ service_name: 'evil', message: 'x' })).toHaveLength(2);
    expect(bindingProblems({ payload: { a: 1 } })).toHaveLength(1);
    expect(bindingProblems([])).toHaveLength(1);
  });
});
