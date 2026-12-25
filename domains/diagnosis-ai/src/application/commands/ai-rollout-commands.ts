import { type Transaction, VERSION_CONFLICT } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { isRecord } from '@fixora/shared-types';

import type { AiRollout, AiRolloutStaffGrants } from '../../domain/aggregates/ai-rollout.js';
import type { ModelVersion, PromptVersion, RuleVersion } from '../../domain/aggregates/model.js';
import {
  DIAGNOSIS_AI_MODEL_SWITCH_OWNER_APPROVAL_REQUIRED,
  DIAGNOSIS_AI_PROVIDER_CHANGE_NOT_A_ROLLOUT,
  DIAGNOSIS_AI_ROLLBACK_TARGET_INVALID,
  DIAGNOSIS_AI_ROLLOUT_ALREADY_PROPOSED,
  DIAGNOSIS_AI_ROLLOUT_DECIDED,
  DIAGNOSIS_AI_ROLLOUT_NOT_FOUND,
  DIAGNOSIS_AI_ROLLOUT_NO_CHANGE,
  DIAGNOSIS_AI_ROLLOUT_SECOND_PERSON_REQUIRED,
  DIAGNOSIS_AI_ROLLOUT_APPROVER_INELIGIBLE,
  DIAGNOSIS_AI_ROLLOUT_PROPOSER_INELIGIBLE,
  DIAGNOSIS_AI_ROLLOUT_STALE,
  DIAGNOSIS_AI_VERSION_NOT_FOUND,
  DIAGNOSIS_REASON_REQUIRED,
} from '../../domain/errors/diagnosis-errors.js';
import {
  type AiPurpose,
  type AiRolloutEnvironment,
  type RolloutVersionSet,
  classifyRolloutChange,
  isEvidenceReference,
  isRolloutReason,
} from '../../domain/value-objects/ai-rollout.js';
import { isChecksum, isPositiveInt, isToken, isUuid } from '../../domain/value-objects/checks.js';
import {
  type AiRolloutResponse,
  type ModelVersionResponse,
  type PromptVersionResponse,
  type RuleVersionResponse,
  toModelVersionResponse,
  toPromptVersionResponse,
  toRolloutResponse,
  toRuleVersionResponse,
} from '../queries/ai-rollout-dto.js';
import type { CommandResult } from './command-types.js';
import {
  type DiagnosisRuntime,
  type UserActor,
  assertUserActor,
  auditActor,
  observed,
  readBody,
  requestInvalid,
} from './runtime.js';

/**
 * Version registration and the AI rollout record (FIX-DIAG-011 plan D-1 to D-12; founder round 27,
 * OD-W9-17; ADR-0016; Constitution section 11). Every command runs in the caller's request
 * transaction, authorised before by the route (`ai-version.register`, `ai-rollout.propose`,
 * `ai-rollout.decide`, platform_admin only), and writes one audit row with the actor's reason:
 *
 * - `Register{Model,Prompt,Rule}Version` record a version idempotently on the unique keys of
 *   migration `0021` (an identical repeat writes nothing and no audit row; the same prompt or rule
 *   key and number with another checksum is `DIAGNOSIS_VERSION_RECORD_CONFLICT`). A model version of
 *   a provider other than the one this environment's active set runs is refused
 *   (`DIAGNOSIS_AI_PROVIDER_CHANGE_NOT_A_ROLLOUT`, ADR-0016); the domain names no vendor (D-11).
 * - `ProposeAiRollout` records the versions one environment should run as (`PROPOSED`), or a
 *   rollback to an earlier, superseded set (a new row, never an edit), against the set the caller
 *   saw active (`expected_active_rollout_id`). Nothing about the analysis changes.
 * - `ApproveAiRollout` refuses the proposer (a second staff member, OD-W9-17), an approver or a
 *   proposer who no longer holds the grant on an ACTIVE account (review M-1), a stale base, a
 *   provider change and a model version switch (the owner's approval has no mechanism yet:
 *   OD-DIAG-011-01, fail closed), then supersedes the active set and activates the proposal.
 * - `DeclineAiRollout` closes a proposal without activating it; the proposer may withdraw their own.
 *
 * No command or field turns human review or the deterministic safety rules off: the record names
 * versions only (Constitution section 11).
 */

