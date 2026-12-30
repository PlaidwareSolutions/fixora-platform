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
 * The Trust & Risk codes the policy routes this screen calls answer (FIX-MGMT-004 D-6; the routes'
 * `x-fixora-error-codes`, held to this table by `refusals.test.ts`). Everything else is the base
 * mapping, which denies by default. `RISK_REQUEST_INVALID` names the fields at fault and
 * `POLICY_SCOPE_INVALID` names why the scope was refused: both are read from closed sets, so the form
 * can show the refusal field by field; nothing else from `details` is read.
 */

export type PolicyRefusalId =
  | 'request_invalid'
  | 'scope_invalid'
  | 'not_declared'
  | 'actor_not_permitted'
  | 'source_unavailable'
  | 'write_rejected'
  | 'version_not_found'
  | 'decision_not_found'
  // the lifecycle and the preview (FIX-MGMT-005 D-6)
  | 'transition_invalid'
  | 'immutable'
  | 'values_invalid'
  | 'separation_required'
  | 'window_invalid'
  | 'scope_conflict'
  | 'reason_required'
  | 'test_values'
  | 'context_invalid'
  | 'policy_unavailable'
  | 'unresolved';

/** The request fields a refusal can name (the create body's own fields). */
export const POLICY_FIELDS = ['scope', 'values', 'effective_from', 'effective_to'] as const;
export type PolicyField = (typeof POLICY_FIELDS)[number];

/** `POLICY_SCOPE_INVALID` `details.reason` (the domain's closed set, plus the route's `unknown-node`). */
export const SCOPE_REASONS = [
  'missing-ancestor',
  'malformed-country',
  'malformed-state',
  'state-outside-country',
  'malformed-identifier',
  'trade-not-supported',
  'unknown-level',
  'unknown-node',
] as const;
export type ScopeReason = (typeof SCOPE_REASONS)[number];

export interface PolicyRefusal extends Refusal<PolicyRefusalId> {
  /** The fields a `request_invalid` names, from the closed set; empty when none is known. */
  readonly fields?: readonly PolicyField[];
  /** Why a scope was refused, from the closed set. */
  readonly scopeReason?: ScopeReason;
  /** Why a lifecycle step was refused, in plain words from a closed set of `details`; no server prose. */
  readonly because?: string;
}

export const POLICY_CODES: Readonly<Record<string, Mapped<PolicyRefusalId>>> = Object.freeze({
  RISK_REQUEST_INVALID: { id: 'request_invalid', effect: 'keep' },
  POLICY_SCOPE_INVALID: { id: 'scope_invalid', effect: 'keep' },
  // the declared set is code: a name not declared here will not become declared by trying again
  POLICY_NOT_DECLARED: { id: 'not_declared', effect: 'refetch' },
  RISK_ACTOR_NOT_PERMITTED: { id: 'actor_not_permitted', effect: 'keep' },
  RISK_INPUT_SOURCE_UNAVAILABLE: { id: 'source_unavailable', effect: 'keep' },
  RISK_WRITE_REJECTED: { id: 'write_rejected', effect: 'keep' },
  POLICY_VERSION_NOT_FOUND: { id: 'version_not_found', effect: 'refetch' },
  POLICY_DECISION_NOT_FOUND: { id: 'decision_not_found', effect: 'keep' },
  // someone else moved the version on: read it again before anything else (FIX-MGMT-005 D-6)
  POLICY_VERSION_TRANSITION_INVALID: { id: 'transition_invalid', effect: 'refetch' },
  POLICY_VERSION_IMMUTABLE: { id: 'immutable', effect: 'refetch' },
  POLICY_VERSION_VALUES_INVALID: { id: 'values_invalid', effect: 'keep' },
  POLICY_APPROVAL_SEPARATION_REQUIRED: { id: 'separation_required', effect: 'keep' },
  POLICY_EFFECTIVE_WINDOW_INVALID: { id: 'window_invalid', effect: 'keep' },
  POLICY_SCOPE_CONFLICT: { id: 'scope_conflict', effect: 'keep' },
  RISK_TRANSITION_REASON_REQUIRED: { id: 'reason_required', effect: 'keep' },
  POLICY_TEST_VALUES_NOT_PERMITTED: { id: 'test_values', effect: 'keep' },
  POLICY_CONTEXT_INVALID: { id: 'context_invalid', effect: 'keep' },
  POLICY_SOURCE_UNAVAILABLE: { id: 'policy_unavailable', effect: 'keep' },
  POLICY_UNRESOLVED: { id: 'unresolved', effect: 'keep' },
});

