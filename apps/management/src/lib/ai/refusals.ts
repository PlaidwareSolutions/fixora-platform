import type { ApiFailure } from '@fixora/api-client';

import {
  BASE_REFUSAL_COPY,
  type BaseRefusalId,
  type Mapped,
  type Refusal,
  type RefusalCopy,
  refusalWith,
} from '../commands/refusals';

/**
 * The Diagnosis codes the eight AI version and rollout routes answer (FIX-MGMT-007 D-11; the routes'
 * `x-fixora-error-codes`, held to this table by `refusals.test.ts`). `VERSION_CONFLICT` is the base
 * mapping. Only the closed `fields` of a request refusal are read: no server prose and no
 * identifier reaches the screen. The two evidence reads of Part 2 add no code of their own to this
 * table: a refusal of either is only ever shown as "could not be read" (D-19).
 */

export type AiRefusalId =
  | 'request_invalid'
  | 'reason_required'
  | 'write_rejected'
  | 'version_record_conflict'
  | 'version_not_found'
  | 'rollout_not_found'
  | 'already_proposed'
  | 'decided'
  | 'second_person'
  | 'approver_ineligible'
  | 'proposer_ineligible'
  | 'stale'
  | 'provider_change'
  | 'model_switch'
  | 'no_change'
  | 'rollback_target_invalid';

/** The request fields a refusal can name (the bodies of these routes). */
export const AI_FIELDS = [
  'kind',
  'model_version_id',
  'prompt_version_id',
  'rule_version_id',
  'evidence_reference',
  'rollback_to_rollout_id',
  'expected_active_rollout_id',
  'expected_version',
  'reason',
  'provider_key',
  'model_key',
  'version_label',
  'prompt_key',
  'rule_key',
  'version_number',
  'content_checksum',
  'body',
] as const;
export type AiField = (typeof AI_FIELDS)[number];

export interface AiRefusal extends Refusal<AiRefusalId> {
  /** The fields a `request_invalid` names, from the closed set; empty when none is known. */
  readonly fields?: readonly AiField[];
}

export const AI_CODES: Readonly<Record<string, Mapped<AiRefusalId>>> = Object.freeze({
  DIAGNOSIS_REQUEST_INVALID: { id: 'request_invalid', effect: 'keep' },
  DIAGNOSIS_REASON_REQUIRED: { id: 'reason_required', effect: 'keep' },
  DIAGNOSIS_WRITE_REJECTED: { id: 'write_rejected', effect: 'refetch' },
  DIAGNOSIS_VERSION_RECORD_CONFLICT: { id: 'version_record_conflict', effect: 'keep' },
  // a version or a rollout the screen named is gone from what the server holds: read again
  DIAGNOSIS_AI_VERSION_NOT_FOUND: { id: 'version_not_found', effect: 'refetch' },
  DIAGNOSIS_AI_ROLLOUT_NOT_FOUND: { id: 'rollout_not_found', effect: 'refetch' },
  // another person proposed or decided first: read again to show it
  DIAGNOSIS_AI_ROLLOUT_ALREADY_PROPOSED: { id: 'already_proposed', effect: 'refetch' },
  DIAGNOSIS_AI_ROLLOUT_DECIDED: { id: 'decided', effect: 'refetch' },
  DIAGNOSIS_AI_ROLLOUT_SECOND_PERSON_REQUIRED: { id: 'second_person', effect: 'keep' },
  DIAGNOSIS_AI_ROLLOUT_APPROVER_INELIGIBLE: { id: 'approver_ineligible', effect: 'keep' },
  DIAGNOSIS_AI_ROLLOUT_PROPOSER_INELIGIBLE: { id: 'proposer_ineligible', effect: 'keep' },
  // the active set moved since it was read
  DIAGNOSIS_AI_ROLLOUT_STALE: { id: 'stale', effect: 'refetch' },
  DIAGNOSIS_AI_PROVIDER_CHANGE_NOT_A_ROLLOUT: { id: 'provider_change', effect: 'keep' },
  DIAGNOSIS_AI_MODEL_SWITCH_OWNER_APPROVAL_REQUIRED: { id: 'model_switch', effect: 'keep' },
  DIAGNOSIS_AI_ROLLOUT_NO_CHANGE: { id: 'no_change', effect: 'refetch' },
  DIAGNOSIS_AI_ROLLBACK_TARGET_INVALID: { id: 'rollback_target_invalid', effect: 'refetch' },
});

