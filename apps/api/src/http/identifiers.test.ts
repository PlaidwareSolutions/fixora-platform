import { describe, expect, test } from 'vitest';

import type { HeaderGetter } from './headers.js';
import { establishRequestContext, isUuid } from './identifiers.js';

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const headers =
  (values: Record<string, string | undefined>): HeaderGetter =>
  (name) =>
    values[name];
const sequence = (...ids: string[]): (() => string) => {
  let index = 0;
  return () => {
    const id = ids[index];
    index += 1;
    if (id === undefined) throw new Error('sequence exhausted');
    return id;
  };
};

describe('isUuid', () => {
  test('accepts the canonical textual form in either case and nothing else', () => {
    expect(isUuid(A)).toBe(true);
    expect(isUuid(A.toUpperCase())).toBe(true);
    for (const bad of [
      '',
      'abc',
      `{${A}}`,
      `urn:uuid:${A}`,
      A.replace(/-/g, ''),
      `${A} `,
      `${A}\n`,
      A.slice(0, -1),
      42,
      undefined,
      null,
    ]) {
      expect(isUuid(bad), String(bad)).toBe(false);
    }
  });
});

describe('establishRequestContext', () => {
  test('generates both identifiers when the client sends none or blanks', () => {
    for (const sent of [{}, { 'x-request-id': '', 'x-correlation-id': '   ' }]) {
      const result = establishRequestContext(headers(sent), sequence(A, B));
      expect(result.context).toEqual({ request_id: A, correlation_id: B });
      expect(result.generated).toEqual(['request_id', 'correlation_id']);
      expect(result.replaced).toEqual([]);
    }
  });

  test('accepts a uuid as sent, lower-cased, and generates only what is missing', () => {
    const result = establishRequestContext(
      headers({ 'x-correlation-id': B.toUpperCase() }),
      sequence(A),
    );
    expect(result.context).toEqual({ request_id: A, correlation_id: B });
    expect(result.generated).toEqual(['request_id']);
    expect(result.replaced).toEqual([]);
  });

  test('replaces an identifier that is not a uuid, including an over-long one, and reports it apart from the generated ones', () => {
    const result = establishRequestContext(
      headers({ 'x-request-id': 'trace-12345', 'x-correlation-id': 'x'.repeat(300) }),
      sequence(A, B),
    );
    expect(result.context).toEqual({ request_id: A, correlation_id: B });
    expect(result.replaced).toEqual(['request_id', 'correlation_id']);
    expect(result.generated).toEqual([]);
    expect(JSON.stringify(result)).not.toContain('trace-12345');
    const mixed = establishRequestContext(
      headers({ 'x-request-id': A, 'x-correlation-id': 'not-a-uuid' }),
      sequence(B),
    );
    expect(mixed.context).toEqual({ request_id: A, correlation_id: B });
    expect(mixed.replaced).toEqual(['correlation_id']);
    expect(mixed.generated).toEqual([]);
  });

  test('uses randomUUID by default and freezes the result', () => {
    const result = establishRequestContext(headers({}));
    expect(isUuid(result.context.request_id)).toBe(true);
    expect(isUuid(result.context.correlation_id)).toBe(true);
    expect(result.context.request_id).not.toBe(result.context.correlation_id);
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.context)).toBe(true);
  });
});