function fieldsOf(details: Readonly<Record<string, unknown>>): readonly PolicyField[] {
  const named = details.fields;
  if (!Array.isArray(named)) return [];
  return POLICY_FIELDS.filter((field) => named.includes(field));
}

function scopeReasonOf(details: Readonly<Record<string, unknown>>): ScopeReason | undefined {
  const reason = details.reason;
  return SCOPE_REASONS.find((known) => known === reason);
}

/** Plain words for the closed `details` values of the lifecycle refusals (risk-errors.ts). */
const BECAUSE: Readonly<Record<string, Readonly<Record<string, string>>>> = Object.freeze({
  separation_required: {
    'self-approval-environment':
      'You created this version, and here its creator may not approve it. Another administrator must approve it.',
    'self-approval-not-sole-holder':
      'You created this version, and you are not the only administrator who may approve, so another one must.',
  },
  values_invalid: {
    'missing-parameter': 'A parameter the policy declares has no value.',
    'extra-parameter': 'The version holds a parameter the policy does not declare.',
    'wrong-kind': 'A value is not of the kind the policy declares.',
    'other-policy': 'The values belong to another policy.',
    'value-not-allowed': 'The policy does not allow one of the values.',
  },
  window_invalid: {
    'back-dated': 'Its start is in the past, and a version is never back-dated.',
    'end-not-after-start': 'Its end is not after its start.',
  },
  scope_conflict: {
    'exclusive-scope': 'Another active version already applies at the same scope in that period.',
    'predecessor-starts-later':
      'The active version at the same scope starts later than this one, so it cannot be closed by it.',
    'incomparable-scopes':
      'Two active versions could both apply to one place with no rule to choose; a version at their combined scope must be active first.',
  },
  reason_required: {
    missing: 'Give a reason.',
    'too-long': 'The reason is longer than 1,000 characters.',
    'control-character': 'The reason holds a character that is not allowed.',
    'fixed-reason-required': 'This change accepts only a fixed reason.',
  },
  context_invalid: {
    'not-object': 'The context must be a JSON object.',
    'unknown-property': 'The context has a property the policy does not read.',
    'missing-property': 'The context lacks a property the policy needs.',
    'wrong-type': 'A context property has the wrong type.',
    'not-in-enum': 'A context property is not one of its allowed values.',
    'malformed-identifier': 'A context identifier is not valid.',
    'malformed-date': 'A context date is not valid.',
    'out-of-bounds': 'A context number is out of bounds.',
  },
  transition_invalid: {
    validate: 'Only a draft can be validated.',
    approve: 'Only a validated version can be approved.',
    activate: 'Only an approved version can be activated.',
    retire: 'Only an active version can be retired.',
    abandon: 'Only a version that was never active can be abandoned.',
  },
});

const DETAIL_KEY: Readonly<Partial<Record<PolicyRefusalId, string>>> = Object.freeze({
  separation_required: 'reason',
  values_invalid: 'reason',
  window_invalid: 'reason',
  scope_conflict: 'rule',
  reason_required: 'reason',
  context_invalid: 'violation',
  transition_invalid: 'operation',
});

const VERSION_LABEL = /^v[1-9][0-9]{0,8}$/;

function becauseOf(
  id: PolicyRefusalId | BaseRefusalId,
  details: Readonly<Record<string, unknown>>,
): string | undefined {
  const key = DETAIL_KEY[id as PolicyRefusalId];
  if (key === undefined) return undefined;
  const value = details[key];
  const map = Object.hasOwn(BECAUSE, id) ? BECAUSE[id] : undefined;
  // own keys only: a detail such as `constructor` must not reach an inherited value
  const text =
    typeof value === 'string' && map !== undefined && Object.hasOwn(map, value)
      ? map[value]
      : undefined;
  if (text === undefined) return undefined;
  if (id !== 'scope_conflict' || !Array.isArray(details.versions)) return text;
  const named = details.versions.filter(
    (label): label is string => typeof label === 'string' && VERSION_LABEL.test(label),
  );
  return named.length === 0 ? text : `${text} In conflict: ${named.join(', ')}.`;
}

export function policyRefusalOf(failure: ApiFailure): PolicyRefusal {
  const refusal = refusalWith(POLICY_CODES, failure);
  if (failure.kind !== 'api') return refusal;
  const because = becauseOf(refusal.id, failure.details);
  if (because !== undefined) return { ...refusal, because };
  if (refusal.id === 'request_invalid') return { ...refusal, fields: fieldsOf(failure.details) };
  if (refusal.id === 'scope_invalid') {
    const scopeReason = scopeReasonOf(failure.details);
    return scopeReason === undefined ? refusal : { ...refusal, scopeReason };
  }
  return refusal;
}

