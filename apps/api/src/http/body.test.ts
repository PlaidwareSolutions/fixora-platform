import { describe, expect, test } from 'vitest';

import { isJsonMediaType, readJsonBody } from './body.js';

describe('isJsonMediaType', () => {
  test('accepts application/json with an optional utf-8 charset, in any case or quoting', () => {
    for (const ok of [
      'application/json',
      'application/json; charset=utf-8',
      'Application/JSON;charset=UTF-8',
      'application/json; charset="utf-8"',
      'application/json; charset=utf8',
      ' application/json ',
      'application/json;',
      'application/json; charset=utf-8;',
    ]) {
      expect(isJsonMediaType(ok), ok).toBe(true);
    }
  });

  test('refuses every other type, charset or parameter', () => {
    for (const bad of [
      '',
      'text/plain',
      'application/json; charset=latin1',
      'application/json; boundary=x',
      'application/vnd.api+json',
      'application/jsonx',
      'application/x-www-form-urlencoded',
      'multipart/form-data; boundary=abc',
    ]) {
      expect(isJsonMediaType(bad), bad).toBe(false);
    }
  });
});

describe('readJsonBody', () => {
  test('refuses a limit that is not a positive integer as a programming error', async () => {
    for (const limit of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      await expect(readJsonBody({ headers: {} } as never, limit)).rejects.toThrow(TypeError);
    }
  });
});
