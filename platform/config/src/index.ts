/**
 * @fixora/platform-config, server entry (FIX-PLAT-001).
 *
 * Typed, fail-fast configuration for the server side of every deployable. A deployable declares
 * nothing here: it composes the sections its platform capabilities export and calls
 * `loadServerConfig` once at startup. Public configuration has its own entry point,
 * `@fixora/platform-config/public`, which exposes none of the server APIs below.
 */
export { CONFIG_CODES, ConfigError, formatFinding } from './error.js';
export type { ConfigCode, ConfigFinding } from './error.js';
export { ConfigField, field } from './fields.js';
export type { FieldOptions, FieldValue, IntegerOptions, Presence } from './fields.js';
export { SecretValue } from './secret.js';
export { PUBLIC_PREFIX, defineSection } from './section.js';
export type { FieldMap, Section, SectionValues } from './section.js';
export type { ConfigSource } from './load.js';
export { loadServerConfig } from './server.js';
export type { LoadServerConfigInput, LoadedServerConfig, ServerConfig } from './server.js';
export { APP_ENVIRONMENTS, NODE_ENVIRONMENTS } from './environments.js';
export type { AppEnvironment, NodeEnvironment } from './environments.js';
export { runtimeSection } from './sections/runtime.js';
export type { RuntimeConfig } from './sections/runtime.js';
export type { ConfigKeySummary, ConfigSummary } from './summary.js';
