import { describe, expect, test } from 'vitest';

import {
  JSON_SCHEMA_DRAFT,
  compileSchema,
  createSchemaEvaluator,
  isAsyncValidator,
  isDateTime,
  isUuid,
  mapSchemaErrors,
  preflightSchema,
  runValidator,
} from './schema.js';

const ID = 'urn:fixora:events:fixora.fixture.thing_happened:v1';
const schema = (body: Record<string, unknown>): Record<string, unknown> => ({
  $schema: JSON_SCHEMA_DRAFT,
  $id: ID,
  ...body,
});

const compileReason = (body: Record<string, unknown>): string => {
  const result = compileSchema(createSchemaEvaluator(), schema(body));
  return result.ok ? 'compiled' : result.reason;
};

describe('the Ajv evaluator (founder decision D4)', () => {
  test('is Ajv 2020-12 with the plan section 1.13.5 options', () => {
    const ajv = createSchemaEvaluator();
    expect(ajv.constructor.name).toBe('Ajv2020');
    expect(ajv.opts).toMatchObject({
      strict: true,
      allowUnionTypes: true,
      allErrors: true,
      validateSchema: true,
      validateFormats: true,
      $data: false,
      addUsedSchema: false,
      unicodeRegExp: true,
    });
    expect(ajv.opts.loadSchema).toBeUndefined();
    expect(Object.keys(ajv.formats).sort()).toEqual(['date-time', 'uuid']);
  });

  test('strict mode: an unknown keyword, an unknown format and an ignored keyword fail compilation', () => {
    expect(compileReason({ type: 'object', additionalProperties: false, colour: 'blue' })).toMatch(
      /unknown keyword/,
    );
    expect(
      compileReason({
        type: 'object',
        additionalProperties: false,
        properties: { a: { type: 'string', format: 'email' } },
      }),
    ).toMatch(/unknown format/);
    expect(
      compileReason({
        type: 'object',
        additionalProperties: false,
        properties: { a: { type: 'string', minimum: 1 } },
      }),
    ).not.toBe('compiled');
  });

  test('a schema failing the 2020-12 meta-schema fails compilation', () => {
    expect(compileReason({ type: 'thing' })).toMatch(/schema is invalid/);
    expect(compileReason({ type: 'object', required: 'thing_id' })).toMatch(/schema is invalid/);
  });

  test('a schema that compiles to an asynchronous validator is refused even without preflight', () => {
    expect(compileReason({ $async: true, type: 'object', additionalProperties: false })).toBe(
      'asynchronous validators are not allowed',
    );
  });

  test('runValidator: only a literal true passes; a promise fails and never rejects unhandled', async () => {
    const asyncValidate = createSchemaEvaluator().compile(
      schema({ $async: true, type: 'object', required: ['a'], properties: { a: {} } }),
    );
    expect(isAsyncValidator(asyncValidate)).toBe(true);
    const rejections: unknown[] = [];
    const record = (reason: unknown): void => {
      rejections.push(reason);
    };
    process.on('unhandledRejection', record);
    try {
      expect(runValidator(asyncValidate, {})).toBe(false);
      expect(runValidator(asyncValidate, { a: 1 })).toBe(false);
      await new Promise((settle) => setTimeout(settle, 20));
    } finally {
      process.off('unhandledRejection', record);
    }
    expect(rejections).toEqual([]);

    const compiled = compileSchema(createSchemaEvaluator(), schema({ type: 'object' }));
    if (!compiled.ok) throw new Error(compiled.reason);
    expect(isAsyncValidator(compiled.validate)).toBe(false);
    expect(runValidator(compiled.validate, {})).toBe(true);
    expect(runValidator(compiled.validate, [])).toBe(false);
  });

  test('schemas are not added to the instance, so the same $id compiles twice independently', () => {
    const ajv = createSchemaEvaluator();
    const body = schema({ type: 'object', additionalProperties: false });
    expect(compileSchema(ajv, body).ok).toBe(true);
    expect(compileSchema(ajv, body).ok).toBe(true);
    expect(ajv.getSchema(ID)).toBeUndefined();
  });
});