const OWN_COPY: Readonly<Record<PolicyRefusalId, RefusalCopy>> = Object.freeze({
  request_invalid: {
    title: 'The server did not accept part of the version',
    body: 'Any field it named is marked below. What you typed is kept. Nothing was written.',
  },
  scope_invalid: {
    title: 'The server did not accept the scope',
    body: 'The reason is shown at the scope. What you typed is kept. Nothing was written.',
  },
  not_declared: {
    title: 'This policy is not declared by the service',
    body: 'A version can be created only for a policy the service declares in code. Nothing was written.',
  },
  actor_not_permitted: {
    title: 'Your account may not author policy versions',
    body: 'Nothing was written. Ask an administrator if you need this.',
  },
  source_unavailable: {
    title: 'The market or region could not be checked just now',
    body: 'Nothing was written. What you typed is kept; try again in a moment.',
  },
  write_rejected: {
    title: 'The version could not be saved',
    body: 'Nothing was written. Try once more; if it keeps happening, contact your administrator with the reference below.',
  },
  version_not_found: {
    title: 'That version was not found',
    body: 'Check the link, or open the policy again from the list.',
  },
  decision_not_found: {
    title: 'No decision with that identifier can be shown',
    body: 'Either it does not exist or your account may not read it. Check the identifier.',
  },
  transition_invalid: {
    title: 'The version is no longer in the state you saw',
    body: 'Nothing was changed. The versions were read again; check its state before you act.',
  },
  immutable: {
    title: 'The version can no longer be changed',
    body: 'Nothing was changed. A change is a new version. The versions were read again.',
  },
  values_invalid: {
    title: 'The values do not match the policy',
    body: 'Nothing was changed; the version stays a draft. Create a new version with correct values.',
  },
  separation_required: {
    title: 'You may not approve this version',
    body: 'Nothing was changed. A policy version is approved by someone other than its author.',
  },
  window_invalid: {
    title: 'The version cannot be activated for its stored period',
    body: 'Nothing was changed. The period is fixed on the version: create a new version with a period that starts now or later.',
  },
  scope_conflict: {
    title: 'The change would leave conflicting versions in force',
    body: 'Nothing was changed.',
  },
  reason_required: {
    title: 'The reason was not accepted',
    body: 'Nothing was changed. What you typed is kept.',
  },
  test_values: {
    title: 'A version with test or placeholder values cannot be approved or activated here',
    body: 'Nothing was changed. A version holding test values, or marked as a placeholder, may be approved and activated in Development and Staging only.',
  },
  context_invalid: {
    title: 'The context does not match the policy',
    body: 'Nothing was recorded. What you typed is kept.',
  },
  policy_unavailable: {
    title: 'The policy could not be evaluated just now',
    body: 'Nothing was recorded. Try again in a moment.',
  },
  unresolved: {
    title: 'The policy is not decided for this subject',
    body: 'No active version applies, or the one that applies holds a value that is still to be decided. A real request would be refused (fails closed). Nothing was recorded.',
  },
});

/** The copy of one refusal, with its plain-words reason when the server named one. */
export function policyRefusalCopy(refusal: PolicyRefusal): RefusalCopy {
  const copy = policyCopy(refusal.id);
  return refusal.because === undefined
    ? copy
    : { ...copy, body: `${refusal.because} ${copy.body}` };
}

export function policyCopy(id: PolicyRefusalId | BaseRefusalId): RefusalCopy {
  return (
    (OWN_COPY as Readonly<Record<string, RefusalCopy>>)[id] ??
    BASE_REFUSAL_COPY[id as BaseRefusalId]
  );
}

/** What a scope refusal means, in plain words, by reason. */
export const SCOPE_REASON_TEXT: Readonly<Record<ScopeReason, string>> = Object.freeze({
  'missing-ancestor': 'A level was given without the level above it.',
  'malformed-country': 'The country must be two capital letters, for example US.',
  'malformed-state': 'The state must be an ISO 3166-2 code such as US-TX.',
  'state-outside-country': 'The state does not belong to that country.',
  'malformed-identifier': 'The market or region identifier is not valid.',
  'trade-not-supported': 'This policy cannot be set for one trade.',
  'unknown-level': 'That is not a scope the service accepts.',
  'unknown-node': 'No market, region or active trade with that identifier exists.',
});
