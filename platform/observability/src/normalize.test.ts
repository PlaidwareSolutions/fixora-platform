import { SecretValue } from '@fixora/platform-config';
import { AppError, INTERNAL_UNEXPECTED } from '@fixora/platform-errors';
import { describe, expect, test, vi } from 'vitest';

import {
  MAX_DEPTH,
  MAX_ITEMS,
  MAX_STRING_LENGTH,
  REDACTED,
  REDACTED_KEYS,
  isRedactedKey,
  normalizeFields,
  normalizeString,
  normalizeValue,
} from './normalize.js';

const NOT_A_REAL_SECRET = 'not-a-real-secret-value';

describe('JSON-safe normalisation (S-7)', () => {
  test('keeps log-safe values and converts the rest as JSON would', () => {
    expect(
      normalizeFields({
        text: 'a',
        count: 1,
        flag: false,
        nothing: null,
        skipped: undefined,
        fn: () => 1,
        sym: Symbol('s'),
        big: 10n,
        nan: Number.NaN,
        inf: Number.POSITIVE_INFINITY,
        when: new Date('2026-01-01T00:00:00.000Z'),
        badDate: new Date('nope'),
        list: [1, undefined, () => 1, 'x'],
        nested: { deeper: { ok: true } },
      }),
    ).toEqual({
      text: 'a',
      count: 1,
      flag: false,
      nothing: null,
      big: '10',
      nan: 'NaN',
      inf: 'Infinity',
      when: '2026-01-01T00:00:00.000Z',
      badDate: null,
      list: [1, null, null, 'x'],
      nested: { deeper: { ok: true } },
    });
  });

  test('a non-object fields argument contributes nothing', () => {
    for (const value of [undefined, null, 'text', 42, [1, 2]]) {
      expect(normalizeFields(value)).toEqual({});
    }
  });

  test('drops reserved structural keys at the top level only', () => {
    expect(
      normalizeFields({
        message: 'evil',
        level: 'error',
        notification: { message: 'hi', level: 2 },
      }),
    ).toEqual({ notification: { message: 'hi', level: 2 } });
  });

  test('converts Map and Set and honours a well-behaved toJSON', () => {
    expect(
      normalizeFields({
        map: new Map<unknown, unknown>([
          ['a', 1],
          [2, 'two'],
        ]),
        set: new Set(['x', 'y']),
        custom: { toJSON: () => ({ shape: 'custom' }) },
      }),
    ).toEqual({ map: { a: 1, '2': 'two' }, set: ['x', 'y'], custom: { shape: 'custom' } });
  });

  test('an Error in the fields yields its name only; never message, stack or cause', () => {
    const error = new RangeError(`bad input ${NOT_A_REAL_SECRET}`, { cause: 'hidden' });
    const app = new AppError(INTERNAL_UNEXPECTED, { cause: error });
    const out = JSON.stringify(normalizeFields({ error, app }));
    expect(JSON.parse(out)).toEqual({ error: { name: 'RangeError' }, app: { name: 'AppError' } });
    expect(out).not.toContain(NOT_A_REAL_SECRET);
    expect(out).not.toContain('stack');
    expect(out).not.toContain('hidden');
  });
});

