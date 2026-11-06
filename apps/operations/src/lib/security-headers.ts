/**
 * The security headers of every operations page response (FIX-OPSW-001 D11; Client & Experience
 * Standard section 30). Pure; the proxy applies them. No vendor is named here: the provider's
 * origins come from its adapter (`contentSecurityOrigins`). Without a configured API origin there is
 * nothing for `connect-src` to add.
 */

export interface SecurityHeaderOptions {
  readonly nonce: string;
  readonly apiOrigin?: string | undefined;
  /** The storage origin of the signed evidence links (FIX-OPSW-005 D10): `img-src` and `media-src` only. */
  readonly evidenceOrigin?: string | undefined;
  readonly provider: {
    readonly connect: readonly string[];
    readonly frame: readonly string[];
    readonly script: readonly string[];
  };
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
  const evidence = options.evidenceOrigin === undefined ? [] : [options.evidenceOrigin];
  const frame = options.provider.frame.length === 0 ? "'none'" : unique(options.provider.frame);
  return [
    "default-src 'self'",
    `script-src ${script}`,
    "style-src 'self' 'unsafe-inline'",
    `img-src ${unique(["'self'", 'data:', ...evidence])}`,
    `media-src ${unique(["'self'", ...evidence])}`,
    "font-src 'self'",
    `connect-src ${unique([
      "'self'",
      ...(options.apiOrigin === undefined ? [] : [options.apiOrigin]),
      ...options.provider.connect,
    ])}`,
    `frame-src ${frame}`,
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
    'x-robots-tag': 'noindex, nofollow',
  });
}