export interface RegisterVersionInput {
  readonly actor: UserActor;
  readonly body: unknown;
}
export interface ProposeAiRolloutInput {
  readonly actor: UserActor;
  /**
   * `{ kind: 'rollout', model_version_id, prompt_version_id, rule_version_id, evidence_reference,
   * expected_active_rollout_id, reason }` or `{ kind: 'rollback', rollback_to_rollout_id,
   * expected_active_rollout_id, reason }`; `expected_active_rollout_id` is `null` when none is active.
   * Either may name a `purpose`, `diagnosis` when absent (FIX-DIAG-013).
   */
  readonly body: unknown;
}
export interface DecideAiRolloutInput {
  readonly actor: UserActor;
  readonly rolloutId: string;
  /** `{ expected_version, reason }`. */
  readonly body: unknown;
}

export interface RegisteredVersionResponse<V> {
  readonly created: boolean;
  readonly version: V;
}

/** The environment this process serves (plan D-6), or a programming error of the composition. */
export function requireEnvironment(
  runtime: DiagnosisRuntime,
  operation: string,
): AiRolloutEnvironment {
  if (runtime.environment === undefined) {
    throw new TypeError(`${operation}: the composition names no environment (FIX-DIAG-011 D-6)`);
  }
  return runtime.environment;
}

/** The staff-grant port of the approval (review M-1), or a programming error of the composition. */
function requireStaffGrants(runtime: DiagnosisRuntime, operation: string): AiRolloutStaffGrants {
  if (runtime.rolloutStaffGrants === undefined) {
    throw new TypeError(
      `${operation}: the composition binds no rolloutStaffGrants (FIX-DIAG-011 M-1)`,
    );
  }
  return runtime.rolloutStaffGrants;
}

/** The purpose a request names: `diagnosis` when it names none, so no existing caller changes. */
export function readPurpose(value: unknown): AiPurpose {
  if (value === undefined || value === 'diagnosis') return 'DIAGNOSIS';
  if (value === 'label_reading') return 'LABEL_READING';
  throw requestInvalid(['purpose']);
}

function readReasonOf(body: Readonly<Record<string, unknown>>): string {
  if (!isRolloutReason(body.reason)) throw new AppError(DIAGNOSIS_REASON_REQUIRED);
  return body.reason;
}

// version registration -------------------------------------------------------------------------

const MODEL_KEY = /^[a-z0-9][a-z0-9._-]{0,127}$/;
const VERSION_LABEL = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export function registerModelVersion(
  runtime: DiagnosisRuntime,
  tx: Transaction,
  input: RegisterVersionInput,
): Promise<CommandResult<RegisteredVersionResponse<ModelVersionResponse>>> {
  const operation = 'RegisterModelVersion';
  const actor = assertUserActor(input.actor, operation);
  return observed(runtime, operation, undefined, async () => {
    const body = readBody(input.body, ['provider_key', 'model_key', 'version_label', 'reason']);
    const invalid: string[] = [];
    if (!isToken(body.provider_key)) invalid.push('provider_key');
    if (typeof body.model_key !== 'string' || !MODEL_KEY.test(body.model_key)) {
      invalid.push('model_key');
    }
    if (typeof body.version_label !== 'string' || !VERSION_LABEL.test(body.version_label)) {
      invalid.push('version_label');
    }
    if (invalid.length > 0) throw requestInvalid(invalid);
    const reason = readReasonOf(body);
    // ADR-0016: a model of another provider than the active set's is the start of a provider
    // change, a founder decision with its own ADR (plan D-11). The domain names no vendor
    // (Constitution section 11 rule 6); with no active set, the first rollout is refused anyway
    // (a model switch, OD-DIAG-011-01) and the adapter checks its own provider before each send
    const environment = requireEnvironment(runtime, operation);
    const active = await runtime.rollouts.getActive(tx, environment, 'DIAGNOSIS');
    if (active !== undefined) {
      const activeModel = await runtime.versions.getModelVersion(tx, active.modelVersionId);
      if (activeModel?.providerKey !== body.provider_key) {
        throw new AppError(DIAGNOSIS_AI_PROVIDER_CHANGE_NOT_A_ROLLOUT);
      }
    }
    const registered = await runtime.registrations.registerModelVersion(tx, {
      providerKey: body.provider_key as string,
      modelKey: body.model_key as string,
      versionLabel: body.version_label as string,
    });
    const record: ModelVersion = registered.record;
    if (registered.created) {
      await runtime.audit(tx, {
        actor: auditActor(actor),
        action: 'ai-version.model.register',
        resource: { type: 'model_version', id: record.id },
        reason,
        after: {
          provider_key: record.providerKey,
          model_key: record.modelKey,
          version_label: record.versionLabel,
        },
      });
    }
    return {
      outcome: registered.created ? 'created' : 'unchanged',
      aggregateId: record.id,
      data: { created: registered.created, version: toModelVersionResponse(record) },
    };
  });
}

