import type { FlagDefinition } from '@fixora/platform-feature-flags';

/**
 * The feature flags `fixora-api` declares (FIX-PLAT-010 D-5): only these can hold a stored state,
 * be proposed or approved, be listed, or be read by the PostgreSQL source. None is declared yet: a
 * requirement that gates a code path behind a flag declares it with `defineFlag` in its own package
 * and adds it here (and to the worker's list when the worker resolves it). Until then every rollout
 * is refused `FEATURE_FLAG_NOT_DECLARED` and the staff list is empty.
 */
export const FLAG_DEFINITIONS: readonly FlagDefinition[] = Object.freeze([]);
