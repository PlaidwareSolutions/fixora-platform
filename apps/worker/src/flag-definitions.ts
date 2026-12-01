import type { FlagDefinition } from '@fixora/platform-feature-flags';

/**
 * The feature flags `fixora-worker` declares (FIX-PLAT-010 D-5): only these can be read by the
 * PostgreSQL source of this process. None is declared yet: a requirement that gates a consumer or
 * job code path behind a flag declares it with `defineFlag` in its own package and adds it here (and
 * to `apps/api/src/flag-definitions.ts` so staff can roll it out).
 */
export const FLAG_DEFINITIONS: readonly FlagDefinition[] = Object.freeze([]);
