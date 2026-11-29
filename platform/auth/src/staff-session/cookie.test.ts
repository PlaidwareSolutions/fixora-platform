import { describe, expect, it } from 'vitest';

import { clearedCookie, readCookie, sessionCookie } from './cookie.js';

const KEY = 'a'.repeat(43);
const NAME = '__Host-fixora-ops';

describe('the staff session cookie (FIX-SEC-005 D5)', () => {
  it('is host-only, Secure, HttpOnly, SameSite=Strict with the given lifetime', () => {
    expect(sessionCookie(NAME, KEY, 120)).toBe(
      `${NAME}=${KEY}; Path=/; Max-Age=120; Secure; HttpOnly; SameSite=Strict`,
    );
  });

  it('is removed with Max-Age=0 and the same attributes', () => {
    expect(clearedCookie(NAME)).toBe(
      `${NAME}=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Strict`,
    );
  });

  it('refuses a name without the __Host- prefix, a value that is not a store key, a lifetime under a second', () => {
    expect(() => sessionCookie('fixora-ops', KEY, 1)).toThrow(TypeError);
    expect(() => sessionCookie(NAME, 'short', 1)).toThrow(TypeError);
    expect(() => sessionCookie(NAME, `${KEY.slice(1)};`, 1)).toThrow(TypeError);
    expect(() => sessionCookie(NAME, KEY, 0)).toThrow(TypeError);
    expect(() => sessionCookie(NAME, KEY, 1.5)).toThrow(TypeError);
  });

  it('reads exactly one well-formed value and nothing else', () => {
    expect(readCookie(`other=1; ${NAME}=${KEY}`, NAME)).toBe(KEY);
    expect(readCookie(null, NAME)).toBeUndefined();
    expect(readCookie('', NAME)).toBeUndefined();
    expect(readCookie(`${NAME}=${KEY}; ${NAME}=${'b'.repeat(43)}`, NAME)).toBeUndefined();
    expect(readCookie(`${NAME}=not-a-key`, NAME)).toBeUndefined();
    expect(readCookie(`x${NAME}=${KEY}`, NAME)).toBeUndefined();
  });
});
