/**
 * The staff session cookie (FIX-SEC-005 D5): a host-only, `Secure`, `HttpOnly`, `SameSite=Strict`
 * cookie on the application's own origin whose value is an opaque random key of the server-side
 * session store. It carries no provider token. The `__Host-` prefix makes the browser refuse it
 * unless it is `Secure`, has `Path=/` and no `Domain`, so no other host of the zone can set or read it.
 */

const NAME = /^__Host-[a-z][a-z0-9-]{0,31}$/;
/** The value the store issues: 43 base64url characters (32 random bytes). */
const VALUE = /^[A-Za-z0-9_-]{43}$/;

export function assertCookieName(name: string): void {
  if (!NAME.test(name)) {
    throw new TypeError('staff session: the cookie name must be a short __Host- name');
  }
}

/** The `Set-Cookie` value that stores `value` for `maxAgeSeconds` (at least one second). */
export function sessionCookie(name: string, value: string, maxAgeSeconds: number): string {
  assertCookieName(name);
  if (!VALUE.test(value)) throw new TypeError('staff session: the cookie value is not a store key');
  if (!Number.isSafeInteger(maxAgeSeconds) || maxAgeSeconds < 1) {
    throw new TypeError('staff session: the cookie lifetime must be a positive whole second count');
  }
  return `${name}=${value}; Path=/; Max-Age=${String(maxAgeSeconds)}; Secure; HttpOnly; SameSite=Strict`;
}

/** The `Set-Cookie` value that removes the cookie at once. */
export function clearedCookie(name: string): string {
  assertCookieName(name);
  return `${name}=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Strict`;
}

/**
 * The value of the named cookie in a `Cookie` request header, or `undefined` when it is absent,
 * repeated (a planted duplicate is never guessed between) or not a store key.
 */
export function readCookie(header: string | null, name: string): string | undefined {
  if (header === null || header === '') return undefined;
  let found: string | undefined;
  let count = 0;
  for (const part of header.split(';')) {
    const at = part.indexOf('=');
    if (at < 0) continue;
    if (part.slice(0, at).trim() !== name) continue;
    count += 1;
    found = part.slice(at + 1).trim();
  }
  if (count !== 1 || found === undefined || !VALUE.test(found)) return undefined;
  return found;
}
