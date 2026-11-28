import { isRecord } from '@fixora/shared-types';

import {
  type ComplaintStatus,
  isComplaintStatus,
  isComplaintStep,
} from '../state-machines/complaint-state-machine.js';
import { uuid, validDate } from '../value-objects/identifiers.js';

/**
 * The Complaint aggregate (FIX-RISK-008 decisions D-1 and D-2; Trust & Risk specification sections
 * 3, 5, 6 and 18; OD-W6-15 placeholder), in `risk.complaints` with its step history in
 * `risk.complaint_transitions`: a governed record that a person works to closure. It is held against
 * the work order by plain references (the work order and its service request, Service Execution ids,
 * no foreign key) with the kind of subject it is about, and holds no free text, no severity, no party
 * id and no media or evidence reference. Its content is fixed once recorded; only the status moves,
 * one step at a time (`complaint-state-machine.ts`), and rows are never deleted. Nothing in this
 * module or its repository acts on a complaint: no consequence, eligibility effect or notification
 * follows (OD-W6-15 placeholder; FD-09).
 */

/**
 * What a complaint is about: the job itself, the technician on it or the contractor on it (the
 * requirement's objective). No party id is stored: it is derivable from the work order (G-RISK-008-1).
 * Refused by `complaints_subject_kind_check` too.
 */
export const COMPLAINT_SUBJECT_KINDS = Object.freeze([
  'WORK_ORDER',
  'TECHNICIAN',
  'CONTRACTOR',
] as const);

export type ComplaintSubjectKind = (typeof COMPLAINT_SUBJECT_KINDS)[number];

export function isComplaintSubjectKind(value: unknown): value is ComplaintSubjectKind {
  return (
    typeof value === 'string' && (COMPLAINT_SUBJECT_KINDS as readonly string[]).includes(value)
  );
}

/**
 * The grammar of a category code (the `complaints_category_code_check` CHECK and the policy's own
 * logic): an opaque upper-case token. Which codes exist is the approved policy version's, never this
 * module's.
 */
const CATEGORY_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;

export function isComplaintCategoryCode(value: unknown): value is string {
  return typeof value === 'string' && CATEGORY_CODE.test(value);
}

/** A person (internal user id); never a system actor. */
export interface ComplaintActor {
  readonly type: 'user';
  readonly id: string;
}

/** The aggregate as the repository reads it. */
export interface ComplaintAggregate {
  readonly id: string;
  readonly workOrderId: string;
  readonly serviceRequestId: string;
  readonly subjectKind: ComplaintSubjectKind;
  readonly categoryCode: string;
  /** The `trust-risk.complaint-categories` version that listed the category code. */
  readonly categoryPolicyVersionId: string;
  readonly status: ComplaintStatus;
  /** The person who opened it. */
  readonly openedBy: ComplaintActor;
  readonly operationId: string;
  readonly version: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** One stored step (`risk.complaint_transitions`). */
export interface ComplaintTransition {
  readonly id: string;
  readonly complaintId: string;
  readonly fromStatus: ComplaintStatus;
  readonly toStatus: ComplaintStatus;
  readonly actor: ComplaintActor;
  readonly operationId: string;
  readonly createdAt: Date;
}

/** What `open` inserts; the complaint starts `OPEN`. */
export interface NewComplaint {
  readonly workOrderId: string;
  readonly serviceRequestId: string;
  readonly subjectKind: ComplaintSubjectKind;
  readonly categoryCode: string;
  readonly categoryPolicyVersionId: string;
  readonly openedBy: ComplaintActor;
  readonly operationId: string;
}

function userActor(value: unknown, field: string): ComplaintActor {
  if (!isRecord(value) || value.type !== 'user') {
    throw new TypeError(`${field} must be a user (nothing acts on a complaint by itself)`);
  }
  return Object.freeze({ type: 'user' as const, id: uuid(value.id, `${field}.id`) });
}

/**
 * Checks and normalises a complaint before any statement: uuids lower-cased, a subject kind of the
 * closed set, a category code of the token grammar and a `user` opener. The `TypeError` names the
 * field and the rule, never the value.
 */
export function newComplaint(input: unknown): NewComplaint {
  if (!isRecord(input)) throw new TypeError('newComplaint: input must be an object');
  if (!isComplaintSubjectKind(input.subjectKind)) {
    throw new TypeError('newComplaint: subjectKind must be WORK_ORDER, TECHNICIAN or CONTRACTOR');
  }
  if (!isComplaintCategoryCode(input.categoryCode)) {
    throw new TypeError('newComplaint: categoryCode must be an upper-case token');
  }
  return Object.freeze({
    workOrderId: uuid(input.workOrderId, 'newComplaint: workOrderId'),
    serviceRequestId: uuid(input.serviceRequestId, 'newComplaint: serviceRequestId'),
    subjectKind: input.subjectKind,
    categoryCode: input.categoryCode,
    categoryPolicyVersionId: uuid(
      input.categoryPolicyVersionId,
      'newComplaint: categoryPolicyVersionId',
    ),
    openedBy: userActor(input.openedBy, 'newComplaint: openedBy'),
    operationId: uuid(input.operationId, 'newComplaint: operationId'),
  });
}

/**
 * True when the stored complaint is what `input` asks to open (an identical retry). The category list
 * version is not compared: it is derived by the command, not requested, and a retry after another
 * list came into force (or after the list was retired) returns the complaint as first stored.
 */
export function isSameComplaintRequest(
  stored: ComplaintAggregate,
  input: Omit<NewComplaint, 'categoryPolicyVersionId'>,
): boolean {
  return (
    stored.workOrderId === input.workOrderId &&
    stored.serviceRequestId === input.serviceRequestId &&
    stored.subjectKind === input.subjectKind &&
    stored.categoryCode === input.categoryCode &&
    stored.openedBy.id === input.openedBy.id
  );
}

/** What `advance` asks for: one step of one complaint at the version the caller read. */
export interface ComplaintAdvance {
  readonly complaintId: string;
  readonly from: ComplaintStatus;
  readonly to: ComplaintStatus;
  readonly expectedVersion: number;
  readonly actor: ComplaintActor;
  readonly operationId: string;
  /** The command instant: the step's time and the complaint's `updated_at`. */
  readonly at: Date;
}

export function complaintAdvance(input: unknown): ComplaintAdvance {
  if (!isRecord(input)) throw new TypeError('complaintAdvance: input must be an object');
  const version = input.expectedVersion;
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) {
    throw new TypeError('complaintAdvance: expectedVersion must be a positive integer');
  }
  const { from, to } = input;
  if (!isComplaintStatus(from) || !isComplaintStatus(to) || !isComplaintStep(from, to)) {
    throw new TypeError('complaintAdvance: from -> to must be one step of the complaint machine');
  }
  return Object.freeze({
    complaintId: uuid(input.complaintId, 'complaintAdvance: complaintId'),
    from,
    to,
    expectedVersion: version,
    actor: userActor(input.actor, 'complaintAdvance: actor'),
    operationId: uuid(input.operationId, 'complaintAdvance: operationId'),
    at: validDate(input.at, 'complaintAdvance: at'),
  });
}
