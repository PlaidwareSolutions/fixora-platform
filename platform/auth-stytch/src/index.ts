/*
 * The Stytch adapter of the `AuthenticationProvider` port (FIX-HO-001, decision D5) and the `stytch`
 * configuration section that selects it. Server-only; no vendor SDK; logs failed
 * provider calls by a closed outcome only.
 */
export {
  AUTH_PROVIDERS,
  STYTCH_ENVIRONMENTS,
  stytchSection,
  stytchSettingsFrom,
} from './config.js';
export type { StytchConfig, StytchSettings } from './config.js';
export {
  STYTCH_DEFAULT_TIMEOUT_MS,
  STYTCH_PROVIDER_NAME,
  STYTCH_SESSIONS_AUTHENTICATE_URLS,
  createStytchAuthenticationProvider,
} from './provider.js';
export type { StytchAuthenticationProviderOptions } from './provider.js';
export type { AuthProviderObservers } from './observe.js';
export { STYTCH_API_ORIGINS, createStytchServerSignInProvider } from './sign-in.js';
export type { StytchServerSignInOptions } from './sign-in.js';
