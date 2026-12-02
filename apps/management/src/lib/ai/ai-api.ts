import type {
  AiCostResponse,
  AiRolloutListResponse,
  AiRolloutResponse,
  AiVersionListResponse,
  ModelEvaluationAgreementResponse,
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
import { costWords } from './cost';
import { type Evidence, ofSet } from './evidence';
import { type AiRefusal, aiRefusalOf } from './refusals';
import { type ContentDraft, type ModelDraft, type VersionSet, pendingOf } from './versions';

/**
 * Every call the AI versions screen makes (FIX-MGMT-007 D-2, D-16): the eight FIX-DIAG-011 staff
 * routes under `/api/v1/manage/ai-versions` and `/api/v1/manage/ai-rollouts` and the two evidence
 * reads of Part 2 (`getModelEvaluationAgreement`, FIX-INT-006; `getAiCost`, FIX-DIAG-012), through
 * the shared command layer. The
 * reads take no key. Each command takes one key per submission, reused on a retry of the
 * same body, so a step-up resend is the same request (FIX-API-003). Register, propose and approve
 * are staff power actions; a decline is not.
 */

export type AiResult<T> = CommandResult<T, AiRefusal>;

export const AI_SCOPE = 'ai';

/** The evaluation evidence of the sets shown; a set that is not there has none to read. */
export interface AiEvidence {
  readonly active: Evidence<ModelEvaluationAgreementResponse> | undefined;
  readonly pending: Evidence<ModelEvaluationAgreementResponse> | undefined;
  /** The recorded AI cost of the current month (UTC) of this environment. */
  readonly cost: Evidence<AiCostResponse>;
}

/**
 * What the screen shows: this environment's rollouts, the registered versions they name, and the
 * evidence beside them.
 */
export interface AiView {
  readonly rollouts: AiRolloutListResponse;
  readonly versions: AiVersionListResponse;
  readonly evidence: AiEvidence;
}

/**
 * The evaluation figures of one exact version set (D-16). A refusal does not fail the screen: the
 * figures are then said to be unread, with the reference. An answer naming another set than the one
 * asked for is not shown either.
 */
export async function readAgreement(
  deps: CommandDeps,
  set: VersionSet,
): Promise<Evidence<ModelEvaluationAgreementResponse>> {
  const query = {
    model_version_id: set.model_version_id,
    prompt_version_id: set.prompt_version_id,
    rule_version_id: set.rule_version_id,
  };
  const read = await readWith(deps, aiRefusalOf, (correlationId) =>
    deps.api.call('getModelEvaluationAgreement', { query, correlationId }),
  );
  if (!read.ok) return { state: 'unread', why: read.refusal.id, reference: read.refusal.reference };
  return ofSet(read.data, set)
    ? { state: 'read', data: read.data }
    : { state: 'unread', why: 'malformed', reference: undefined };
}

/**
 * The recorded AI cost of the server's current month (D-20): no month is sent. A refusal, or an
 * answer that is not well formed, is said to be unread and does not fail the screen.
 */
export async function readCost(deps: CommandDeps): Promise<Evidence<AiCostResponse>> {
  const read = await readWith(deps, aiRefusalOf, (correlationId) =>
    deps.api.call('getAiCost', { query: {}, correlationId }),
  );
  if (!read.ok) return { state: 'unread', why: read.refusal.id, reference: read.refusal.reference };
  return costWords(read.data) === undefined
    ? { state: 'unread', why: 'malformed', reference: undefined }
    : { state: 'read', data: read.data };
}

/**
 * The two governing reads, or the first refusal: a set is never shown without the versions that
 * name it. Then the evidence, which never fails the read: the figures of the set that runs and of
 * the proposal waiting, and the month's cost.
 */
export async function readAi(deps: CommandDeps): Promise<AiResult<AiView>> {
  const rollouts = await readWith(deps, aiRefusalOf, (correlationId) =>
    deps.api.call('listAiRollouts', { query: {}, correlationId }),
  );
  if (!rollouts.ok) return rollouts;
  const versions = await readWith(deps, aiRefusalOf, (correlationId) =>
    deps.api.call('listAiVersions', { correlationId }),
  );
  if (!versions.ok) return versions;
  const { active } = rollouts.data;
  const pending = pendingOf(rollouts.data.rollouts);
  const evidence: AiEvidence = {
    active: active === null ? undefined : await readAgreement(deps, active),
    pending: pending === undefined ? undefined : await readAgreement(deps, pending),
    cost: await readCost(deps),
  };
  return {
    ok: true,
    data: { rollouts: rollouts.data, versions: versions.data, evidence },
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
