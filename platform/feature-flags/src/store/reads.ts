import type { Database } from '@fixora/platform-database';

import type { FlagCatalog } from '../catalog.js';
import type { FlagRule } from '../state.js';
import { type FlagRolloutDto, rolloutDto } from './commands.js';
import { flagStore } from './repository.js';

/**
 * The staff list of the declared flags (FIX-PLAT-010 D-11): every flag in the catalog, in key
 * order, with its current version and rules (version 0 and no rules when it has no state, which
 * resolves off) and its open rollout, if any (a list of at most one). A stored state of a key no package declares is never
 * listed. One transaction on the pool it is given that runs SELECTs only; nothing is written (the
 * database package offers no READ ONLY mode, so this is held by the statements, not the session).
 */

export interface FeatureFlagDto {
  readonly flag_key: string;
  readonly owner: string;
  readonly description: string;
  /** 0 when the flag has no state (it resolves off, `no-state`). */
  readonly version: number;
  readonly rules: readonly FlagRule[];
  readonly updated_at: string | null;
  /** The open (PROPOSED) rollout, if any: at most one per flag. */
  readonly open_rollouts: readonly FlagRolloutDto[];
}

export interface FeatureFlagListDto {
  readonly feature_flags: readonly FeatureFlagDto[];
}

export function createFlagReads(options: {
  readonly database: Database;
  readonly catalog: FlagCatalog;
}): { listFeatureFlags(): Promise<FeatureFlagListDto> } {
  const { database, catalog } = options;
  return Object.freeze({
    listFeatureFlags: () =>
      database.transaction(async (tx) => {
        const keys = catalog.flags.map((flag) => flag.key);
        const states = await flagStore.currentStates(tx, keys);
        const open = await flagStore.openRollouts(tx, keys);
        return Object.freeze({
          feature_flags: Object.freeze(
            catalog.flags.map((flag) => {
              const state = states.get(flag.key);
              const rollout = open.get(flag.key);
              return Object.freeze({
                flag_key: flag.key,
                owner: flag.owner,
                description: flag.description,
                version: state?.version ?? 0,
                rules: state?.rules ?? Object.freeze([]),
                updated_at: state === undefined ? null : state.createdAt.toISOString(),
                open_rollouts: Object.freeze(rollout === undefined ? [] : [rolloutDto(rollout)]),
              });
            }),
          ),
        });
      }),
  });
}
