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
  | 'decision_not_found';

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

export function policyRefusalOf(failure: ApiFailure): PolicyRefusal {
  const refusal = refusalWith(POLICY_CODES, failure);
  if (failure.kind !== 'api') return refusal;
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
    body: 'The fields it named are marked below. What you typed is kept. Nothing was written.',
  },
  scope_invalid: {
    title: 'The server did not accept the scope',
    body: 'The reason is shown at the scope. What you typed is kept. Nothing was written.',
  },
  not_declared: {
    title: 'This policy is not declared by the service',
    body: 'A version can be created only for a policy the service declares in code. Nothing was written. The policies were read again.',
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
    body: 'The versions were read again.',
  },
  decision_not_found: {
    title: 'No decision with that identifier can be shown',
    body: 'Either it does not exist or your account may not read it. Check the identifier.',
  },
});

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
  'trade-not-supported': 'A trade cannot be a policy scope.',
  'unknown-level': 'That is not a scope the service accepts.',
  'unknown-node': 'No market or region with that identifier exists.',
});
