import { AppError } from '@fixora/platform-errors';

import type { ManualAction } from '../aggregates/model.js';
import {
  OPERATIONS_CASE_KIND_UNKNOWN,
  OPERATIONS_SUBJECT_TYPE_NOT_ALLOWED,
} from '../errors/operations-application-errors.js';
import {
  OPERATIONS_MANUAL_ACTION_KIND_UNKNOWN,
  OPERATIONS_MANUAL_ACTION_TARGET_NOT_ALLOWED,
} from '../errors/operations-rule-errors.js';
import { type CaseKindEntry, caseKindEntry } from '../value-objects/catalogue.js';
import { isCode, isDate, isUuid } from '../value-objects/checks.js';
import { type Duty, isDuty } from './separation-of-duties.js';

/**
 * The six invariants of specification section 6 as pure rules (FIX-OPS-003 plan D-11, section 5).
 * Invariant 4 (the timeline is a projection) has no function: no rule takes a timeline input, and
 * `sources.test.ts` holds that no machine module names one.
 */

// Invariant 1: Operations owns the human case, not the underlying business entity --------------

export interface CaseSubjectReference {
  readonly entry: CaseKindEntry;
  readonly subjectType: string;
  readonly subjectId: string;
}

/**
 * A case's subject is one of its kind's record kinds and an id, by reference only: nothing of the
 * owning domain's record is read, copied or decided here.
 */
export function caseSubjectReference(
  caseKind: string,
  subjectType: string,
  subjectId: string,
): CaseSubjectReference {
  const entry = caseKindEntry(caseKind);
  if (entry === undefined) throw new AppError(OPERATIONS_CASE_KIND_UNKNOWN);
  if (!entry.subjectTypes.includes(subjectType)) {
    throw new AppError(OPERATIONS_SUBJECT_TYPE_NOT_ALLOWED);
  }
  if (!isUuid(subjectId)) throw new TypeError('caseSubjectReference: subjectId is not a uuid');
  return Object.freeze({ entry, subjectType, subjectId });
}

// Invariants 2 and 6: one declared owning-domain operation per kind -----------------------------

/** The domains a manual action may change, by their workspace names; never Operations itself. */
export const OWNING_DOMAINS = Object.freeze([
  'commerce',
  'customer-identity',
  'diagnosis-ai',
  'ecosystem',
  'engagement',
  'growth',
  'home-intelligence',
  'intelligence',
  'marketplace-fulfillment',
  'marketplace-supply',
  'service-execution',
  'trust-risk',
] as const);
export type OwningDomain = (typeof OWNING_DOMAINS)[number];

/**
 * One manual-action kind (OD-W8-17 A): exactly one existing owning-domain staff operation, reached
 * through a declared port (FIX-OPS-002 Part 2), on one record type of that domain, with its duty
 * (OD-W8-04).
 */
export interface ManualActionKindDeclaration {
  readonly kind: string;
  readonly owningDomain: OwningDomain;
  /** The port operation's name, `camelCase`. */
  readonly operation: string;
  readonly targetType: string;
  readonly duty: Duty;
  /**
   * FIX-OPS-006 D-2: the closed input the kind's owning command needs beyond the record, the
   * person and the reason, by field name. Left out, the kind takes none (`{}`).
   */
  readonly input?: Readonly<Record<string, InputFieldType>>;
}

/**
 * The types an input field may have: a lower-case uuid, or a record version (an integer from 1). A
 * uuid field's name ends `_id` and a version field's `_version`.
 */
export const INPUT_FIELD_TYPES = Object.freeze(['uuid', 'version'] as const);
export type InputFieldType = (typeof INPUT_FIELD_TYPES)[number];

const INPUT_FIELD_NAME = /^[a-z][a-z0-9_]{0,63}$/;
/** No kind needs more; the column bounds the whole object (migration 0138). */
export const INPUT_FIELDS_MAX = 8;

const fieldValid = (type: InputFieldType, value: unknown): boolean =>
  type === 'uuid' ? isUuid(value) : Number.isSafeInteger(value) && (value as number) >= 1;

