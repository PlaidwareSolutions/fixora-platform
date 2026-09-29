/**
 * @fixora/platform-config/public, public entry (FIX-PLAT-001).
 *
 * The public configuration contract: `PUBLIC_*` keys only, never a secret. This entry point
 * deliberately exposes no server API: no `defineSection`, no `loadServerConfig`, no
 * `SecretValue`, no server runtime section. A browser-facing module that imports this entry has no
 * route to server configuration. The structural test in `public.test.ts` holds that list.
 */
export { CONFIG_CODES, ConfigError, formatFinding } from './error.js';
export type { ConfigCode, ConfigFinding } from './error.js';
export { ConfigField, field } from './fields.js';
export type { FieldOptions, FieldValue, IntegerOptions, Presence } from './fields.js';
export { PUBLIC_PREFIX, definePublicSection } from './section.js';
export type {
  PublicField,
  PublicFieldMap,
  PublicKey,
  PublicSection,
  SectionValues,
} from './section.js';
export type { ConfigSource } from './load.js';
export { loadPublicConfig } from './public-loader.js';
export type { LoadPublicConfigInput, LoadedPublicConfig, PublicConfig } from './public-loader.js';
export { APP_ENVIRONMENTS } from './environments.js';
export type { AppEnvironment } from './environments.js';
export { publicRuntimeSection } from './sections/public-runtime.js';
export type { PublicRuntimeConfig } from './sections/public-runtime.js';
export type { ConfigKeySummary, ConfigSummary } from './summary.js';