function registerContentVersion<K extends 'prompt' | 'rule'>(
  kind: K,
): (
  runtime: DiagnosisRuntime,
  tx: Transaction,
  input: RegisterVersionInput,
) => Promise<
  CommandResult<
    RegisteredVersionResponse<K extends 'prompt' ? PromptVersionResponse : RuleVersionResponse>
  >
> {
  const operation = kind === 'prompt' ? 'RegisterPromptVersion' : 'RegisterRuleVersion';
  const keyField = kind === 'prompt' ? 'prompt_key' : 'rule_key';
  return (runtime, tx, input) => {
    const actor = assertUserActor(input.actor, operation);
    return observed(runtime, operation, undefined, async () => {
      const body = readBody(input.body, [keyField, 'version_number', 'content_checksum', 'reason']);
      const invalid: string[] = [];
      if (!isToken(body[keyField])) invalid.push(keyField);
      if (!isPositiveInt(body.version_number)) invalid.push('version_number');
      if (!isChecksum(body.content_checksum)) invalid.push('content_checksum');
      if (invalid.length > 0) throw requestInvalid(invalid);
      const reason = readReasonOf(body);
      const versionNumber = body.version_number as number;
      const contentChecksum = body.content_checksum as string;
      let id: string;
      let created: boolean;
      let data: PromptVersionResponse | RuleVersionResponse;
      let after: Record<string, string | number>;
      if (kind === 'prompt') {
        const registered = await runtime.registrations.registerPromptVersion(tx, {
          promptKey: body[keyField] as string,
          versionNumber,
          contentChecksum,
        });
        const record: PromptVersion = registered.record;
        ({ created } = registered);
        id = record.id;
        data = toPromptVersionResponse(record);
        after = {
          prompt_key: record.promptKey,
          version_number: record.versionNumber,
          content_checksum: record.contentChecksum,
        };
      } else {
        const registered = await runtime.registrations.registerRuleVersion(tx, {
          ruleKey: body[keyField] as string,
          versionNumber,
          contentChecksum,
        });
        const record: RuleVersion = registered.record;
        ({ created } = registered);
        id = record.id;
        data = toRuleVersionResponse(record);
        after = {
          rule_key: record.ruleKey,
          version_number: record.versionNumber,
          content_checksum: record.contentChecksum,
        };
      }
      if (created) {
        await runtime.audit(tx, {
          actor: auditActor(actor),
          action: `ai-version.${kind}.register`,
          resource: { type: `${kind}_version`, id },
          reason,
          after,
        });
      }
      return {
        outcome: created ? ('created' as const) : ('unchanged' as const),
        aggregateId: id,
        data: { created, version: data } as RegisteredVersionResponse<
          K extends 'prompt' ? PromptVersionResponse : RuleVersionResponse
        >,
      };
    });
  };
}

export const registerPromptVersion = registerContentVersion('prompt');
export const registerRuleVersion = registerContentVersion('rule');

// the rollout record ---------------------------------------------------------------------------

/** The version set of a rollout row, with the provider of its model (read, never trusted). */
async function versionSetOf(
  runtime: DiagnosisRuntime,
  tx: Transaction,
  ids: Pick<RolloutVersionSet, 'modelVersionId' | 'promptVersionId' | 'ruleVersionId'>,
): Promise<RolloutVersionSet> {
  const [model, prompt, rule] = [
    await runtime.versions.getModelVersion(tx, ids.modelVersionId),
    await runtime.versions.getPromptVersion(tx, ids.promptVersionId),
    await runtime.versions.getRuleVersion(tx, ids.ruleVersionId),
  ];
  if (model === undefined || prompt === undefined || rule === undefined) {
    throw new AppError(DIAGNOSIS_AI_VERSION_NOT_FOUND);
  }
  return Object.freeze({
    modelVersionId: ids.modelVersionId,
    promptVersionId: ids.promptVersionId,
    ruleVersionId: ids.ruleVersionId,
    providerKey: model.providerKey,
  });
}

