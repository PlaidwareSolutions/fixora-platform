/**
 * The settings the browser receives (FIX-OPSW-001 D9), derived from the public configuration and
 * validated against the composition rules: the fixture adapter only in development, the identity
 * provider only with its public token, an https API origin outside development. Without a provider
 * the app is not configured and says so; it never guesses. A pure module: the server builds it,
 * the client receives it as props.
 */

export type AuthProviderSetting = 'none' | 'fixture' | 'stytch';

export interface ClientSettings {
  readonly appEnv: 'development' | 'staging' | 'production';
  /** False when sign-in is not configured: the app shows "sign-in is not available" and calls nothing. */
  readonly configured: boolean;
  readonly apiBaseUrl?: string;
  readonly authProvider: AuthProviderSetting;
  readonly providerPublicToken?: string;
  /**
   * The one origin evidence links point at (FIX-OPSW-005 D10); absent: media is not shown in the
   * browser. Added to `img-src` and `media-src` only.
   */
  readonly evidenceOrigin?: string;
  readonly client: { readonly app: string; readonly version: string; readonly buildId: string };
}

export interface SettingsInput {
  readonly PUBLIC_APP_ENV: ClientSettings['appEnv'];
  readonly PUBLIC_API_BASE_URL?: string | undefined;
  readonly PUBLIC_AUTH_PROVIDER?: AuthProviderSetting | undefined;
  readonly PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN?: string | undefined;
  readonly PUBLIC_EVIDENCE_ORIGIN?: string | undefined;
  readonly SERVICE_VERSION: string;
}

/** An https origin (http on loopback in development) with no path; absent when not set. */
function originOf(value: string | undefined, development: boolean): string | undefined {
  if (value === undefined || value === '') return undefined;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('PUBLIC_EVIDENCE_ORIGIN must be an absolute URL');
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(development && loopback && url.protocol === 'http:')) {
    throw new Error('PUBLIC_EVIDENCE_ORIGIN must be https (http only on loopback in development)');
  }
  // a plain host name or address: no wildcard, no unusual characters, no path to strip
  if ((!loopback && !/^[a-z0-9.-]+$/.test(url.hostname)) || url.pathname !== '/') {
    throw new Error('PUBLIC_EVIDENCE_ORIGIN must be an origin: a host name and no path');
  }
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') {
    throw new Error(
      'PUBLIC_EVIDENCE_ORIGIN must be an origin without credentials, query or fragment',
    );
  }
  return url.origin;
}

const VERSION = /^[A-Za-z0-9._:+/-]{1,128}$/;

export function clientSettingsFrom(input: SettingsInput): ClientSettings {
  const development = input.PUBLIC_APP_ENV === 'development';
  const provider = input.PUBLIC_AUTH_PROVIDER ?? 'none';
  const version = VERSION.test(input.SERVICE_VERSION) ? input.SERVICE_VERSION : 'unknown';
  const client = Object.freeze({ app: 'operations-web', version, buildId: version });
  if (provider === 'none') {
    return Object.freeze({
      appEnv: input.PUBLIC_APP_ENV,
      configured: false,
      authProvider: 'none' as const,
      client,
    });
  }
  if (input.PUBLIC_API_BASE_URL === undefined) {
    throw new Error('PUBLIC_API_BASE_URL is required when a sign-in provider is configured');
  }
  let api: URL;
  try {
    api = new URL(input.PUBLIC_API_BASE_URL);
  } catch {
    throw new Error('PUBLIC_API_BASE_URL must be an absolute URL');
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(api.hostname);
  if (api.protocol !== 'https:' && !(development && loopback && api.protocol === 'http:')) {
    throw new Error('PUBLIC_API_BASE_URL must be https (http only on loopback in development)');
  }
  const evidenceOrigin = originOf(input.PUBLIC_EVIDENCE_ORIGIN, development);
  if (provider === 'fixture' && !development) {
    throw new Error('PUBLIC_AUTH_PROVIDER=fixture is refused outside PUBLIC_APP_ENV=development');
  }
  if (provider === 'stytch' && input.PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN === undefined) {
    throw new Error('PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN is required for the identity provider');
  }
  return Object.freeze({
    appEnv: input.PUBLIC_APP_ENV,
    configured: true,
    apiBaseUrl: api.origin,
    authProvider: provider,
    ...(evidenceOrigin === undefined ? {} : { evidenceOrigin }),
    ...(provider === 'stytch' && input.PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN !== undefined
      ? { providerPublicToken: input.PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN }
      : {}),
    client,
  });
}
