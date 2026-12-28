import type {
  AiCostResponse,
  AiRolloutListResponse,
  AiRolloutResponse,
  AiVersionListResponse,
  ApiResult,
  ModelEvaluationAgreementResponse,
  ModelVersionRegistrationResponse,
  PromptVersionRegistrationResponse,
  RuleVersionRegistrationResponse,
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

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** One evidence read and, when the server asks for the second factor, the refusal that says so. */
interface EvidenceRead<T> {
  readonly evidence: Evidence<T>;
  readonly gate?: AiRefusal;
}

/**
 * An evidence read (D-19). A refusal does not fail the screen: the figures are then said to be
 * unread, with the reference. An answer that is not a record, or that `accept` does not take, and a
 * read that throws, are unread too (`malformed`), under the reference that was sent. Only a refusal
 * for the second factor is handed back, so the screen's gate shows it.
 */
async function readEvidence<T>(
  deps: CommandDeps,
  send: (correlationId: string) => Promise<ApiResult<T>>,
  accept: (data: T) => boolean,
): Promise<EvidenceRead<T>> {
  let reference: string | undefined;
  try {
    const read = await readWith<T, AiRefusal>(deps, aiRefusalOf, (correlationId) => {
      reference = correlationId;
      return send(correlationId);
    });
    if (!read.ok) {
      const { refusal } = read;
      return {
        evidence: { state: 'unread', why: refusal.id, reference: refusal.reference },
        ...(refusal.effect === 'second_factor' ? { gate: refusal } : {}),
      };
    }
    if (isRecord(read.data) && accept(read.data)) {
      return { evidence: { state: 'read', data: read.data } };
    }
  } catch {
    // an answer no rule here could read: unread, never a failed screen
  }
  return { evidence: { state: 'unread', why: 'malformed', reference } };
}

const agreementOf = (deps: CommandDeps, set: VersionSet) =>
  readEvidence<ModelEvaluationAgreementResponse>(
    deps,
    (correlationId) =>
      deps.api.call('getModelEvaluationAgreement', {
        query: {
          model_version_id: set.model_version_id,
          prompt_version_id: set.prompt_version_id,
          rule_version_id: set.rule_version_id,
        },
        correlationId,
      }),
    (data) => ofSet(data, set),
  );

const costOf = (deps: CommandDeps) =>
  readEvidence<AiCostResponse>(
    deps,
    (correlationId) => deps.api.call('getAiCost', { query: {}, correlationId }),
    (data) => costWords(data) !== undefined,
  );

/**
 * The evaluation figures of one exact version set (D-16), by its three ids. An answer naming another
 * set than the one asked for is not shown.
 */
export const readAgreement = (
  deps: CommandDeps,
  set: VersionSet,
): Promise<Evidence<ModelEvaluationAgreementResponse>> =>
  agreementOf(deps, set).then((read) => read.evidence);

/** The recorded AI cost of the server's current month (D-20): no month is sent. */
export const readCost = (deps: CommandDeps): Promise<Evidence<AiCostResponse>> =>
  costOf(deps).then((read) => read.evidence);

/**
 * The two governing reads, or the first refusal: a set is never shown without the versions that
 * name it. Then the evidence, read together and never failing the read: the figures of the set that
 * runs and of the proposal waiting, and the month's cost. One exception: an evidence read the
 * server refuses for the second factor is the screen's refusal, so its gate is shown.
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
  const waiting = pendingOf(rollouts.data.rollouts);
  const [ofActive, ofWaiting, cost] = await Promise.all([
    active === null ? undefined : agreementOf(deps, active),
    waiting === undefined ? undefined : agreementOf(deps, waiting),
    costOf(deps),
  ]);
  const gate = ofActive?.gate ?? ofWaiting?.gate ?? cost.gate;
  if (gate !== undefined) return { ok: false, refusal: gate };
  return {
    ok: true,
    data: {
      rollouts: rollouts.data,
      versions: versions.data,
      evidence: { active: ofActive?.evidence, pending: ofWaiting?.evidence, cost: cost.evidence },
    },
    replayed: false,
  };
}

/** What is proposed: a version set with its evidence reference, or a return to an earlier rollout. */
export type AiProposal =
  | { readonly kind: 'rollout'; readonly set: VersionSet; readonly evidenceReference: string }
  | { readonly kind: 'rollback'; readonly toRolloutId: string };

const versionIdsOf = (set: VersionSet) => [
  set.model_version_id,
  set.prompt_version_id,
  set.rule_version_id,
];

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
  return submitRepeatable(
    deps,
    aiRefusalOf,
    refusedWith('DIAGNOSIS_AI_ROLLOUT_ALREADY_PROPOSED'),
    `${AI_SCOPE}:propose:${proposal.kind}`,
    proposal.kind === 'rollout' ? versionIdsOf(proposal.set) : proposal.toRolloutId,
    body,
    (intent) => deps.api.call('proposeAiRollout', { body, ...keyed(intent) }),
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