/**
 * The refusals both the proposal and the approval apply (plan D-10, D-11), in this order: a provider
 * change (ADR-0016), no change, a model version switch (OD-W9-17, OD-DIAG-011-01). What passes is a
 * prompt or rule change, which a second staff member approves.
 */
function refuseUngovernedChange(
  active: RolloutVersionSet | undefined,
  proposal: RolloutVersionSet,
): ReturnType<typeof classifyRolloutChange> {
  const change = classifyRolloutChange(active, proposal);
  if (change.providerChange) throw new AppError(DIAGNOSIS_AI_PROVIDER_CHANGE_NOT_A_ROLLOUT);
  if (change.noChange) throw new AppError(DIAGNOSIS_AI_ROLLOUT_NO_CHANGE);
  if (change.modelSwitch) throw new AppError(DIAGNOSIS_AI_MODEL_SWITCH_OWNER_APPROVAL_REQUIRED);
  return change;
}

function readExpectedActive(body: Readonly<Record<string, unknown>>): string | null {
  if (!Object.hasOwn(body, 'expected_active_rollout_id')) {
    throw requestInvalid(['expected_active_rollout_id']);
  }
  const value = body.expected_active_rollout_id;
  if (value !== null && !isUuid(value)) throw requestInvalid(['expected_active_rollout_id']);
  return value;
}

function rolloutAudit(rollout: AiRollout): Record<string, string | number | null> {
  return {
    environment: rollout.environment,
    purpose: rollout.purpose,
    kind: rollout.kind,
    status: rollout.status,
    model_version_id: rollout.modelVersionId,
    prompt_version_id: rollout.promptVersionId,
    rule_version_id: rollout.ruleVersionId,
    base_rollout_id: rollout.baseRolloutId,
    rollback_of_rollout_id: rollout.rollbackOfRolloutId,
    evidence_reference: rollout.evidenceReference,
    version: rollout.version,
  };
}