describe('preflightSchema: references and identifiers are checked before Ajv sees a schema', () => {
  const closed = { type: 'object', additionalProperties: false };

  test('a clean schema has no problems; a same-document $ref is allowed', () => {
    expect(preflightSchema(schema(closed), ID)).toEqual([]);
    expect(
      preflightSchema(
        schema({
          ...closed,
          $defs: { id: { type: 'string' } },
          properties: { a: { $ref: '#/$defs/id' } },
        }),
        ID,
      ),
    ).toEqual([]);
  });

  test.each([
    ['a remote $ref', 'https://example.com/schema.json'],
    ['a cross-file $ref', './other.schema.json'],
    ['a relative $ref with a fragment', 'other.json#/x'],
  ])('%s is rejected', (_label, reference) => {
    const problems = preflightSchema(
      schema({ ...closed, properties: { a: { $ref: reference } } }),
      ID,
    );
    expect(problems.map((problem) => problem.pointer)).toEqual(['/properties/a/$ref']);
    expect(problems[0]?.message).toMatch(/same-document reference/);
  });

  test('$dynamicRef is held to the same rule', () => {
    expect(
      preflightSchema(schema({ ...closed, properties: { a: { $dynamicRef: 'https://x/y' } } }), ID)
        .length,
    ).toBe(1);
  });

  test('$id must be the expected URN, and only at the root; $schema must be 2020-12', () => {
    expect(preflightSchema({ ...schema(closed), $id: 'https://example.com/s' }, ID)).toEqual([
      { pointer: '/$id', message: `$id must be "${ID}"` },
    ]);
    expect(
      preflightSchema(
        schema({ ...closed, properties: { a: { $id: 'https://x/y', type: 'string' } } }),
        ID,
      ),
    ).toEqual([
      { pointer: '/properties/a/$id', message: 'only the root of a schema may declare $id' },
    ]);
    expect(
      preflightSchema(
        { ...schema(closed), $schema: 'http://json-schema.org/draft-07/schema#' },
        ID,
      ),
    ).toEqual([{ pointer: '/$schema', message: `$schema must be "${JSON_SCHEMA_DRAFT}"` }]);
    expect(preflightSchema([], ID)).toEqual([
      { pointer: '', message: 'a schema must be a JSON object' },
    ]);
  });

  test('$async is rejected at the root and anywhere below it', () => {
    expect(preflightSchema(schema({ ...closed, $async: true }), ID)).toEqual([
      {
        pointer: '/$async',
        message: 'asynchronous schemas ($async) are not allowed; event validation is synchronous',
      },
    ]);
    expect(
      preflightSchema(
        schema({ ...closed, properties: { a: { $async: false, type: 'string' } } }),
        ID,
      ).map((problem) => problem.pointer),
    ).toEqual(['/properties/a/$async']);
  });

  test('pointer segments are escaped', () => {
    expect(
      preflightSchema(schema({ ...closed, properties: { 'a/b~c': { $ref: 'x' } } }), ID)[0]
        ?.pointer,
    ).toBe('/properties/a~1b~0c/$ref');
  });
});

describe('the two formats registered in code', () => {
  test('uuid: RFC 9562 8-4-4-4-12 hexadecimal text, either case', () => {
    expect(isUuid('00000000-0000-4000-8000-000000000001')).toBe(true);
    expect(isUuid('ABCDEF01-2345-6789-ABCD-EF0123456789')).toBe(true);
    for (const bad of [
      '',
      'not-a-uuid',
      '00000000000040008000000000000001',
      'urn:uuid:00000000-0000-4000-8000-000000000001',
      '{00000000-0000-4000-8000-000000000001}',
      '00000000-0000-4000-8000-00000000000g',
      '00000000-0000-4000-8000-000000000001 ',
    ]) {
      expect(isUuid(bad), bad).toBe(false);
    }
  });

  test('date-time: RFC 3339 with a required offset and a valid calendar date', () => {
    for (const good of [
      '2026-01-15T10:30:00Z',
      '2026-01-15t10:30:00z',
      '2026-01-15T10:30:00.123456+05:30',
      '2024-02-29T00:00:00-08:00',
      '2016-12-31T23:59:60Z',
      '2017-01-01T00:59:60+01:00',
    ]) {
      expect(isDateTime(good), good).toBe(true);
    }
    for (const bad of [
      '2026-01-15T10:30:00',
      '2026-01-15 10:30:00Z',
      '2026-01-15',
      '2026-02-29T00:00:00Z',
      '2026-13-01T00:00:00Z',
      '2026-04-31T00:00:00Z',
      '2026-01-15T24:00:00Z',
      '2026-01-15T10:60:00Z',
      '2026-01-15T10:30:00+24:00',
      '2026-01-15T10:30:60Z',
      '1700000000',
    ]) {
      expect(isDateTime(bad), bad).toBe(false);
    }
  });
});

describe('mapSchemaErrors', () => {
  test('keeps only pointer and keyword; Ajv params, data and message never appear', () => {
    const ajv = createSchemaEvaluator();
    const compiled = compileSchema(
      ajv,
      schema({
        type: 'object',
        additionalProperties: false,
        required: ['a', 'b'],
        properties: { a: { type: 'string', pattern: '^ok$' }, b: { type: 'string' } },
      }),
    );
    if (!compiled.ok) throw new Error(compiled.reason);
    const secret = 'SECRET-MARKER-9f2c';
    expect(compiled.validate({ a: secret, [`${secret}-key`]: secret })).toBe(false);
    const issues = mapSchemaErrors(compiled.validate.errors, '/payload');
    expect(issues).toEqual([
      { path: '/payload/b', keyword: 'required' },
      { path: '/payload', keyword: 'additionalProperties' },
      { path: '/payload/a', keyword: 'pattern' },
    ]);
    expect(JSON.stringify(issues)).not.toContain(secret);
    expect(mapSchemaErrors(null)).toEqual([]);
  });
});
