import type { AuditEventListResponse } from '@fixora/api-client';

import { readCall } from '../dispatch/dispatch-api';
import type { CaseDeps, CaseResult } from './case-api';
import { caseRefusalOf } from './refusals';

/**
 * The audit trail of a case, of one of its manual actions and of the record the case concerns
 * (FIX-OPSW-012 D-1 to D-5), from the platform read FIX-PLAT-009 added (`listAuditEvents`,
 * `audit-event.read`, administrators only: OD-W8-08 A). Every read is itself audited by the server,
 * so a trail is read only when a person asks for it, never with the case. Each row is shown as the
 * server sent it: identifiers, the action, the time and whether a reason and summaries are recorded;
 * the text itself is never in this answer (its reveal is Management's, FIX-MGMT-013).
 */

export type AuditPage = AuditEventListResponse;
export type AuditRow = AuditPage['audit_events'][number];

/** What a trail is about: the audit resource the rows name. */
export interface AuditSubject {
  readonly resourceType: string;
  readonly resourceId: string;
}

/** The audit resource type of an Operations case and of a manual action (the domain's own rows). */
export const CASE_AUDIT_TYPE = 'ops_case';
export const MANUAL_ACTION_AUDIT_TYPE = 'manual_action';

/**
 * The audit resource type of a case subject: the owning domains write their rows under the subject
 * type in lower case (`SERVICE_REQUEST` is `service_request`). A type that does not fit the server's
 * token (letters, digits, `_`, `-`) has no trail to ask for.
 */
export function subjectAuditType(subjectType: string): string | null {
  const type = subjectType.toLowerCase();
  return /^[a-z][a-z0-9_-]{0,63}$/.test(type) ? type : null;
}

/** ListAuditEvents for one resource, newest first; `after` reads the older page. */
export const readAuditTrail = (
  deps: CaseDeps,
  subject: AuditSubject,
  after?: string,
): Promise<CaseResult<AuditPage>> =>
  readCall(
    deps,
    (correlationId) =>
      deps.api.call('listAuditEvents', {
        query: {
          resource_type: subject.resourceType,
          resource_id: subject.resourceId,
          ...(after === undefined ? {} : { after }),
        },
        correlationId,
      }),
    caseRefusalOf,
  );

/** Appends an older page, keeping each row once (by its id), in the server's order. */
export function appendAuditPage(
  shown: readonly AuditRow[],
  page: readonly AuditRow[],
): readonly AuditRow[] {
  const seen = new Set(shown.map((r) => r.audit_id));
  return Object.freeze([...shown, ...page.filter((r) => !seen.has(r.audit_id))]);
}

/** A field the server withheld is said to be withheld, never guessed (AC-2). */
export const WITHHELD = 'withheld';

export type WithheldField = AuditRow['withheld'][number];

/** The value of a row's field as shown: the server's value, "withheld", or "not recorded". */
export function shownField(row: AuditRow, field: WithheldField): string {
  if (row.withheld.includes(field)) return WITHHELD;
  return row[field] ?? 'not recorded';
}

/** What the row says is recorded beside it (never the text). */
export function recordedParts(row: AuditRow): string {
  const parts = [
    row.reason_recorded ? 'a reason' : null,
    row.before_recorded ? 'the state before' : null,
    row.after_recorded ? 'the state after' : null,
  ].filter((p): p is string => p !== null);
  return parts.length === 0 ? 'Nothing else is recorded.' : `Recorded: ${parts.join(', ')}.`;
}
