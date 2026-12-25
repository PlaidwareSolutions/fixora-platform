/**
 * The vocabulary and the pure rules of the AI rollout record (FIX-DIAG-011 plan D-4 to D-12;
 * founder round 27, OD-W9-17; ADR-0016). Each vocabulary equals a named CHECK of migration
 * `diagnosis-ai-rollouts` (tested against it). No founder value is set here and no vendor is named
 * (plan D-11): a provider change is judged against the active set, and the owner's approval of a
 * model switch has no mechanism yet (OD-DIAG-011-01), so `classifyRolloutChange` reports a switch
 * and the command refuses it.
 */

export const AI_ROLLOUT_ENVIRONMENTS = Object.freeze([
  'development',
  'staging',
  'production',
] as const);
export type AiRolloutEnvironment = (typeof AI_ROLLOUT_ENVIRONMENTS)[number];

/**
 * What a version set, and a provider call, is for (FIX-DIAG-013): the diagnosis analysis, or reading an
 * equipment label. Each has its own rollout record; every rule applies within one purpose.
 */
export const AI_PURPOSES = Object.freeze(['DIAGNOSIS', 'LABEL_READING'] as const);
export type AiPurpose = (typeof AI_PURPOSES)[number];

export const AI_ROLLOUT_KINDS = Object.freeze(['ROLLOUT', 'ROLLBACK'] as const);
export type AiRolloutKind = (typeof AI_ROLLOUT_KINDS)[number];

export const AI_ROLLOUT_STATUSES = Object.freeze([
  'PROPOSED',
  'ACTIVE',
  'SUPERSEDED',
  'DECLINED',
] as const);
export type AiRolloutStatus = (typeof AI_ROLLOUT_STATUSES)[number];

/**
 * An opaque reference to the evaluation evidence the approver reviewed (plan D-9; OD-W9-14: no
 * evaluation record exists yet, OD-DIAG-011-02): a document path, a ticket or a later evaluation
 * record id. No spaces, so no free text; the database repeats the pattern.
 */
const EVIDENCE_REFERENCE = /^[A-Za-z0-9][A-Za-z0-9._:/#-]{0,199}$/;
export const isEvidenceReference = (value: unknown): value is string =>
  typeof value === 'string' && EVIDENCE_REFERENCE.test(value);

/** A reason: 1 to 1000 characters, not blank, no control character (the audit row holds it). */
const CONTROL_CHARACTER = /\p{Cc}/u;
export const MAX_ROLLOUT_REASON_LENGTH = 1000;
export const isRolloutReason = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.trim() !== '' &&
  value.length <= MAX_ROLLOUT_REASON_LENGTH &&
  !CONTROL_CHARACTER.test(value);

export interface RolloutVersionSet {
  readonly modelVersionId: string;
  readonly promptVersionId: string;
  readonly ruleVersionId: string;
  /** The provider key of the model version. */
  readonly providerKey: string;
}

export interface RolloutChange {
  /**
   * The proposal's model is of another provider than the active set's (ADR-0016: a provider change
   * is a founder decision with its own ADR, never a rollout; OD-W9-17). The domain names no vendor
   * (Constitution section 11 rule 6, the AI worker's no-vendor scan): the provider the adapter runs
   * is checked by the adapter itself before each send (plan D-17).
   */
  readonly providerChange: boolean;
  /** The model version differs from the active one; the first rollout of an environment is one. */
  readonly modelSwitch: boolean;
  readonly promptChange: boolean;
  readonly ruleChange: boolean;
  /** The proposal names exactly the active versions. */
  readonly noChange: boolean;
}

/**
 * What a proposal would change against the active set (`undefined` when none is active). The
 * command refuses, in this order: a provider change (`DIAGNOSIS_AI_PROVIDER_CHANGE_NOT_A_ROLLOUT`),
 * no change (`DIAGNOSIS_AI_ROLLOUT_NO_CHANGE`), a model switch
 * (`DIAGNOSIS_AI_MODEL_SWITCH_OWNER_APPROVAL_REQUIRED`, OD-DIAG-011-01). What is left is a prompt
 * or rule change, which a second staff member approves.
 */
export function classifyRolloutChange(
  active: RolloutVersionSet | undefined,
  proposal: RolloutVersionSet,
): RolloutChange {
  const providerChange = active !== undefined && active.providerKey !== proposal.providerKey;
  // with no active set every version is new (undefined differs from any id)
  const modelSwitch = active?.modelVersionId !== proposal.modelVersionId;
  const promptChange = active?.promptVersionId !== proposal.promptVersionId;
  const ruleChange = active?.ruleVersionId !== proposal.ruleVersionId;
  return Object.freeze({
    providerChange,
    modelSwitch,
    promptChange,
    ruleChange,
    noChange: !modelSwitch && !promptChange && !ruleChange,
  });
}
