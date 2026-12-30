import { buildIdentityFrom } from './pwa/identity';

/**
 * The settings the browser receives (FIX-HO-001 D7, reused by FIX-TECH-001 D2), derived from the public configuration and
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
  /** The one storage origin evidence photos go to (FIX-TECH-010 D-6); unset, no upload is offered. */
  readonly storageOrigin?: string;
  /** FIX-TECH-023 D-1: whether the parts screen offers to read a label from a photo. */
  readonly labelPhoto: boolean;
  readonly client: { readonly app: string; readonly version: string; readonly buildId: string };
  /** FIX-TECH-015 D9: the rest of the build identity (section 11), shown in "About this app". */
  readonly release: { readonly deployedAt: string; readonly apiContractRange: string };
  /** FIX-TECH-015: true when the server runs a built app (`next start`); `next dev` registers no worker. */
  readonly serviceWorkerRuntime: boolean;
}

export interface SettingsInput {
  readonly PUBLIC_APP_ENV: ClientSettings['appEnv'];
  readonly PUBLIC_API_BASE_URL: string;
  readonly PUBLIC_AUTH_PROVIDER: AuthProviderSetting;
  readonly PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN?: string | undefined;
  readonly PUBLIC_STORAGE_ORIGIN?: string | undefined;
  readonly PUBLIC_LABEL_PHOTO?: 'off' | 'on' | undefined;
  readonly SERVICE_VERSION: string;
  /** FIX-TECH-015: Next's build id (`.next/BUILD_ID`); absent in tests and before a build. */
  readonly BUILD_ID?: string | undefined;
  /** FIX-TECH-015: when this build was made (ISO-8601, the `next build` output's time). */
  readonly DEPLOYED_AT?: string | undefined;
  /** FIX-TECH-015: the server runs a production build. */
  readonly BUILT_RUNTIME?: boolean | undefined;
}

const VERSION = /^[A-Za-z0-9._:+/-]{1,128}$/;
/** A host name of letters, digits, dots and hyphens only (FIX-TECH-010 review m5). */
const PLAIN_HOST = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/;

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
  // FIX-TECH-010 D-6 (the FIX-CON-005 copy): an origin only, https outside loopback development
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
    // review m5: an origin only, with a plain host name (no wildcard or CSP punctuation reaches the
    // connect-src), and nothing after it: no path, query, fragment or credentials
    if (!storageLoopback && !PLAIN_HOST.test(storage.hostname)) {
      throw new Error(
        'PUBLIC_STORAGE_ORIGIN must name a plain host (letters, digits, dots, hyphens)',
      );
    }
    if (
      storage.username !== '' ||
      storage.password !== '' ||
      storage.search !== '' ||
      storage.hash !== '' ||
      storage.pathname !== '/' ||
      /[?#]/.test(input.PUBLIC_STORAGE_ORIGIN)
    ) {
      throw new Error(
        'PUBLIC_STORAGE_ORIGIN must be an origin only (no path, query, fragment or credentials)',
      );
    }
    storageOrigin = storage.origin;
  }
  const labelPhoto = input.PUBLIC_LABEL_PHOTO === 'on';
  if (labelPhoto && !development) {
    // OD-W12-04: the server reads a technician's photo as synthetic test data in development only
    throw new Error('PUBLIC_LABEL_PHOTO=on is refused outside PUBLIC_APP_ENV=development');
  }
  const version = VERSION.test(input.SERVICE_VERSION) ? input.SERVICE_VERSION : 'unknown';
  const identity = buildIdentityFrom({
    version,
    buildId: input.BUILD_ID,
    deployedAt: input.DEPLOYED_AT,
  });
  return Object.freeze({
    appEnv: input.PUBLIC_APP_ENV,
    apiBaseUrl: api.origin,
    authProvider: input.PUBLIC_AUTH_PROVIDER,
    ...(input.PUBLIC_AUTH_PROVIDER === 'stytch' &&
    input.PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN !== undefined
      ? { providerPublicToken: input.PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN }
      : {}),
    ...(storageOrigin === undefined ? {} : { storageOrigin }),
    labelPhoto,
    // FIX-TECH-015 D9: `b` + Next's build id when there is one; the release identifier otherwise
    client: Object.freeze({
      app: identity.appName,
      version,
      buildId: identity.buildId === 'unknown' ? version : identity.buildId,
    }),
    release: Object.freeze({
      deployedAt: identity.deployedAt,
      apiContractRange: identity.supportedApiContractRange,
    }),
    serviceWorkerRuntime: input.BUILT_RUNTIME === true,
  });
}
