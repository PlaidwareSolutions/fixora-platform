/**
 * @fixora/platform-feature-flags (FIX-PLAT-007; the catalog FIX-PLAT-010).
 *
 * Feature flag resolution for the backend deployables: release control, never authority
 * (Architecture Constitution section 13). A flag is declared once with `defineFlag` and carries no
 * default; its rollout rules arrive through the `FlagSource` port; `resolveFlag` is pure,
 * deterministic and off by default, with stable percentage buckets, and returns a frozen
 * resolution with its reason. The catalog names the flags a process declares (FIX-PLAT-010). This
 * entry stays data-free: the PostgreSQL store, its cached source and the governed write path are on
 * `./store` (FIX-PLAT-010); no environment variable, event or client delivery exists. The in-memory
 * source is on `./testing` only.
 */
export { MAX_FLAG_KEY_LENGTH, defineFlag, isFlagDefinition } from './definition.js';
export type { FlagDefinition } from './definition.js';
export { createFlagCatalog } from './catalog.js';
export type { FlagCatalog } from './catalog.js';
export { TARGET_ATTRIBUTES } from './state.js';
export type { FlagRule, FlagState, FlagTarget, TargetAttribute } from './state.js';
export type { FlagSource } from './source.js';
export { RESOLUTION_REASONS, resolveFlag, rolloutBucket } from './resolve.js';
export type {
  FlagContext,
  FlagResolution,
  ResolutionReason,
  ResolveFlagDependencies,
  ResolveFlagInput,
} from './resolve.js';
