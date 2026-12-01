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
 * The Platform codes the audit routes this screen calls answer (FIX-MGMT-013 D-7; the routes'
 * `x-fixora-error-codes`, held to this table by `refusals.test.ts`). Everything else is the base
 * mapping, which denies by default. Only the closed `fields` of a refusal are read; no server prose
 * and no identifier reaches the screen.
 */

export type AuditRefusalId = 'query_invalid' | 'record_not_found' | 'reason_required';

/** The query and body fields a refusal can name. */
export const AUDIT_FIELDS = [
  'resource_type',
  'resource_id',
  'actor_id',
  'action',
  'occurred_from',
  'occurred_before',
  'after',
  'query',
  'reason',
] as const;
export type AuditField = (typeof AUDIT_FIELDS)[number];

export interface AuditRefusal extends Refusal<AuditRefusalId> {
  /** The fields a `query_invalid` or `reason_required` names, from the closed set. */
  readonly fields?: readonly AuditField[];
}

export const AUDIT_CODES: Readonly<Record<string, Mapped<AuditRefusalId>>> = Object.freeze({
  PLATFORM_RECORD_QUERY_INVALID: { id: 'query_invalid', effect: 'keep' },
  // the row is not there: nothing to read again, the list stays as read
  PLATFORM_RECORD_NOT_FOUND: { id: 'record_not_found', effect: 'keep' },
  PLATFORM_RECORD_REASON_REQUIRED: { id: 'reason_required', effect: 'keep' },
});

function fieldsOf(details: Readonly<Record<string, unknown>>): readonly AuditField[] {
  const raw = Object.hasOwn(details, 'fields') ? details.fields : undefined;
  if (!Array.isArray(raw)) return [];
  return AUDIT_FIELDS.filter((field) => raw.includes(field));
}

/** The refusal of a failure on an audit route. */
export function auditRefusalOf(failure: ApiFailure): AuditRefusal {
  const refusal = refusalWith(AUDIT_CODES, failure);
  if (failure.kind !== 'api') return refusal;
  if (refusal.id === 'query_invalid' || refusal.id === 'reason_required') {
    return { ...refusal, fields: fieldsOf(failure.details) };
  }
  return refusal;
}

const OWN_COPY: Readonly<Record<AuditRefusalId, RefusalCopy>> = Object.freeze({
  query_invalid: {
    title: 'The server did not accept the filter',
    body: 'Check the area, the account identifier and the dates. Nothing was read.',
  },
  record_not_found: {
    title: 'That audit entry was not found',
    body: 'Nothing was shown and nothing was recorded.',
  },
  reason_required: {
    title: 'A reason is required',
    body: 'Give a reason of one line, at most 500 characters. What you typed is kept.',
  },
});

export function auditCopy(id: AuditRefusalId | BaseRefusalId): RefusalCopy {
  return (
    (OWN_COPY as Readonly<Record<string, RefusalCopy>>)[id] ??
    BASE_REFUSAL_COPY[id as BaseRefusalId]
  );
}
