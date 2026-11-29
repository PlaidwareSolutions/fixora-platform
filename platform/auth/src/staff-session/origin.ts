/**
 * The CSRF control of the staff backend-for-frontend (FIX-SEC-005 D6): every request that may change
 * state (any method but `GET` and `HEAD`) must name the application's own configured origin in
 * `Origin`, and, when the browser sends `Sec-Fetch-Site`, say `same-origin`. A missing `Origin` on such
 * a request is refused. `SameSite=Strict` on the cookie is the second layer, not the only one.
 */

const SAFE_METHODS = new Set(['GET', 'HEAD']);

/** The configured application origin, normalised; throws on anything that is not a plain origin. */
export function applicationOrigin(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new TypeError('staff session: the application origin must be an absolute URL');
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    throw new TypeError('staff session: the application origin must be https (http on loopback)');
  }
  if (
    url.pathname !== '/' ||
    url.search !== '' ||
    url.hash !== '' ||
    url.username !== '' ||
    url.password !== '' ||
    value.endsWith('/')
  ) {
    throw new TypeError('staff session: the application origin must be an origin with no path');
  }
  return url.origin;
}

/** True when the request may proceed: a safe method, or the exact same-origin evidence. */
export function sameOriginRequest(request: Request, origin: string): boolean {
  if (SAFE_METHODS.has(request.method.toUpperCase())) return true;
  const sent = request.headers.get('origin');
  if (sent === null || sent !== origin) return false;
  const site = request.headers.get('sec-fetch-site');
  return site === null || site === 'same-origin';
}