/**
 * The proposal's input against the kind's declaration (FIX-OPS-006 D-2): a plain object holding
 * exactly the declared fields, each of its type. Answers the checked, frozen object, or `undefined`
 * for any other shape (a missing or extra field, a wrong type, not an object). A kind that declares
 * none takes `{}`, and a proposal that sends none is read as `{}`.
 */
export function checkRecordedInput(
  declaration: ManualActionKindDeclaration,
  input: unknown,
): Readonly<Record<string, string | number>> | undefined {
  const declared = declaration.input ?? {};
  const names = Object.keys(declared);
  const given = input === undefined ? {} : input;
  if (typeof given !== 'object' || given === null || Array.isArray(given)) return undefined;
  if (Object.getPrototypeOf(given) !== Object.prototype) return undefined;
  const sent = given as Record<string, unknown>;
  const keys = Object.keys(sent);
  if (keys.length !== names.length) return undefined;
  const checked: Record<string, string | number> = {};
  for (const name of names) {
    const type = declared[name];
    if (type === undefined || !Object.hasOwn(sent, name) || !fieldValid(type, sent[name])) {
      return undefined;
    }
    checked[name] = sent[name] as string | number;
  }
  return Object.freeze(checked);
}

/**
 * The declared kinds (FIX-OPS-002 Part 2, plan D-21; OD-W8-17 A): each names one existing staff
 * command of its owning domain that takes nothing but the record, the person and the reason, so the
 * proposal fixes everything the call sends. The kinds OD-W8-17 A lists that need more input (the
 * dispatch assign names a technician, the credential decisions a decision body, the eligibility
 * override its scope) wait for a recorded-input column (G-OPS-002-4); the stranded-review hand-over
 * waits for Diagnosis to build its command. A kind is usable only where the composition also
 * passes its port (D-22).
 */
export const MANUAL_ACTION_KINDS: readonly ManualActionKindDeclaration[] = Object.freeze([
  // FIX-FUL-008: the staff takeover of an assigned or scheduled request back to MANUAL_DISPATCH
  Object.freeze({
    kind: 'DISPATCH_TAKEOVER',
    owningDomain: 'marketplace-fulfillment',
    operation: 'takeOverServiceRequest',
    targetType: 'SERVICE_REQUEST',
    duty: 'STANDARD',
  }),
  // OD-W5-06 A: a person confirms the path the technician recorded after a rejection
  Object.freeze({
    kind: 'REJECTION_PATH_CONFIRM',
    owningDomain: 'service-execution',
    operation: 'confirmRejectionPath',
    targetType: 'WORK_ORDER',
    duty: 'STANDARD',
  }),
  // OD-SVC-003-02: the staff close of a work order stranded after its assignment ended; the
  // proposal's reason is the close reason, checked against Service Execution's own list
  Object.freeze({
    kind: 'WORK_ORDER_STAFF_CLOSE',
    owningDomain: 'service-execution',
    operation: 'closeWorkOrderAfterAssignmentEnded',
    targetType: 'WORK_ORDER',
    duty: 'STANDARD',
  }),
  // FIX-OPS-006 D-3: the staff assign of a request in MANUAL_DISPATCH to the recorded technician;
  // Fulfillment checks eligibility again and refuses the caller's own row
  Object.freeze({
    kind: 'DISPATCH_ASSIGN',
    owningDomain: 'marketplace-fulfillment',
    operation: 'assignTechnician',
    targetType: 'SERVICE_REQUEST',
    duty: 'STANDARD',
    input: Object.freeze({ assignee_technician_id: 'uuid' }),
  }),
  // FIX-OPS-006 D-4: the staff decision on a credential at the version the proposer read, so a
  // credential that changed since is Supply's VERSION_CONFLICT, never a silent re-read
  Object.freeze({
    kind: 'CREDENTIAL_VERIFY',
    owningDomain: 'marketplace-supply',
    operation: 'verifyCredential',
    targetType: 'CREDENTIAL',
    duty: 'STANDARD',
    input: Object.freeze({ credential_version: 'version' }),
  }),
  // the reject's reason is the action's own, checked at the proposal against Supply's list
  Object.freeze({
    kind: 'CREDENTIAL_REJECT',
    owningDomain: 'marketplace-supply',
    operation: 'rejectCredential',
    targetType: 'CREDENTIAL',
    duty: 'STANDARD',
    input: Object.freeze({ credential_version: 'version' }),
  }),
]);

