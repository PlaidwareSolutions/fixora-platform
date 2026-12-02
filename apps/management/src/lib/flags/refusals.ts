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
 * The flag codes the four feature flag routes answer (FIX-MGMT-006 D-3; FIX-PLAT-010 D-9; the routes'
 * `x-fixora-error-codes`, held to this table by `refusals.test.ts`). `VERSION_CONFLICT` is the base
 * mapping: the screen reads again and keeps what was typed. Only closed `details` values are read:
 * the fields a request refusal names, and the current version of a conflict; no server prose and no
 * identifier reaches the screen.
 */

export type FlagRefusalId =
  | 'request_invalid'
  | 'reason_required'
  | 'not_declared'
  | 'rollout_not_found'
  | 'already_proposed'
  | 'second_person'
  | 'transition_not_allowed'
  | 'proposer_ineligible'
  | 'approver_ineligible';

/** The request fields a refusal can name (the bodies of these routes, and a rule's parts). */
export const FLAG_FIELDS = [
  'kind',
  'expected_version',
  'rules',
  'reason',
  'target',
  'enabled',
  'percentage',
  'body',
] as const;
export type FlagField = (typeof FLAG_FIELDS)[number];

export interface FlagRefusal extends Refusal<FlagRefusalId> {
  /** The fields a `request_invalid` names, from the closed set; empty when none is known. */
  readonly fields?: readonly FlagField[];
  /** Why, in plain words from a closed set of `details`; no server prose. */
  readonly because?: string;
}

export const FLAG_CODES: Readonly<Record<string, Mapped<FlagRefusalId>>> = Object.freeze({
  FEATURE_FLAG_REQUEST_INVALID: { id: 'request_invalid', effect: 'keep' },
  FEATURE_FLAG_REASON_REQUIRED: { id: 'reason_required', effect: 'keep' },
  // the catalogue is code: a flag no longer declared is read again (it leaves the list)
  FEATURE_FLAG_NOT_DECLARED: { id: 'not_declared', effect: 'refetch' },
  FEATURE_FLAG_ROLLOUT_NOT_FOUND: { id: 'rollout_not_found', effect: 'refetch' },
  // another person proposed first: read again to show their rollout
  FEATURE_FLAG_ROLLOUT_ALREADY_PROPOSED: { id: 'already_proposed', effect: 'refetch' },
  FEATURE_FLAG_SECOND_PERSON_REQUIRED: { id: 'second_person', effect: 'keep' },
  // decided by someone else already, or nothing to roll back to: read again
  FEATURE_FLAG_TRANSITION_NOT_ALLOWED: { id: 'transition_not_allowed', effect: 'refetch' },
  FEATURE_FLAG_PROPOSER_INELIGIBLE: { id: 'proposer_ineligible', effect: 'keep' },
  FEATURE_FLAG_APPROVER_INELIGIBLE: { id: 'approver_ineligible', effect: 'keep' },
});

const has = (record: Readonly<Record<string, unknown>>, key: string): boolean =>
  Object.hasOwn(record, key);

function fieldsOf(details: Readonly<Record<string, unknown>>): readonly FlagField[] {
  const raw = has(details, 'fields') ? details.fields : undefined;
  if (!Array.isArray(raw)) return [];
  return FLAG_FIELDS.filter((field) => raw.includes(field));
}

/** The refusal of a failure on a flag route. */
export function flagRefusalOf(failure: ApiFailure): FlagRefusal {
  const refusal = refusalWith(FLAG_CODES, failure);
  if (failure.kind !== 'api') return refusal;
  const { details } = failure;
  if (refusal.id === 'request_invalid') return { ...refusal, fields: fieldsOf(details) };
  if (refusal.id === 'conflict') {
    const current = has(details, 'current_version') ? details.current_version : undefined;
    return typeof current === 'number' && Number.isSafeInteger(current) && current >= 0
      ? { ...refusal, because: `The flag is at version ${String(current)} now.` }
      : refusal;
  }
  return refusal;
}

const OWN_COPY: Readonly<Record<FlagRefusalId, RefusalCopy>> = Object.freeze({
  request_invalid: {
    title: 'The server did not accept the rules',
    body: 'A rule names only environment, market, trade and cohort, and a percentage is a whole number from 0 to 100 on a rule that turns the flag on. What you typed is kept.',
  },
  reason_required: {
    title: 'A reason is required',
    body: 'Give a reason of one line, at most 1000 characters. What you typed is kept.',
  },
  not_declared: {
    title: 'This flag is no longer declared',
    body: 'Only a flag declared in code can be changed. The list was read again. Nothing was changed.',
  },
  rollout_not_found: {
    title: 'That rollout was not found',
    body: 'The list was read again. Nothing was changed.',
  },
  already_proposed: {
    title: 'A change of this flag is already waiting',
    body: 'One proposal per flag at a time. The list was read again: decide or withdraw the waiting one first. What you typed is kept.',
  },
  second_person: {
    title: 'A second person is required',
    body: 'A flag change is applied only when another administrator approves it; the person who proposed it may not. Nothing was changed.',
  },
  transition_not_allowed: {
    title: 'This step is not possible any more',
    body: 'The rollout was decided already, or there is no earlier version to roll back to. The list was read again. Nothing was changed.',
  },
  proposer_ineligible: {
    title: 'The person who proposed this can no longer propose flag changes',
    body: 'It cannot be approved. Decline it, and propose it again if it is still needed.',
  },
  approver_ineligible: {
    title: 'Your permission to decide flag changes has ended',
    body: 'Nothing was changed. Contact your administrator.',
  },
});

export function flagCopy(id: FlagRefusalId | BaseRefusalId): RefusalCopy {
  return (
    (OWN_COPY as Readonly<Record<string, RefusalCopy>>)[id] ??
    BASE_REFUSAL_COPY[id as BaseRefusalId]
  );
}

export function flagRefusalCopy(refusal: FlagRefusal): RefusalCopy {
  const copy = flagCopy(refusal.id);
  return refusal.because === undefined
    ? copy
    : { ...copy, body: `${refusal.because} ${copy.body}` };
}
