import { describe, expect, test } from 'vitest';

import { ResponseSchemaMismatch, assertResponseMatchesSchema } from './response-schema.js';
import { fixtureDocument } from './testing.js';

/**
 * FIX-ID-002 decision D13: the in-house response-schema checker passes a body that matches, fails
 * each supported keyword with the pointer at fault, and refuses a keyword or format it does not
 * implement instead of ignoring it.
 */
const META = {
  request_id: '0b5f3c7e-6a1d-4c2e-9f3b-1a2b3c4d5e6f',
  correlation_id: '1c6f4d8f-7b2e-4d3f-8a4c-2b3c4d5e6f70',
};

function documentWith(schema: Record<string, unknown>): Record<string, unknown> {
  const document = fixtureDocument();
  const components = document.components as { schemas: Record<string, unknown> };
  components.schemas.ApiIdentityResponse = schema;
  return document;
}

function check(schema: Record<string, unknown>, data: unknown): void {
  assertResponseMatchesSchema(documentWith(schema), 'getApiRoot', 200, { data, meta: META });
}

function mismatch(schema: Record<string, unknown>, data: unknown): ResponseSchemaMismatch {
  try {
    check(schema, data);
  } catch (error) {
    if (error instanceof ResponseSchemaMismatch) return error;
    throw error;
  }
  throw new Error('expected a mismatch');
}

const OBJECT = {
  type: 'object',
  required: ['id', 'count'],
  additionalProperties: false,
  properties: {
    id: { type: 'string', format: 'uuid' },
    count: { type: 'integer', minimum: 0, maximum: 9 },
    at: { type: 'string', format: 'date-time' },
    link: { type: 'string', format: 'uri' },
    state: { type: 'string', enum: ['a', 'b'] },
    kind: { type: 'string', const: 'k' },
    code: { type: 'string', pattern: '^[A-Z]+$', minLength: 2, maxLength: 4 },
    note: { type: ['string', 'null'] },
    tags: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 2, uniqueItems: true },
  },
};
const VALID = {
  id: '2c5f39cb-3fb2-42e3-994f-0127e4ddb538',
  count: 3,
  at: '2026-11-02T10:00:00.000Z',
  link: 'https://storage.example/object?signature=x',
  state: 'a',
  kind: 'k',
  code: 'AB',
  note: null,
  tags: ['x'],
};

describe('assertResponseMatchesSchema', () => {
  test('passes a body that matches every keyword, the envelope and its references included', () => {
    expect(() => {
      check(OBJECT, VALID);
    }).not.toThrow();
    expect(() => {
      check(OBJECT, { ...VALID, note: 'text' });
    }).not.toThrow();
  });

  test.each([
    ['type', { ...VALID, count: 'three' }, '/data/count'],
    ['integer', { ...VALID, count: 1.5 }, '/data/count'],
    ['minimum', { ...VALID, count: -1 }, '/data/count'],
    ['maximum', { ...VALID, count: 10 }, '/data/count'],
    ['format uuid', { ...VALID, id: 'not-a-uuid' }, '/data/id'],
    ['format date-time', { ...VALID, at: '2026-11-02' }, '/data/at'],
    ['enum', { ...VALID, state: 'c' }, '/data/state'],
    ['const', { ...VALID, kind: 'other' }, '/data/kind'],
    ['pattern', { ...VALID, code: 'ab' }, '/data/code'],
    ['minLength', { ...VALID, code: 'A' }, '/data/code'],
    ['maxLength', { ...VALID, code: 'ABCDE' }, '/data/code'],
    ['type list', { ...VALID, note: 3 }, '/data/note'],
    ['items', { ...VALID, tags: [1] }, '/data/tags/0'],
    ['minItems', { ...VALID, tags: [] }, '/data/tags'],
    ['maxItems', { ...VALID, tags: ['a', 'b', 'c'] }, '/data/tags'],
    ['uniqueItems', { ...VALID, tags: ['a', 'a'] }, '/data/tags'],
    ['format uri', { ...VALID, link: 'not a uri' }, '/data/link'],
    ['required', { id: VALID.id }, '/data/count'],
    ['additionalProperties', { ...VALID, extra: true }, '/data/extra'],
  ])('fails %s with the pointer at fault', (_keyword, data, at) => {
    expect(mismatch(OBJECT, data).pointer).toBe(at);
  });

  test('checks the envelope: a missing meta and an undeclared status fail', () => {
    const document = documentWith(OBJECT);
    expect(() => {
      assertResponseMatchesSchema(document, 'getApiRoot', 200, { data: VALID });
    }).toThrow(ResponseSchemaMismatch);
    expect(() => {
      assertResponseMatchesSchema(document, 'getApiRoot', 404, { data: VALID, meta: META });
    }).toThrow(/declares no 404 response/);
    expect(() => {
      assertResponseMatchesSchema(document, 'getApiRoot', 401, {
        error: { code: 'AUTH_REQUIRED', message: 'x', retryable: false },
        meta: META,
      });
    }).not.toThrow();
  });

  test('refuses a keyword or a format it does not implement rather than ignoring it', () => {
    expect(() => {
      check({ type: 'object', oneOf: [] }, {});
    }).toThrow(/keyword "oneOf" .* not implemented/);
    expect(() => {
      check({ type: 'object', properties: { e: { type: 'string', format: 'email' } } }, { e: 'x' });
    }).toThrow(/format "email" .* not implemented/);
  });

  test('refuses an unknown operation, and reads a loaded contract as well as a document', () => {
    const document = documentWith(OBJECT);
    expect(() => {
      assertResponseMatchesSchema(document, 'getNothing', 200, {});
    }).toThrow(/no operation getNothing/);
    expect(() => {
      assertResponseMatchesSchema({ document, operations: [] }, 'getApiRoot', 200, {
        data: VALID,
        meta: META,
      });
    }).not.toThrow();
  });
});