const OPERATION_NAME = /^[a-z][A-Za-z0-9]{1,63}$/;

function inputDeclarationValid(input: ManualActionKindDeclaration['input']): boolean {
  if (input === undefined) return true;
  const entries = Object.entries(input);
  return (
    entries.length <= INPUT_FIELDS_MAX &&
    entries.every(
      ([name, type]) =>
        INPUT_FIELD_NAME.test(name) &&
        (INPUT_FIELD_TYPES as readonly string[]).includes(type) &&
        // the name says what the value is, so an audit summary of it is an identifier or a
        // version by its key (FIX-OPS-005 D-10): a uuid field ends `_id`, a version `_version`
        name.endsWith(type === 'uuid' ? '_id' : '_version'),
    )
  );
}

/** A list of declarations is well formed: every field valid, each kind once. A bad list is a programming error. */
export function validateKindDeclarations(
  kinds: readonly ManualActionKindDeclaration[],
): readonly ManualActionKindDeclaration[] {
  const seen = new Set<string>();
  for (const k of kinds) {
    const valid =
      isCode(k.kind) &&
      (OWNING_DOMAINS as readonly string[]).includes(k.owningDomain) &&
      typeof k.operation === 'string' &&
      OPERATION_NAME.test(k.operation) &&
      isCode(k.targetType) &&
      isDuty(k.duty) &&
      inputDeclarationValid(k.input);
    if (!valid) throw new TypeError(`validateKindDeclarations: ${k.kind} is malformed`);
    if (seen.has(k.kind)) throw new TypeError(`validateKindDeclarations: ${k.kind} twice`);
    seen.add(k.kind);
  }
  return kinds;
}

/** The one declaration of `actionKind`, or `OPERATIONS_MANUAL_ACTION_KIND_UNKNOWN`. */
export function declaredKind(
  kinds: readonly ManualActionKindDeclaration[],
  actionKind: string,
): ManualActionKindDeclaration {
  const found = validateKindDeclarations(kinds).filter((k) => k.kind === actionKind);
  const [only] = found;
  if (only === undefined) throw new AppError(OPERATIONS_MANUAL_ACTION_KIND_UNKNOWN);
  return only;
}

/** The target is the record type the kind's operation changes. */
export function requireDeclaredTarget(
  declaration: ManualActionKindDeclaration,
  targetType: string,
): void {
  if (declaration.targetType !== targetType) {
    throw new AppError(OPERATIONS_MANUAL_ACTION_TARGET_NOT_ALLOWED);
  }
}

// Invariant 3: a high-impact manual action records actor, reason, authorization and result -----

/**
 * A finished action names its proposer and reason, its authorizer and time, its execution operation
 * and start, and its outcome and finish. A record without one of them is a programming error: the
 * machine never builds it.
 */
export function requireAccountable(action: ManualAction): void {
  const accountable =
    isUuid(action.proposedByUserId) &&
    isCode(action.reasonCode) &&
    isUuid(action.authorizedByUserId) &&
    isDate(action.authorizedAt) &&
    isUuid(action.executionOperationId) &&
    isDate(action.executionStartedAt) &&
    isCode(action.outcomeCode) &&
    isDate(action.finishedAt);
  if (!accountable) {
    throw new TypeError('requireAccountable: a finished manual action lacks a recorded step');
  }
}

// Invariant 5: queue assignment does not grant permissions beyond the actor's role -------------

export interface ActorAuthorityFacts {
  /** The permission keys the actor's roles hold (Customer & Identity, via the route). */
  readonly roleKeys: readonly string[];
  /** Whether the actor holds the case's current assignment: never an authority. */
  readonly isCurrentAssignee: boolean;
}

/** The keys an actor may use: their roles' keys; an assignment adds none. */
export function effectivePermissions(facts: ActorAuthorityFacts): readonly string[] {
  return Object.freeze([...new Set(facts.roleKeys)]);
}
