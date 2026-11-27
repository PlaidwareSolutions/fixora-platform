import { isRecord } from '@fixora/shared-types';

import { uuid, validDate } from '../value-objects/identifiers.js';

/**
 * The Incident aggregate (FIX-RISK-007 decisions D-1 and D-4; Trust & Risk specification sections 3,
 * 5 and 6; OD-W5-14), in `risk.incidents`: a governed record that a safety or loss event happened
 * during service, opened by a person from the approved reason list. It is held against the work
 * order by plain references (the work order and its service request, Service Execution ids, no
 * foreign key) and holds no free text, no severity, no party id and no media or evidence reference.
 * Its content is fixed once recorded and rows are never deleted (`risk.incidents` guards). Nothing in
 * this module or its repository acts on an incident: no consequence, eligibility effect or
 * notification follows (OD-W5-14).
 */

/**
 * The incident statuses. Only `OPEN` exists: no decision names what follows an incident (who closes
 * one, or why), so no transition command exists (OD-RISK-007-02). Refused by `incidents_status_check`
 * too.
 */
export const INCIDENT_STATUSES = Object.freeze(['OPEN'] as const);

export type IncidentStatus = (typeof INCIDENT_STATUSES)[number];

export function isIncidentStatus(value: unknown): value is IncidentStatus {
  return typeof value === 'string' && (INCIDENT_STATUSES as readonly string[]).includes(value);
}

/**
 * The grammar of a reason code (the `incidents_reason_code_check` CHECK and the policy's own logic):
 * an opaque upper-case token. Which codes exist is the approved policy version's, never this module's.
 */
const REASON_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;

export function isIncidentReasonCode(value: unknown): value is string {
  return typeof value === 'string' && REASON_CODE.test(value);
}

/** The aggregate as the repository reads it. */
export interface IncidentAggregate {
  readonly id: string;
  readonly workOrderId: string;
  readonly serviceRequestId: string;
  readonly reasonCode: string;
  /** The `trust-risk.incident-reasons` version that listed the reason code. */
  readonly reasonPolicyVersionId: string;
  readonly occurredAt: Date;
  readonly status: IncidentStatus;
  /** The person who opened it (internal user id); never a system actor. */
  readonly openedBy: { readonly type: 'user'; readonly id: string };
  readonly operationId: string;
  readonly version: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** What `open` inserts; the incident starts `OPEN`. */
export interface NewIncident {
  readonly workOrderId: string;
  readonly serviceRequestId: string;
  readonly reasonCode: string;
  readonly reasonPolicyVersionId: string;
  readonly occurredAt: Date;
  readonly openedBy: { readonly type: 'user'; readonly id: string };
  readonly operationId: string;
}

/**
 * Checks and normalises an incident before any statement: uuids lower-cased, a reason code of the
 * token grammar, a valid occurrence instant and a `user` opener. The `TypeError` names the field and
 * the rule, never the value.
 */
export function newIncident(input: unknown): NewIncident {
  if (!isRecord(input)) throw new TypeError('newIncident: input must be an object');
  if (!isIncidentReasonCode(input.reasonCode)) {
    throw new TypeError('newIncident: reasonCode must be an upper-case token');
  }
  const opener = input.openedBy;
  if (!isRecord(opener) || opener.type !== 'user') {
    throw new TypeError(
      'newIncident: openedBy must be a user (nothing opens an incident by itself)',
    );
  }
  return Object.freeze({
    workOrderId: uuid(input.workOrderId, 'newIncident: workOrderId'),
    serviceRequestId: uuid(input.serviceRequestId, 'newIncident: serviceRequestId'),
    reasonCode: input.reasonCode,
    reasonPolicyVersionId: uuid(input.reasonPolicyVersionId, 'newIncident: reasonPolicyVersionId'),
    occurredAt: validDate(input.occurredAt, 'newIncident: occurredAt'),
    openedBy: Object.freeze({
      type: 'user' as const,
      id: uuid(opener.id, 'newIncident: openedBy.id'),
    }),
    operationId: uuid(input.operationId, 'newIncident: operationId'),
  });
}

/**
 * True when the stored incident is what `input` asks to open (an identical retry). The reason list
 * version is not compared: it is derived by the command, not requested, and a retry after another
 * list came into force (or after the list was retired) returns the incident as first stored.
 */
export function isSameIncidentRequest(
  stored: IncidentAggregate,
  input: Omit<NewIncident, 'reasonPolicyVersionId'>,
): boolean {
  return (
    stored.workOrderId === input.workOrderId &&
    stored.serviceRequestId === input.serviceRequestId &&
    stored.reasonCode === input.reasonCode &&
    stored.occurredAt.getTime() === input.occurredAt.getTime() &&
    stored.openedBy.id === input.openedBy.id
  );
}
