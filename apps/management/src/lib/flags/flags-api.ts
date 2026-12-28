import type {
  FeatureFlagListResponse,
  FeatureFlagRolloutResponse,
  FeatureFlagRule,
} from '@fixora/api-client';
import { refusedWith } from '@fixora/staff-shell';

import {
  type CommandDeps,
  type CommandResult,
  keyed,
  readWith,
  submit,
  submitRepeatable,
} from '../commands/command-api';
import { type FlagRefusal, flagRefusalOf } from './refusals';

/**
 * Every call the feature flag screen makes (FIX-MGMT-006 D-2): the four FIX-PLAT-010 staff routes
 * under `/api/v1/manage/feature-flags`, through the shared command layer. The list takes no key.
 * Each command takes one key per submission, reused on a retry of the same body, so a step-up resend
 * is the same request (FIX-API-003). Propose and approve are staff power actions; a decline is not.
 */

export type FlagsResult<T> = CommandResult<T, FlagRefusal>;

export const FLAGS_SCOPE = 'flags';

export const readFlags = (deps: CommandDeps): Promise<FlagsResult<FeatureFlagListResponse>> =>
  readWith(deps, flagRefusalOf, (correlationId) =>
    deps.api.call('listFeatureFlags', { correlationId }),
  );

/** What is proposed: the full rule list, or a rollback to the version before the current one. */
export type FlagProposal =
  | { readonly kind: 'change'; readonly rules: readonly FeatureFlagRule[] }
  | { readonly kind: 'rollback' };

/**
 * A proposal against the version the screen read (D-9): `expected_version` is that version, absent
 * only when the flag has no state (version 0, its first version).
 */
export function proposeRollout(
  deps: CommandDeps,
  flagKey: string,
  version: number,
  proposal: FlagProposal,
  reason: string,
): Promise<FlagsResult<FeatureFlagRolloutResponse>> {
  const body = {
    kind: proposal.kind,
    ...(version === 0 ? {} : { expected_version: version }),
    ...(proposal.kind === 'change' ? { rules: proposal.rules } : {}),
    reason,
  };
  return submitRepeatable(
    deps,
    flagRefusalOf,
    refusedWith('FEATURE_FLAG_ROLLOUT_ALREADY_PROPOSED'),
    `${FLAGS_SCOPE}:propose:${flagKey}`,
    // a rollback asks for the version before the current one, so the version names what is asked for
    proposal.kind === 'change' ? proposal : { ...proposal, version },
    body,
    (intent) =>
      deps.api.call('proposeFeatureFlagRollout', { params: { flagKey }, body, ...keyed(intent) }),
  );
}

export function decideRollout(
  deps: CommandDeps,
  decision: 'approve' | 'decline',
  rollout: Pick<FeatureFlagRolloutResponse, 'flag_key' | 'feature_flag_rollout_id'>,
  reason: string,
): Promise<FlagsResult<FeatureFlagRolloutResponse>> {
  const body = { reason };
  const params = { flagKey: rollout.flag_key, rolloutId: rollout.feature_flag_rollout_id };
  const scope = `${FLAGS_SCOPE}:${decision}:${rollout.feature_flag_rollout_id}`;
  return submit(deps, flagRefusalOf, scope, body, (intent) =>
    decision === 'approve'
      ? deps.api.call('approveFeatureFlagRollout', { params, body, ...keyed(intent) })
      : deps.api.call('declineFeatureFlagRollout', { params, body, ...keyed(intent) }),
  );
}
