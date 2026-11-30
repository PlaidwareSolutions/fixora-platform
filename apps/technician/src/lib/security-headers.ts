/**
 * The security headers of every technician page response (FIX-HO-001 D10; Client & Experience
 * Standard section 30). Pure; the proxy applies them. No vendor is named here: the provider's
 * origins come from its adapter (`contentSecurityOrigins`).
 */

export interface SecurityHeaderOptions {
  readonly nonce: string;
  readonly apiOrigin: string;
  readonly provider: {
    readonly connect: readonly string[];
    readonly frame: readonly string[];
    readonly script: readonly string[];
  };
  /** The one storage origin evidence photos go to (FIX-TECH-010 D-6); nothing else is added to connect-src. */
  readonly storageOrigin?: string | undefined;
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
    `connect-src ${unique([
      "'self'",
      options.apiOrigin,
      ...options.provider.connect,
      ...(options.storageOrigin === undefined ? [] : [options.storageOrigin]),
    ])}`,
    `frame-src ${frame}`,
    // FIX-TECH-015 D11: the one worker is this origin's `/sw.js`, stated explicitly rather than
    // inherited from script-src; it also keeps any worker or manifest of another origin out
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
    'referrer-policy': 'strict-origin-when-cross-origin',
    'permissions-policy': 'camera=(), microphone=(), geolocation=()',
    'cache-control': 'no-store',
  });
}