describe('redaction (S-11)', () => {
  test('a SecretValue is redacted at any depth and reveal() is never called', () => {
    const secret = new SecretValue(NOT_A_REAL_SECRET);
    const reveal = vi.spyOn(secret, 'reveal');
    const out = normalizeFields({ a: { b: { c: secret } }, list: [secret], top: secret });
    expect(out).toEqual({ a: { b: { c: REDACTED } }, list: [REDACTED], top: REDACTED });
    expect(reveal).not.toHaveBeenCalled();
    expect(JSON.stringify(out)).not.toContain(NOT_A_REAL_SECRET);
  });

  test('credential key names are redacted case-insensitively at any depth, ordinary keys are not', () => {
    const out = normalizeFields({
      password: NOT_A_REAL_SECRET,
      Authorization: `Bearer ${NOT_A_REAL_SECRET}`,
      'x-api-key': NOT_A_REAL_SECRET,
      db_password: NOT_A_REAL_SECRET,
      refresh_token: NOT_A_REAL_SECRET,
      'client-secret': NOT_A_REAL_SECRET,
      R2_SECRET_KEY: NOT_A_REAL_SECRET,
      OBSERVABILITY_DSN: NOT_A_REAL_SECRET,
      nested: { credentials: { user: 'u' }, list: [{ token: NOT_A_REAL_SECRET }] },
      object_key: 'diagnostics/case-1/original/video.mp4',
      idempotency_key: 'idem-1',
      work_order_id: 'wo-1',
      secret: true,
      has_token: false,
      api_key: null,
      pin_token: 1234,
    });
    expect(out).toEqual({
      password: REDACTED,
      Authorization: REDACTED,
      'x-api-key': REDACTED,
      db_password: REDACTED,
      refresh_token: REDACTED,
      'client-secret': REDACTED,
      R2_SECRET_KEY: REDACTED,
      OBSERVABILITY_DSN: REDACTED,
      nested: { credentials: REDACTED, list: [{ token: REDACTED }] },
      object_key: 'diagnostics/case-1/original/video.mp4',
      idempotency_key: 'idem-1',
      work_order_id: 'wo-1',
      secret: true,
      has_token: false,
      api_key: null,
      pin_token: REDACTED,
    });
    expect(JSON.stringify(out)).not.toContain(NOT_A_REAL_SECRET);
    for (const key of REDACTED_KEYS) expect(isRedactedKey(key)).toBe(true);
    expect(isRedactedKey('object_key')).toBe(false);
    expect(isRedactedKey('session_id')).toBe(false);
  });

  test('URL user-info and authorization values are redacted inside strings', () => {
    expect(normalizeString(`postgres://app:${NOT_A_REAL_SECRET}@db.internal:5432/fixora`)).toBe(
      `postgres://${REDACTED}@db.internal:5432/fixora`,
    );
    expect(normalizeString('https://user@example.com/path')).toBe(
      `https://${REDACTED}@example.com/path`,
    );
    expect(normalizeString(`Authorization: Bearer ${NOT_A_REAL_SECRET}.abc-def_ghi=`)).toBe(
      `Authorization: Bearer ${REDACTED}`,
    );
    expect(normalizeString('Basic dXNlcjpwYXNz')).toBe(`Basic ${REDACTED}`);
    expect(normalizeString('scope changed before approval')).toBe('scope changed before approval');
    expect(normalizeFields({ note: `see https://a:${NOT_A_REAL_SECRET}@h/x` })).toEqual({
      note: `see https://${REDACTED}@h/x`,
    });
  });
});

describe('defensive bounds and hostile values (implementation safety bounds, not policy)', () => {
  test('marks circular references and serialises repeated references', () => {
    const shared = { id: 'shared' };
    const cyclic: Record<string, unknown> = { shared, again: shared };
    cyclic.self = cyclic;
    expect(normalizeFields(cyclic)).toEqual({
      shared: { id: 'shared' },
      again: { id: 'shared' },
      self: '[circular]',
    });
  });

  test('truncates beyond the depth bound', () => {
    let value: unknown = { leaf: true };
    for (let level = 0; level < MAX_DEPTH + 2; level += 1) value = { value };
    const out = JSON.stringify(normalizeFields(value));
    expect(out).toContain('[truncated]');
    expect(out).not.toContain('leaf');
    let shallow: unknown = { leaf: true };
    for (let level = 0; level < MAX_DEPTH - 1; level += 1) shallow = { value: shallow };
    expect(JSON.stringify(normalizeFields(shallow))).toContain('"leaf":true');
  });

  test('bounds strings, arrays and objects and marks the cut', () => {
    const long = 'x'.repeat(MAX_STRING_LENGTH + 10);
    expect(normalizeString(long)).toBe(`${'x'.repeat(MAX_STRING_LENGTH)}[truncated]`);
    const list = Array.from({ length: MAX_ITEMS + 5 }, (_, index) => index);
    expect(normalizeValue(list, 0)).toEqual([...list.slice(0, MAX_ITEMS), '[truncated]']);
    const wide = Object.fromEntries(list.map((index) => [`k${String(index)}`, index]));
    const normalisedWide = normalizeFields(wide);
    expect(Object.keys(normalisedWide)).toHaveLength(MAX_ITEMS + 1);
    expect(normalisedWide['[truncated]']).toBe(5);
  });

  test('survives throwing getters, hostile proxies and a throwing or self-returning toJSON', () => {
    const throwingGetter = {
      get boom(): string {
        throw new Error(NOT_A_REAL_SECRET);
      },
      fine: 1,
    };
    const hostile = new Proxy(
      {},
      {
        ownKeys() {
          throw new Error('no keys for you');
        },
        getPrototypeOf() {
          throw new Error('no prototype for you');
        },
      },
    );
    const selfJson = {
      toJSON(): unknown {
        return selfJson;
      },
    };
    const throwingJson = {
      toJSON(): never {
        throw new Error(NOT_A_REAL_SECRET);
      },
    };
    const out = normalizeFields({ throwingGetter, hostile, selfJson, throwingJson });
    expect(out).toEqual({
      throwingGetter: { boom: '[unserializable]', fine: 1 },
      hostile: '[unserializable]',
      selfJson: '[unserializable]',
      throwingJson: '[unserializable]',
    });
    expect(JSON.stringify(out)).not.toContain(NOT_A_REAL_SECRET);
    expect(normalizeFields(hostile)).toEqual({});
  });
});
