import { inspect } from 'node:util';

import { describe, expect, test } from 'vitest';

import {
  BearerCredential,
  MAX_AUTHORIZATION_HEADER_LENGTH,
  parseAuthorizationHeader,
} from './credential.js';

/** Self-naming fixture; not credential-shaped material. */
const TOKEN = 'fixture-token-alice';

describe('parseAuthorizationHeader', () => {
  test('absent: no header, null, an empty value, blanks only', () => {
    for (const value of [undefined, null, '', '   ', '\t', ' \t ']) {
      expect(parseAuthorizationHeader(value)).toEqual({ kind: 'absent' });
    }
  });

  test('credential: a Bearer token with any scheme casing, one or more blanks, surrounding whitespace', () => {
    for (const header of [
      `Bearer ${TOKEN}`,
      `bearer ${TOKEN}`,
      `BEARER ${TOKEN}`,
      `Bearer   ${TOKEN}`,
      `Bearer\t${TOKEN}`,
      `  Bearer ${TOKEN}  `,
    ]) {
      const parsed = parseAuthorizationHeader(header);
      expect(parsed.kind).toBe('credential');
      if (parsed.kind !== 'credential') throw new Error('unreachable');
      expect(parsed.credential).toBeInstanceOf(BearerCredential);
      expect(parsed.credential.scheme).toBe('bearer');
      expect(parsed.credential.reveal()).toBe(TOKEN);
      expect(Object.isFrozen(parsed)).toBe(true);
    }
  });

  test('credential: the token68 alphabet with trailing padding', () => {
    const token = 'abcXYZ019-._~+/==';
    const parsed = parseAuthorizationHeader(`Bearer ${token}`);
    if (parsed.kind !== 'credential') throw new Error('expected a credential');
    expect(parsed.credential.reveal()).toBe(token);
  });

  test('malformed: another scheme, a scheme alone, illegal characters, parameters, two tokens, a repeated header, a non-string', () => {
    const cases: unknown[] = [
      `Basic ${TOKEN}`,
      `Digest username="${TOKEN}"`,
      'Bearer',
      'Bearer ',
      `Bearer${TOKEN}`,
      `Bearer ${TOKEN} extra`,
      `Bearer ${TOKEN}!`,
      `Bearer =${TOKEN}`,
      'Bearer realm="fixora"',
      `Bearer ${TOKEN}\nBearer ${TOKEN}`,
      [`Bearer ${TOKEN}`, `Bearer ${TOKEN}`],
      42,
      true,
      { authorization: `Bearer ${TOKEN}` },
    ];
    for (const value of cases) {
      expect(parseAuthorizationHeader(value)).toEqual({ kind: 'malformed' });
    }
  });

  test('a value exactly at the safety bound parses; one character over is malformed', () => {
    const atBound = `Bearer ${'a'.repeat(MAX_AUTHORIZATION_HEADER_LENGTH - 'Bearer '.length)}`;
    expect(atBound.length).toBe(MAX_AUTHORIZATION_HEADER_LENGTH);
    expect(parseAuthorizationHeader(atBound).kind).toBe('credential');
    expect(parseAuthorizationHeader(`${atBound}a`)).toEqual({ kind: 'malformed' });
    expect(parseAuthorizationHeader(' '.repeat(MAX_AUTHORIZATION_HEADER_LENGTH + 1))).toEqual({
      kind: 'malformed',
    });
  });

  test('never throws, whatever it is handed', () => {
    const hostile = new Proxy(
      {},
      {
        get() {
          throw new Error('trap');
        },
        getPrototypeOf() {
          throw new Error('trap');
        },
      },
    );
    for (const value of [hostile, Symbol('token'), 10n, () => TOKEN, new Date(0)]) {
      expect(['absent', 'malformed']).toContain(parseAuthorizationHeader(value).kind);
    }
  });
});

describe('BearerCredential', () => {
  test('reveals only explicitly and redacts in every implicit conversion', () => {
    const credential = new BearerCredential(TOKEN);
    expect(credential.reveal()).toBe(TOKEN);
    expect(credential.scheme).toBe('bearer');
    expect(String(credential)).toBe('[REDACTED]');
    expect(JSON.stringify(credential)).toBe('{"scheme":"bearer","token":"[REDACTED]"}');
    expect(JSON.stringify({ nested: { credential } })).not.toContain(TOKEN);
    expect(inspect(credential)).toBe('BearerCredential [REDACTED]');
    expect(inspect({ nested: { credential } }, { depth: 5 })).not.toContain(TOKEN);
    expect(Object.keys(credential)).toEqual(['scheme']);
    expect(Object.getOwnPropertyNames(credential)).toEqual(['scheme']);
  });
});
