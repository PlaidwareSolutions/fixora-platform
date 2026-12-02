import type {
  AiRolloutListResponse,
  AiRolloutResponse,
  AiVersionListResponse,
  ModelVersionRegistrationResponse,
  PromptVersionRegistrationResponse,
  RuleVersionRegistrationResponse,
} from '@fixora/api-client';

import {
  type CommandDeps,
  type CommandResult,
  keyed,
  readWith,
  submit,
} from '../commands/command-api';
import { type AiRefusal, aiRefusalOf } from './refusals';
import type { ContentDraft, ModelDraft, VersionSet } from './versions';

/**
 * Every call the AI versions screen makes (FIX-MGMT-007 D-2): the eight FIX-DIAG-011 staff routes
 * under `/api/v1/manage/ai-versions` and `/api/v1/manage/ai-rollouts`, through the shared command
 * layer. The reads take no key. Each command takes one key per submission, reused on a retry of the
 * same body, so a step-up resend is the same request (FIX-API-003). Register, propose and approve
 * are staff power actions; a decline is not.
 */

export type AiResult<T> = CommandResult<T, AiRefusal>;

export const AI_SCOPE = 'ai';

/** What the screen shows: this environment's rollouts and the registered versions they name. */
export interface AiView {
  readonly rollouts: AiRolloutListResponse;
  readonly versions: AiVersionListResponse;
}

/** Both reads, or the first refusal: a set is never shown without the versions that name it. */
export async function readAi(deps: CommandDeps): Promise<AiResult<AiView>> {
  const rollouts = await readWith(deps, aiRefusalOf, (correlationId) =>
    deps.api.call('listAiRollouts', { query: {}, correlationId }),
  );
  if (!rollouts.ok) return rollouts;
  const versions = await readWith(deps, aiRefusalOf, (correlationId) =>
    deps.api.call('listAiVersions', { correlationId }),
  );
  if (!versions.ok) return versions;
  return {
    ok: true,
    data: { rollouts: rollouts.data, versions: versions.data },
    replayed: false,
  };
}

/** What is proposed: a version set with its evidence reference, or a return to an earlier rollout. */
export type AiProposal =
  | { readonly kind: 'rollout'; readonly set: VersionSet; readonly evidenceReference: string }
  | { readonly kind: 'rollback'; readonly toRolloutId: string };

/**
 * A proposal against the active rollout the screen read (D-9): `expected_active_rollout_id` is
 * always sent, `null` when none was active, so a set that moved since is refused and read again.
 */
export function proposeAiRollout(
  deps: CommandDeps,
  activeRolloutId: string | null,
  proposal: AiProposal,
  reason: string,
): Promise<AiResult<AiRolloutResponse>> {
  const body =
    proposal.kind === 'rollout'
      ? {
          kind: 'rollout' as const,
          model_version_id: proposal.set.model_version_id,
          prompt_version_id: proposal.set.prompt_version_id,
          rule_version_id: proposal.set.rule_version_id,
          evidence_reference: proposal.evidenceReference,
          expected_active_rollout_id: activeRolloutId,
          reason,
        }
      : {
          kind: 'rollback' as const,
          rollback_to_rollout_id: proposal.toRolloutId,
          expected_active_rollout_id: activeRolloutId,
          reason,
        };
  return submit(deps, aiRefusalOf, `${AI_SCOPE}:propose:${proposal.kind}`, body, (intent) =>
    deps.api.call('proposeAiRollout', { body, ...keyed(intent) }),
  );
}

export function decideAiRollout(
  deps: CommandDeps,
  decision: 'approve' | 'decline',
  rollout: Pick<AiRolloutResponse, 'ai_rollout_id' | 'version'>,
  reason: string,
): Promise<AiResult<AiRolloutResponse>> {
  const body = { expected_version: rollout.version, reason };
  const params = { rolloutId: rollout.ai_rollout_id };
  const scope = `${AI_SCOPE}:${decision}:${rollout.ai_rollout_id}`;
  return submit(deps, aiRefusalOf, scope, body, (intent) =>
    decision === 'approve'
      ? deps.api.call('approveAiRollout', { params, body, ...keyed(intent) })
      : deps.api.call('declineAiRollout', { params, body, ...keyed(intent) }),
  );
}

/**
 * Registers a model version of the provider that runs now (D-10; AC-3): the provider is passed by
 * the screen from the active set, never typed.
 */
export function registerModel(
  deps: CommandDeps,
  providerKey: string,
  draft: ModelDraft,
  reason: string,
): Promise<AiResult<ModelVersionRegistrationResponse>> {
  const body = {
    provider_key: providerKey,
    model_key: draft.modelKey,
    version_label: draft.label,
    reason,
  };
  return submit(deps, aiRefusalOf, `${AI_SCOPE}:register:model`, body, (intent) =>
    deps.api.call('registerModelVersion', { body, ...keyed(intent) }),
  );
}

export function registerPrompt(
  deps: CommandDeps,
  draft: ContentDraft,
  reason: string,
): Promise<AiResult<PromptVersionRegistrationResponse>> {
  const body = {
    prompt_key: draft.key,
    version_number: Number(draft.number),
    content_checksum: draft.checksum,
    reason,
  };
  return submit(deps, aiRefusalOf, `${AI_SCOPE}:register:prompt`, body, (intent) =>
    deps.api.call('registerPromptVersion', { body, ...keyed(intent) }),
  );
}

export function registerRule(
  deps: CommandDeps,
  draft: ContentDraft,
  reason: string,
): Promise<AiResult<RuleVersionRegistrationResponse>> {
  const body = {
    rule_key: draft.key,
    version_number: Number(draft.number),
    content_checksum: draft.checksum,
    reason,
  };
  return submit(deps, aiRefusalOf, `${AI_SCOPE}:register:rule`, body, (intent) =>
    deps.api.call('registerRuleVersion', { body, ...keyed(intent) }),
  );
}
