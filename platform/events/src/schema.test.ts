import { describe, expect, test } from 'vitest';

import { createSchemaCompiler, isDateTime, isUuid } from './schema.js';

describe('formats', () => {
  test('uuid accepts the RFC 9562 textual form in either case and nothing else', () => {
    expect(isUuid('0f6a9a3e-6c2b-4f0e-9b1a-00000000f001')).toBe(true);
    expect(isUuid('0F6A9A3E-6C2B-4F0E-9B1A-00000000F001')).toBe(true);
    for (const bad of [
      '',
      'not-a-uuid',
      '0f6a9a3e6c2b4f0e9b1a00000000f001',
      '{0f6a9a3e-6c2b-4f0e-9b1a-00000000f001}',
      '0f6a9a3e-6c2b-4f0e-9b1a-00000000f00g',
      ' 0f6a9a3e-6c2b-4f0e-9b1a-00000000f001',
    ]) {
      expect(isUuid(bad)).toBe(false);
    }
  });

  test('date-time requires RFC 3339 with an offset and a real calendar date and time', () => {
    for (const good of [
      '2026-10-31T09:15:00Z',
      '2026-10-31T09:15:00.250Z',
      '2026-10-31T10:00:00+02:00',
      '2024-02-29T23:59:59-05:30',
      '2026-10-31t09:15:00z',
    ]) {
      expect(isDateTime(good)).toBe(true);
    }
    for (const bad of [
      '2026-10-31',
      '2026-10-31T09:15:00',
      '2026-10-31 09:15:00Z',
      '2026-13-01T00:00:00Z',
      '2026-02-29T00:00:00Z',
      '2026-04-31T00:00:00Z',
      '2026-10-31T24:00:00Z',
      '2026-10-31T09:60:00Z',
      '2026-10-31T09:15:60Z',
      '2026-10-31T09:15:00+24:00',
      '2026-10-31T09:15:00+02:60',
      'yesterday',
    ]) {
      expect(isDateTime(bad)).toBe(false);
    }
  });
});

describe('the schema compiler', () => {
  test('compiles a 2020-12 schema with the two formats and reports pointers and keywords, never values', () => {
    const issuesOf = createSchemaCompiler().compile({
      type: 'object',
      additionalProperties: false,
      required: ['id', 'at'],
      properties: {
        id: { type: 'string', format: 'uuid' },
        at: { type: 'string', format: 'date-time' },
        nullable: { type: ['string', 'null'], format: 'uuid' },
      },
    });
    expect(
      issuesOf({
        id: '0f6a9a3e-6c2b-4f0e-9b1a-00000000f001',
        at: '2026-10-31T09:15:00Z',
        nullable: null,
      }),
    ).toEqual([]);
    const issues = issuesOf({ id: 'secret-value-do-not-leak', at: 'now', extra: 1 });
    expect(Object.isFrozen(issues)).toBe(true);
    expect(issues.map((issue) => issue.keyword).sort()).toEqual([
      'additionalProperties',
      'format',
      'format',
    ]);
    expect(issues.map((issue) => issue.path).sort()).toEqual(['', '/at', '/id']);
    expect(JSON.stringify(issues)).not.toContain('secret-value-do-not-leak');
  });

  test('strict mode refuses an unknown keyword, an unknown format and an unresolved reference', () => {
    const compiler = createSchemaCompiler();
    expect(() => compiler.compile({ type: 'object', unknownKeyword: true })).toThrow();
    expect(() => compiler.compile({ type: 'string', format: 'email' })).toThrow();
    expect(() => compiler.compile({ $ref: 'https://example.com/not-loaded.json' })).toThrow();
  });
});
