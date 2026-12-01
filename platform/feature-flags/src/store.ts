/**
 * @fixora/platform-feature-flags/store (FIX-PLAT-010).
 *
 * The PostgreSQL flag store and its governed write path: the `FlagSource` the backend bootstraps
 * compose (cached reads, off when unreadable), the staff list of the declared flags, and the three
 * commands of a rollout (propose, approve by a second person, decline), each with a reason and an
 * audit row, in the caller's transaction. The tables are `platform.feature_flags` (append-only
 * versioned states) and `platform.feature_flag_rollouts`. Server-only; it authorises nothing (the
 * route pipeline does) and publishes no event (OD-W9-18 A).
 */
export {
  FEATURE_FLAG_ERRORS,
  FEATURE_FLAG_NOT_DECLARED,
  FEATURE_FLAG_REASON_REQUIRED,
  FEATURE_FLAG_REQUEST_INVALID,
  FEATURE_FLAG_ROLLOUT_ALREADY_PROPOSED,
  FEATURE_FLAG_ROLLOUT_NOT_FOUND,
  FEATURE_FLAG_SECOND_PERSON_REQUIRED,
  FEATURE_FLAG_TRANSITION_NOT_ALLOWED,
  FEATURE_FLAG_PROPOSER_INELIGIBLE,
  FEATURE_FLAG_APPROVER_INELIGIBLE,
} from './store/errors.js';
export {
  FLAG_AUDIT_ACTIONS,
  FLAG_AUDIT_RESOURCE,
  createFlagCommands,
  rolloutDto,
  rulesDigest,
} from './store/commands.js';
export type {
  DecideFlagRolloutInput,
  FlagActor,
  FlagCommandResult,
  FlagCommands,
  FlagStaffGrants,
  FlagRolloutDto,
  ProposeFlagRolloutInput,
} from './store/commands.js';
export { createFlagReads } from './store/reads.js';
export type { FeatureFlagDto, FeatureFlagListDto } from './store/reads.js';
export {
  FLAG_CACHE_TTL_MS,
  POSTGRES_FLAG_SOURCE_NAME,
  createPostgresFlagSource,
} from './store/postgres-source.js';
export type { PostgresFlagSourceOptions } from './store/postgres-source.js';
