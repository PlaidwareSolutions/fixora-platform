import { readFileSync } from 'node:fs';

import { SecretValue } from '@fixora/platform-config';
import { describe, expect, expectTypeOf, test } from 'vitest';

import {
  type JsonParam,
  type JsonValue,
  type QueryParam,
  isJsonParam,
  jsonParam,
  prepareParams,
} from './params.js';

const SECRET = 'not-a-real-secret-value';

class Thing {
  readonly kind = 'thing';
}

function thrown(work: () => unknown): TypeError {
  try {
    work();
  } catch (error) {
    if (error instanceof TypeError) return error;
    throw new Error(`expected a TypeError, got ${String(error)}`, { cause: error });
  }
  throw new Error('expected a throw');
}

describe('jsonParam (FIX-DATA-003 S-8 as amended)', () => {
  test('serialises a nested JSON object once, as text', () => {
    const value = { a: [1, 2, { b: null, c: 'x' }], d: true, e: { f: 2.5 } };
    const param = jsonParam(value);
    expect(isJsonParam(param)).toBe(true);
    expect(param.text).toBe(JSON.stringify(value));
    expectTypeOf(param).toEqualTypeOf<JsonParam>();
  });

  test('serialises a JSON array, every primitive and the JSON null', () => {
    expect(jsonParam([1, 'two', false, null, [3]]).text).toBe('[1,"two",false,null,[3]]');
    expect(jsonParam(null).text).toBe('null');
    expect(jsonParam('s').text).toBe('"s"');
    expect(jsonParam(0).text).toBe('0');
    expect(jsonParam(false).text).toBe('false');
    expect(jsonParam({}).text).toBe('{}');
  });

  test.each([
    ['a Date', { at: new Date(0) }, '$.at'],
    ['a Map', new Map(), '$'],
    ['a class instance', { x: new Thing() }, '$.x'],
    ['a function', { f: () => 1 }, '$.f'],
    ['undefined', { u: undefined }, '$.u'],
    ['a bigint', [1n], '$[0]'],
    ['NaN', { n: Number.NaN }, '$.n'],
    ['Infinity', [Number.POSITIVE_INFINITY], '$[0]'],
    ['a symbol', { s: Symbol('s') }, '$.s'],
  ])('rejects %s with a TypeError naming the path, never the value', (_label, value, path) => {
    const error = thrown(() => jsonParam(value as unknown as JsonValue));
    expect(error.message).toContain('jsonParam');
    expect(error.message).toContain(path);
    expect(error.message).not.toContain('1970');
  });

  test('rejects a SecretValue at the top level and nested, without leaking it', () => {
    const top = thrown(() => jsonParam(new SecretValue(SECRET) as unknown as JsonValue));
    expect(top.message).toContain('SecretValue');
    expect(top.message).not.toContain(SECRET);
    const nested = thrown(() =>
      jsonParam({ auth: { token: new SecretValue(SECRET) } } as unknown as JsonValue),
    );
    expect(nested.message).toContain('$.auth.token');
    expect(nested.message).not.toContain(SECRET);
  });

  test('rejects a cycle instead of recursing forever', () => {
    const cyclic: Record<string, unknown> = { name: 'loop' };
    cyclic.self = cyclic;
    expect(thrown(() => jsonParam(cyclic as unknown as JsonValue)).message).toContain('cycle');
  });

  test('a sibling reference is not a cycle', () => {
    const shared = { v: 1 };
    expect(jsonParam({ a: shared, b: shared }).text).toBe('{"a":{"v":1},"b":{"v":1}}');
  });
});

describe('prepareParams', () => {
  test('passes scalars, Date, Uint8Array, bigint and null through; a JsonParam becomes its text', () => {
    const at = new Date(0);
    const bytes = new Uint8Array([1, 2, 3]);
    const prepared = prepareParams(['s', 1, 2n, true, null, at, bytes, jsonParam({ k: [1] })]);
    expect(prepared).toEqual(['s', 1, 2n, true, null, at, bytes, '{"k":[1]}']);
    expect(prepared?.[5]).toBe(at);
    expect(prepared?.[6]).toBe(bytes);
  });

  test('converts arrays element by element, nested arrays and JSON inside arrays included', () => {
    expect(prepareParams([['a', 'b'], [[1], [2]], [jsonParam(null)]])).toEqual([
      ['a', 'b'],
      [[1], [2]],
      ['null'],
    ]);
  });

  test('undefined params means no parameters; anything but an array is a TypeError', () => {
    expect(prepareParams(undefined)).toBeUndefined();
    expect(thrown(() => prepareParams('x')).message).toContain('array');
    expect(thrown(() => prepareParams({})).message).toContain('array');
  });

  test.each([
    ['undefined', undefined, 'use null'],
    ['an object', { a: 1 }, 'jsonParam()'],
    ['a Map', new Map(), 'jsonParam()'],
    ['a function', () => 1, 'function'],
    ['a symbol', Symbol('x'), 'symbol'],
    ['a nested object', [[{ a: 1 }]], 'jsonParam()'],
  ])('rejects %s as a parameter with a TypeError naming the position', (_label, value, hint) => {
    const error = thrown(() => prepareParams([1, value as unknown as QueryParam]));
    expect(error.message).toContain('$2');
    expect(error.message).toContain(hint);
  });

  test('rejects a SecretValue at any position without leaking it', () => {
    const top = thrown(() => prepareParams([new SecretValue(SECRET) as unknown as QueryParam]));
    expect(top.message).toContain('$1');
    expect(top.message).toContain('SecretValue');
    expect(top.message).not.toContain(SECRET);
    const nested = thrown(() =>
      prepareParams([['ok', new SecretValue(SECRET)] as unknown as QueryParam]),
    );
    expect(nested.message).toContain('$1[1]');
    expect(nested.message).not.toContain(SECRET);
  });

  test('the public parameter type is closed and its declaration names no Node-only type', () => {
    // A Buffer is a Uint8Array, so it is accepted by subtyping; the declaration itself names only
    // Uint8Array, so a library-preset domain can type-import it (S-8).
    const source = readFileSync(new URL('./params.ts', import.meta.url), 'utf8');
    expect(source).not.toMatch(/\bBuffer\b/);
    expectTypeOf<Buffer>().toExtend<QueryParam>();
    expectTypeOf<{ a: 1 }>().not.toExtend<QueryParam>();
    expectTypeOf<undefined>().not.toExtend<QueryParam>();
    expectTypeOf<Uint8Array>().toExtend<QueryParam>();
    expectTypeOf<readonly (string | null)[]>().toExtend<QueryParam>();
    expectTypeOf<JsonParam>().toExtend<QueryParam>();
  });
});