export function proposeAiRollout(
  runtime: DiagnosisRuntime,
  tx: Transaction,
  input: ProposeAiRolloutInput,
): Promise<CommandResult<AiRolloutResponse>> {
  const operation = 'ProposeAiRollout';
  if (!isRecord(input)) throw new TypeError(`${operation}: input must be an object`);
  const actor = assertUserActor(input.actor, operation);
  return observed(runtime, operation, undefined, async () => {
    const environment = requireEnvironment(runtime, operation);
    const raw = input.body;
    const kind = isRecord(raw) ? raw.kind : undefined;
    if (kind !== 'rollout' && kind !== 'rollback') {
      readBody(raw, [
        'kind',
        'purpose',
        'model_version_id',
        'prompt_version_id',
        'rule_version_id',
        'evidence_reference',
        'rollback_to_rollout_id',
        'expected_active_rollout_id',
        'reason',
      ]);
      throw requestInvalid(['kind']);
    }
    const body =
      kind === 'rollout'
        ? readBody(raw, [
            'kind',
            'purpose',
            'model_version_id',
            'prompt_version_id',
            'rule_version_id',
            'evidence_reference',
            'expected_active_rollout_id',
            'reason',
          ])
        : readBody(raw, [
            'kind',
            'purpose',
            'rollback_to_rollout_id',
            'expected_active_rollout_id',
            'reason',
          ]);
    const invalid: string[] = [];
    if (kind === 'rollout') {
      for (const field of ['model_version_id', 'prompt_version_id', 'rule_version_id'] as const) {
        if (!isUuid(body[field])) invalid.push(field);
      }
      if (!isEvidenceReference(body.evidence_reference)) invalid.push('evidence_reference');
    } else if (!isUuid(body.rollback_to_rollout_id)) {
      invalid.push('rollback_to_rollout_id');
    }
    if (invalid.length > 0) throw requestInvalid(invalid);
    const purpose = readPurpose(body.purpose);
    const expectedActive = readExpectedActive(body);
    const reason = readReasonOf(body);

    // the active set, locked: an approval cannot move it while this proposal is checked against it
    const active = await runtime.rollouts.getActive(tx, environment, purpose, true);
    if ((active?.id ?? null) !== expectedActive) throw new AppError(DIAGNOSIS_AI_ROLLOUT_STALE);

    let ids: Pick<RolloutVersionSet, 'modelVersionId' | 'promptVersionId' | 'ruleVersionId'>;
    let evidenceReference: string;
    let rollbackOf: string | null = null;
    if (kind === 'rollout') {
      ids = {
        modelVersionId: body.model_version_id as string,
        promptVersionId: body.prompt_version_id as string,
        ruleVersionId: body.rule_version_id as string,
      };
      evidenceReference = body.evidence_reference as string;
    } else {
      // D-12: a rollback restores a set this environment once ran (superseded), as a new row
      const target = await runtime.rollouts.get(tx, body.rollback_to_rollout_id as string);
      if (target?.environment !== environment || target.purpose !== purpose) {
        throw new AppError(DIAGNOSIS_AI_ROLLOUT_NOT_FOUND);
      }
      if (target.status !== 'SUPERSEDED') throw new AppError(DIAGNOSIS_AI_ROLLBACK_TARGET_INVALID);
      ids = {
        modelVersionId: target.modelVersionId,
        promptVersionId: target.promptVersionId,
        ruleVersionId: target.ruleVersionId,
      };
      evidenceReference = target.evidenceReference;
      rollbackOf = target.id;
    }
    const proposalSet = await versionSetOf(runtime, tx, ids);
    const activeSet = active === undefined ? undefined : await versionSetOf(runtime, tx, active);
    const change = refuseUngovernedChange(activeSet, proposalSet);

    const proposed = await runtime.rollouts.propose(tx, {
      id: runtime.newId(),
      environment,
      purpose,
      kind: kind === 'rollout' ? 'ROLLOUT' : 'ROLLBACK',
      modelVersionId: ids.modelVersionId,
      promptVersionId: ids.promptVersionId,
      ruleVersionId: ids.ruleVersionId,
      baseRolloutId: active?.id ?? null,
      rollbackOfRolloutId: rollbackOf,
      evidenceReference,
      proposedBy: actor.userId,
      proposedAt: runtime.clock(),
    });
    if ('refused' in proposed) throw new AppError(DIAGNOSIS_AI_ROLLOUT_ALREADY_PROPOSED);
    const rollout = proposed.rollout;
    await runtime.audit(tx, {
      actor: auditActor(actor),
      action: 'ai-rollout.propose',
      resource: { type: 'ai_rollout', id: rollout.id },
      reason,
      after: {
        ...rolloutAudit(rollout),
        prompt_change: change.promptChange,
        rule_change: change.ruleChange,
      },
    });
    return { outcome: 'created', aggregateId: rollout.id, data: toRolloutResponse(rollout) };
  });
}

/** The proposal, locked, of this environment and still `PROPOSED`, at the version the caller read. */
async function openProposal(
  runtime: DiagnosisRuntime,
  tx: Transaction,
  environment: AiRolloutEnvironment,
  rolloutId: string,
  expectedVersion: unknown,
): Promise<AiRollout> {
  const proposal = await runtime.rollouts.get(tx, rolloutId, true);
  if (proposal?.environment !== environment) throw new AppError(DIAGNOSIS_AI_ROLLOUT_NOT_FOUND);
  if (proposal.status !== 'PROPOSED') throw new AppError(DIAGNOSIS_AI_ROLLOUT_DECIDED);
  if (expectedVersion !== proposal.version) {
    throw new AppError(VERSION_CONFLICT, { details: { current_version: proposal.version } });
  }
  return proposal;
}

function readDecision(
  input: DecideAiRolloutInput,
  operation: string,
): {
  readonly actor: UserActor;
  readonly rolloutId: string;
  readonly body: Readonly<Record<string, unknown>>;
} {
  if (!isRecord(input)) throw new TypeError(`${operation}: input must be an object`);
  const actor = assertUserActor(input.actor, operation);
  if (!isUuid(input.rolloutId)) throw requestInvalid(['ai_rollout_id']);
  return {
    actor,
    rolloutId: input.rolloutId,
    body: input.body as Readonly<Record<string, unknown>>,
  };
}

