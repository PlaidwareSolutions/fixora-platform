/**
 * The settings the browser receives (FIX-CON-001 D-1), derived from the public configuration and
 * validated against the composition rules: the fixture adapter only in development, the identity
 * provider only with its public token, an https API origin outside development. A pure module: the
 * server builds it, the client receives it as props.
 */

export type AuthProviderSetting = 'none' | 'fixture' | 'stytch';

export interface ClientSettings {
  readonly appEnv: 'development' | 'staging' | 'production';
  readonly apiBaseUrl: string;
  readonly authProvider: AuthProviderSetting;
  readonly providerPublicToken?: string;
  /** The session length asked of the provider, in minutes; undecided for a contractor (OD-CON-001-01). */
  readonly sessionMinutes?: number;
  /** The one origin a signed document upload goes to (FIX-CON-005); absent: the upload is not offered. */
  readonly storageOrigin?: string;
  /** Where an organization invitation link is handed to (the technician app); absent when not configured. */
  readonly technicianAppOrigin?: string;
  readonly client: { readonly app: string; readonly version: string; readonly buildId: string };
}

export interface SettingsInput {
  readonly PUBLIC_APP_ENV: ClientSettings['appEnv'];
  readonly PUBLIC_API_BASE_URL: string;
  readonly PUBLIC_AUTH_PROVIDER: AuthProviderSetting;
  readonly PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN?: string | undefined;
  readonly PUBLIC_SESSION_MINUTES?: number | undefined;
  readonly PUBLIC_STORAGE_ORIGIN?: string | undefined;
  readonly PUBLIC_TECHNICIAN_APP_ORIGIN?: string | undefined;
  readonly SERVICE_VERSION: string;
}

const VERSION = /^[A-Za-z0-9._:+/-]{1,128}$/;

export function clientSettingsFrom(input: SettingsInput): ClientSettings {
  const development = input.PUBLIC_APP_ENV === 'development';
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
  if (input.PUBLIC_AUTH_PROVIDER === 'fixture' && !development) {
    throw new Error('PUBLIC_AUTH_PROVIDER=fixture is refused outside PUBLIC_APP_ENV=development');
  }
  if (
    input.PUBLIC_AUTH_PROVIDER === 'stytch' &&
    input.PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN === undefined
  ) {
    throw new Error('PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN is required for the identity provider');
  }
  let technician: string | undefined;
  if (input.PUBLIC_TECHNICIAN_APP_ORIGIN !== undefined) {
    let url: URL;
    try {
      url = new URL(input.PUBLIC_TECHNICIAN_APP_ORIGIN);
    } catch {
      throw new Error('PUBLIC_TECHNICIAN_APP_ORIGIN must be an absolute URL');
    }
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (url.protocol !== 'https:' && !(development && local && url.protocol === 'http:')) {
      throw new Error(
        'PUBLIC_TECHNICIAN_APP_ORIGIN must be https (http only on loopback in development)',
      );
    }
    technician = url.origin;
  }
  let storageOrigin: string | undefined;
  if (input.PUBLIC_STORAGE_ORIGIN !== undefined && input.PUBLIC_STORAGE_ORIGIN !== '') {
    let storage: URL;
    try {
      storage = new URL(input.PUBLIC_STORAGE_ORIGIN);
    } catch {
      throw new Error('PUBLIC_STORAGE_ORIGIN must be an absolute URL');
    }
    const storageLoopback = ['localhost', '127.0.0.1', '[::1]'].includes(storage.hostname);
    if (storage.protocol !== 'https:' && !(development && storageLoopback)) {
      throw new Error('PUBLIC_STORAGE_ORIGIN must be https (http only on loopback in development)');
    }
    storageOrigin = storage.origin;
  }
  const version = VERSION.test(input.SERVICE_VERSION) ? input.SERVICE_VERSION : 'unknown';
  return Object.freeze({
    appEnv: input.PUBLIC_APP_ENV,
    apiBaseUrl: api.origin,
    authProvider: input.PUBLIC_AUTH_PROVIDER,
    ...(input.PUBLIC_AUTH_PROVIDER === 'stytch' &&
    input.PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN !== undefined
      ? { providerPublicToken: input.PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN }
      : {}),
    ...(input.PUBLIC_SESSION_MINUTES === undefined
      ? {}
      : { sessionMinutes: input.PUBLIC_SESSION_MINUTES }),
    ...(storageOrigin === undefined ? {} : { storageOrigin }),
    ...(technician === undefined ? {} : { technicianAppOrigin: technician }),
    client: Object.freeze({ app: 'contractor-web', version, buildId: version }),
  });
}
