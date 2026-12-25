import type { AiRollout } from '../../domain/aggregates/ai-rollout.js';
import type { ModelVersion, PromptVersion, RuleVersion } from '../../domain/aggregates/model.js';
import type {
  AiPurpose,
  AiRolloutEnvironment,
  AiRolloutKind,
  AiRolloutStatus,
} from '../../domain/value-objects/ai-rollout.js';

/**
 * The response shapes of the AI version and rollout operations (FIX-DIAG-011 plan D-15; the API
 * contract's `ModelVersion`, `PromptVersion`, `RuleVersion` and `AiRollout`). Ids, codes, the opaque
 * evidence reference and instants only: no reason (it is the audit row's) and no content.
 */
export interface ModelVersionResponse {
  readonly model_version_id: string;
  readonly provider_key: string;
  readonly model_key: string;
  readonly version_label: string;
  readonly created_at: string;
}
export interface PromptVersionResponse {
  readonly prompt_version_id: string;
  readonly prompt_key: string;
  readonly version_number: number;
  readonly content_checksum: string;
  readonly created_at: string;
}
export interface RuleVersionResponse {
  readonly rule_version_id: string;
  readonly rule_key: string;
  readonly version_number: number;
  readonly content_checksum: string;
  readonly created_at: string;
}
export interface AiRolloutResponse {
  readonly ai_rollout_id: string;
  readonly environment: AiRolloutEnvironment;
  readonly purpose: AiPurpose;
  readonly kind: AiRolloutKind;
  readonly status: AiRolloutStatus;
  readonly model_version_id: string;
  readonly prompt_version_id: string;
  readonly rule_version_id: string;
  readonly base_rollout_id: string | null;
  readonly rollback_of_rollout_id: string | null;
  readonly evidence_reference: string;
  readonly proposed_by: string;
  readonly proposed_at: string;
  readonly decided_by: string | null;
  readonly decided_at: string | null;
  readonly superseded_at: string | null;
  readonly version: number;
}

const iso = (value: Date | null): string | null => (value === null ? null : value.toISOString());

export const toModelVersionResponse = (record: ModelVersion): ModelVersionResponse =>
  Object.freeze({
    model_version_id: record.id,
    provider_key: record.providerKey,
    model_key: record.modelKey,
    version_label: record.versionLabel,
    created_at: record.createdAt.toISOString(),
  });
export const toPromptVersionResponse = (record: PromptVersion): PromptVersionResponse =>
  Object.freeze({
    prompt_version_id: record.id,
    prompt_key: record.promptKey,
    version_number: record.versionNumber,
    content_checksum: record.contentChecksum,
    created_at: record.createdAt.toISOString(),
  });
export const toRuleVersionResponse = (record: RuleVersion): RuleVersionResponse =>
  Object.freeze({
    rule_version_id: record.id,
    rule_key: record.ruleKey,
    version_number: record.versionNumber,
    content_checksum: record.contentChecksum,
    created_at: record.createdAt.toISOString(),
  });
export const toRolloutResponse = (rollout: AiRollout): AiRolloutResponse =>
  Object.freeze({
    ai_rollout_id: rollout.id,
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
    proposed_by: rollout.proposedBy,
    proposed_at: rollout.proposedAt.toISOString(),
    decided_by: rollout.decidedBy,
    decided_at: iso(rollout.decidedAt),
    superseded_at: iso(rollout.supersededAt),
    version: rollout.version,
  });