export function approveAiRollout(
  runtime: DiagnosisRuntime,
  tx: Transaction,
  input: DecideAiRolloutInput,
): Promise<CommandResult<AiRolloutResponse>> {
  const operation = 'ApproveAiRollout';
  const { actor, rolloutId, body: raw } = readDecision(input, operation);
  return observed(runtime, operation, rolloutId, async () => {
    const environment = requireEnvironment(runtime, operation);
    const body = readBody(raw, ['expected_version', 'reason']);
    if (!isPositiveInt(body.expected_version)) throw requestInvalid(['expected_version']);
    const reason = readReasonOf(body);
    const proposal = await openProposal(runtime, tx, environment, rolloutId, body.expected_version);
    // OD-W9-17: a second staff member, different from the proposer
    if (proposal.proposedBy === actor.userId) {
      throw new AppError(DIAGNOSIS_AI_ROLLOUT_SECOND_PERSON_REQUIRED);
    }
    // review M-1 (FIX-ID-009 m-A, m-2; plan D-20): the approver's own `ai-rollout.decide` grant is
    // re-read and share-locked, so an approval and a revocation serialise; the proposer must still
    // hold `ai-rollout.propose` on an ACTIVE account. Either refusal rolls the transaction back, so
    // the proposal stays PROPOSED (for a decline)
    const grants = requireStaffGrants(runtime, operation);
    if (!(await grants.lockApproverGrant(tx, actor.userId))) {
      throw new AppError(DIAGNOSIS_AI_ROLLOUT_APPROVER_INELIGIBLE);
    }
    if (!(await grants.proposerStillEligible(tx, proposal.proposedBy))) {
      throw new AppError(DIAGNOSIS_AI_ROLLOUT_PROPOSER_INELIGIBLE);
    }
    const active = await runtime.rollouts.getActive(tx, environment, proposal.purpose, true);
    if ((active?.id ?? null) !== proposal.baseRolloutId) {
      throw new AppError(DIAGNOSIS_AI_ROLLOUT_STALE);
    }
    // the rules are applied again at approval: a proposal never outlives them
    refuseUngovernedChange(
      active === undefined ? undefined : await versionSetOf(runtime, tx, active),
      await versionSetOf(runtime, tx, proposal),
    );
    const now = runtime.clock();
    if (active !== undefined) {
      const superseded = await runtime.rollouts.supersede(tx, {
        id: active.id,
        expectedVersion: active.version,
        at: now,
      });
      if (superseded === undefined) throw new AppError(DIAGNOSIS_AI_ROLLOUT_STALE);
    }
    const activated = await runtime.rollouts.decide(tx, {
      id: proposal.id,
      expectedVersion: proposal.version,
      status: 'ACTIVE',
      decidedBy: actor.userId,
      decidedAt: now,
    });
    if (activated === undefined) {
      throw new AppError(VERSION_CONFLICT, { details: { current_version: proposal.version } });
    }
    await runtime.audit(tx, {
      actor: auditActor(actor),
      action: 'ai-rollout.approve',
      resource: { type: 'ai_rollout', id: activated.id },
      reason,
      before: { active_rollout_id: active?.id ?? null },
      after: rolloutAudit(activated),
    });
    return { outcome: 'changed', aggregateId: activated.id, data: toRolloutResponse(activated) };
  });
}

export function declineAiRollout(
  runtime: DiagnosisRuntime,
  tx: Transaction,
  input: DecideAiRolloutInput,
): Promise<CommandResult<AiRolloutResponse>> {
  const operation = 'DeclineAiRollout';
  const { actor, rolloutId, body: raw } = readDecision(input, operation);
  return observed(runtime, operation, rolloutId, async () => {
    const environment = requireEnvironment(runtime, operation);
    const body = readBody(raw, ['expected_version', 'reason']);
    if (!isPositiveInt(body.expected_version)) throw requestInvalid(['expected_version']);
    const reason = readReasonOf(body);
    const proposal = await openProposal(runtime, tx, environment, rolloutId, body.expected_version);
    const declined = await runtime.rollouts.decide(tx, {
      id: proposal.id,
      expectedVersion: proposal.version,
      status: 'DECLINED',
      decidedBy: actor.userId,
      decidedAt: runtime.clock(),
    });
    if (declined === undefined) {
      throw new AppError(VERSION_CONFLICT, { details: { current_version: proposal.version } });
    }
    await runtime.audit(tx, {
      actor: auditActor(actor),
      action: 'ai-rollout.decline',
      resource: { type: 'ai_rollout', id: declined.id },
      reason,
      after: rolloutAudit(declined),
    });
    return { outcome: 'changed', aggregateId: declined.id, data: toRolloutResponse(declined) };
  });
}
