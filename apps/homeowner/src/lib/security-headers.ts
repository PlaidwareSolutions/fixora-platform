/**
 * The security headers of every homeowner page response (FIX-HO-001 D10; Client & Experience
 * Standard section 30). Pure; the proxy applies them. No vendor is named here: the provider's
 * origins come from its adapter (`contentSecurityOrigins`).
 */

export interface SecurityHeaderOptions {
  readonly nonce: string;
  readonly apiOrigin: string;
  /** The one storage origin uploads go to (FIX-HO-005); nothing else is added to connect-src. */
  readonly storageOrigin?: string | undefined;
  /**
   * True only for the capture page: the one page that may use the camera and microphone (m-2), and
   * the one that may play a clip from its own memory (`media-src blob:`, the preview of a file the
   * person just recorded or chose; it reaches no network).
   */
  readonly allowCapture?: boolean;
  readonly provider: {
    readonly connect: readonly string[];
    readonly frame: readonly string[];
    readonly script: readonly string[];
  };
  /**
   * True only for a page whose address carries a token (the password reset page, FIX-HO-021) or
   * another party's words (the card provider's return to the payment page, FIX-HO-013): no
   * `Referer` leaves it at all, not even its origin.
   */
  readonly carriesToken?: boolean;
  /** Next's development runtime needs `'unsafe-eval'`; never in a built app. */
  readonly developmentRuntime: boolean;
}

const NONCE = /^[A-Za-z0-9+/=]{16,128}$/;

export function contentSecurityPolicy(options: SecurityHeaderOptions): string {
  if (!NONCE.test(options.nonce)) throw new TypeError('securityHeaders: the nonce must be base64');
  const unique = (values: readonly string[]): string => [...new Set(values)].join(' ');
  const script = unique([
    "'self'",
    `'nonce-${options.nonce}'`,
    "'strict-dynamic'",
    ...options.provider.script,
    ...(options.developmentRuntime ? ["'unsafe-eval'"] : []),
  ]);
  const frame = options.provider.frame.length === 0 ? "'none'" : unique(options.provider.frame);
  return [
    "default-src 'self'",
    `script-src ${script}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    ...(options.allowCapture === true ? ["media-src 'self' blob:"] : []),
    `connect-src ${unique([
      "'self'",
      options.apiOrigin,
      ...(options.storageOrigin === undefined ? [] : [options.storageOrigin]),
      ...options.provider.connect,
    ])}`,
    `frame-src ${frame}`,
    // FIX-HO-018: the one worker is this origin's `/sw.js`. Stated explicitly rather than inherited
    // from script-src, whose 'strict-dynamic' treatment of workers is not the same in every browser;
    // it also keeps any worker from another origin out
    "worker-src 'self'",
    "manifest-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
    ...(options.developmentRuntime ? [] : ['upgrade-insecure-requests']),
  ].join('; ');
}

export function securityHeaders(options: SecurityHeaderOptions): Readonly<Record<string, string>> {
  return Object.freeze({
    'content-security-policy': contentSecurityPolicy(options),
    'x-content-type-options': 'nosniff',
    'referrer-policy':
      options.carriesToken === true ? 'no-referrer' : 'strict-origin-when-cross-origin',
    'permissions-policy':
      options.allowCapture === true
        ? 'camera=(self), microphone=(self), geolocation=()'
        : 'camera=(), microphone=(), geolocation=()',
    'cache-control': 'no-store',
  });
}