function fieldsOf(details: Readonly<Record<string, unknown>>): readonly AiField[] {
  const raw = Object.hasOwn(details, 'fields') ? details.fields : undefined;
  if (!Array.isArray(raw)) return [];
  return AI_FIELDS.filter((field) => raw.includes(field));
}

/** The refusal of a failure on an AI version or rollout route. */
export function aiRefusalOf(failure: ApiFailure): AiRefusal {
  const refusal = refusalWith(AI_CODES, failure);
  if (failure.kind !== 'api') return refusal;
  return refusal.id === 'request_invalid'
    ? { ...refusal, fields: fieldsOf(failure.details) }
    : refusal;
}

const OWN_COPY: Readonly<Record<AiRefusalId, RefusalCopy>> = Object.freeze({
  request_invalid: {
    title: 'The server did not accept what was sent',
    body: 'Check each field against the rule shown beside it. What you typed is kept.',
  },
  reason_required: {
    title: 'A reason is required',
    body: 'Give a reason of one line, at most 1000 characters. What you typed is kept.',
  },
  write_rejected: {
    title: 'The server did not record this',
    body: 'What is shown was read again. Nothing was changed.',
  },
  version_record_conflict: {
    title: 'That key and number are registered with another checksum',
    body: 'A registered version is never changed: register the content under the next version number. Nothing was changed. What you typed is kept.',
  },
  version_not_found: {
    title: 'A version named here is not registered',
    body: 'The versions were read again. Nothing was changed.',
  },
  rollout_not_found: {
    title: 'That rollout was not found',
    body: 'The rollouts were read again. Nothing was changed.',
  },
  already_proposed: {
    title: 'A proposal is already waiting',
    body: 'One proposal per environment at a time. The rollouts were read again: decide or withdraw the waiting one first. What you typed is kept.',
  },
  decided: {
    title: 'This proposal was decided already',
    body: 'The rollouts were read again. Nothing was changed.',
  },
  second_person: {
    title: 'A second person is required',
    body: 'A version change is applied only when another administrator approves it; the person who proposed it may not. Nothing was changed.',
  },
  approver_ineligible: {
    title: 'Your permission to decide AI rollouts has ended',
    body: 'Nothing was changed. Contact your administrator.',
  },
  proposer_ineligible: {
    title: 'The person who proposed this can no longer propose AI rollouts',
    body: 'It cannot be approved. Decline it, and propose it again if it is still needed.',
  },
  stale: {
    title: 'The versions running changed since this was read',
    body: 'The rollouts were read again. Nothing was changed: propose again from what runs now.',
  },
  provider_change: {
    title: 'A provider change is not a rollout',
    body: 'Changing the AI provider is a founder decision with its own architecture record, and is not made here. Nothing was changed.',
  },
  model_switch: {
    title: 'A model change needs the owner’s approval',
    body: 'The owner approves each model version switch, and that approval cannot be recorded yet, so the server refuses the switch. A prompt or rule change with the same model can be proposed. Nothing was changed.',
  },
  no_change: {
    title: 'These are the versions running now',
    body: 'The rollouts were read again. Nothing was changed.',
  },
  rollback_target_invalid: {
    title: 'That rollout cannot be returned to',
    body: 'A rollback returns to an earlier rollout of this environment that was replaced. The rollouts were read again. Nothing was changed.',
  },
});

export function aiCopy(id: AiRefusalId | BaseRefusalId): RefusalCopy {
  return (
    (OWN_COPY as Readonly<Record<string, RefusalCopy>>)[id] ??
    BASE_REFUSAL_COPY[id as BaseRefusalId]
  );
}
