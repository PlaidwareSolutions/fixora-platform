import type { OpsCaseViewResponse, OpsManualActionView } from '@fixora/api-client';

import {
  OPS_ACTION_AUTHORIZE_PERMISSION,
  OPS_ACTION_EXECUTE_PERMISSION,
  OPS_ACTION_PROPOSE_PERMISSION,
} from '../access';
import {
  CREDENTIAL_REJECTION_REASONS,
  DISPATCH_ESCALATION_REASONS,
  type ReasonOption,
  TAKEOVER_REASONS,
  WORK_ORDER_CLOSE_REASONS,
} from '../reason-codes';
import { type CaseState, WORKING_STATES } from './offer';

/**
 * The manual-action kinds the workspace offers (FIX-OPSW-011 D-2, D-3), mirroring the server's
 * declared kinds (`MANUAL_ACTION_KINDS`, OD-W8-17 A) and the execute route's owning keys. Each is
 * proposed on the case's own subject, so the record a person proposes is always the one the case is
 * about; the credential kinds (FIX-OPS-006 D-8) are proposed on a case about a technician or a
 * contractor and name the credential, which the workspace does not read (G-OPS-006-2). A kind with
 * no closed reason list is not offered (G-OPSW-011-1, G-OPS-006-3). Presentation only: the routes
 * decide every step; `manual-actions.test.ts` holds this table to the server's.
 */

export type ManualActionKind =
  | 'DISPATCH_TAKEOVER'
  | 'REJECTION_PATH_CONFIRM'
  | 'WORK_ORDER_STAFF_CLOSE'
  | 'DISPATCH_ASSIGN'
  | 'CREDENTIAL_VERIFY'
  | 'CREDENTIAL_REJECT';

/** One field of a kind's recorded input (FIX-OPS-006 D-2), as the server declares it. */
export interface InputFieldEntry {
  readonly name: string;
  readonly type: 'uuid' | 'version';
  readonly label: string;
  /** Where the person finds what to type. */
  readonly hint?: string;
}

export interface KindEntry {
  readonly kind: ManualActionKind;
  readonly label: string;
  readonly targetType: 'SERVICE_REQUEST' | 'WORK_ORDER' | 'CREDENTIAL';
  /**
   * The case subject types the kind is offered on. Where the target type is one of them the target
   * is the case's subject; otherwise the person names the target record (`targetLabel`).
   */
  readonly subjectTypes: readonly string[];
  /** The label of the typed target identifier; left out, the target is the case's subject. */
  readonly targetLabel?: string;
  /** The recorded input the kind's owning command needs, in the server's order. */
  readonly input: readonly InputFieldEntry[];
  /** The owning domain's key the execute route also requires. */
  readonly owningPermission: string;
  /** What the owning command changes, in functional text. */
  readonly changes: string;
  /** The owning domain's closed reasons; `undefined`: none exists, the kind is not offered. */
  readonly reasons: readonly ReasonOption[] | undefined;
}

const field = (
  name: string,
  type: InputFieldEntry['type'],
  label: string,
  hint?: string,
): InputFieldEntry => Object.freeze({ name, type, label, ...(hint === undefined ? {} : { hint }) });

export const MANUAL_ACTION_KINDS: readonly KindEntry[] = Object.freeze([
  Object.freeze({
    kind: 'DISPATCH_TAKEOVER',
    label: 'Take over dispatch',
    targetType: 'SERVICE_REQUEST',
    subjectTypes: ['SERVICE_REQUEST'],
    input: [],
    owningPermission: 'dispatch.assign',
    changes:
      'Marketplace Fulfillment takes the service request back from its technician into manual dispatch, if its state still allows it.',
    reasons: TAKEOVER_REASONS,
  }),
  Object.freeze({
    kind: 'REJECTION_PATH_CONFIRM',
    label: 'Confirm the rejection path',
    targetType: 'WORK_ORDER',
    subjectTypes: ['WORK_ORDER'],
    input: [],
    owningPermission: 'work-order.rejection-path.confirm',
    changes: 'Service Execution confirms the path the technician recorded after the rejection.',
    // G-OPSW-011-1: no closed reason list exists for this kind, so it is not offered
    reasons: undefined,
  }),
  Object.freeze({
    kind: 'WORK_ORDER_STAFF_CLOSE',
    label: 'Close the work order (assignment ended)',
    targetType: 'WORK_ORDER',
    subjectTypes: ['WORK_ORDER'],
    input: [],
    owningPermission: 'work-order.ended-assignment.close',
    changes:
      'Service Execution closes the work order whose assignment ended. No fee, refund or other money follows.',
    reasons: WORK_ORDER_CLOSE_REASONS,
  }),
  Object.freeze({
    kind: 'DISPATCH_ASSIGN',
    label: 'Assign a technician',
    targetType: 'SERVICE_REQUEST',
    subjectTypes: ['SERVICE_REQUEST'],
    input: [
      field(
        'assignee_technician_id',
        'uuid',
        'Technician reference',
        'The full reference: the last part of the address of the technician’s page, which the page of their company links to.',
      ),
    ],
    owningPermission: 'dispatch.assign',
    changes:
      'Marketplace Fulfillment assigns the service request in manual dispatch to the recorded technician, if the technician is still eligible.',
    // G-OPS-006-3 (provisional): Fulfillment's approved reasons a person is asked to dispatch for
    reasons: DISPATCH_ESCALATION_REASONS,
  }),
  Object.freeze({
    kind: 'CREDENTIAL_VERIFY',
    label: 'Verify a credential',
    targetType: 'CREDENTIAL',
    subjectTypes: ['TECHNICIAN', 'CONTRACTOR'],
    targetLabel: 'Credential reference',
    input: [field('credential_version', 'version', 'Credential version')],
    owningPermission: 'credential.verify',
    changes:
      'Marketplace Supply verifies the credential at the recorded version. A credential that changed since is refused.',
    // G-OPS-006-3: no closed reason list exists for this kind, so it is not offered
    reasons: undefined,
  }),
  Object.freeze({
    kind: 'CREDENTIAL_REJECT',
    label: 'Reject a credential',
    targetType: 'CREDENTIAL',
    subjectTypes: ['TECHNICIAN', 'CONTRACTOR'],
    targetLabel: 'Credential reference',
    input: [field('credential_version', 'version', 'Credential version')],
    owningPermission: 'credential.reject',
    changes:
      'Marketplace Supply rejects the credential at the recorded version with this reason. A credential that changed since is refused.',
    reasons: CREDENTIAL_REJECTION_REASONS,
  }),
] as const satisfies readonly KindEntry[]);

export const kindEntry = (kind: string): KindEntry | undefined =>
  MANUAL_ACTION_KINDS.find((k) => k.kind === kind);

/** States in which an action has not finished: another of its kind is not offered meanwhile. */
const PENDING: readonly OpsManualActionView['state'][] = ['PROPOSED', 'AUTHORIZED', 'EXECUTING'];

/**
 * The kinds a person may propose on this case: its subject's type, a working case, the key, and no
 * action of the kind still pending on it (review L-2: the screen's own "do not propose it again").
 */
export function proposableKinds(
  view: OpsCaseViewResponse,
  permissions: readonly string[],
  actions: readonly OpsManualActionView[] = [],
): readonly KindEntry[] {
  if (!permissions.includes(OPS_ACTION_PROPOSE_PERMISSION)) return [];
  if (!WORKING_STATES.includes(view.case.state)) return [];
  return MANUAL_ACTION_KINDS.filter(
    (k) =>
      k.subjectTypes.includes(view.case.subject_type) &&
      k.reasons !== undefined &&
      !actions.some((a) => a.action_kind === k.kind && PENDING.includes(a.state)),
  );
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const VERSION = /^[1-9][0-9]{0,14}$/;

/** A typed identifier the server would accept: a lower-case uuid. */
export const isRecordId = (text: string): boolean => UUID.test(text);

/** Nothing typed yet, or what the field takes: anything else is said to be wrong beside the field. */
export const typedFieldOk = (entry: InputFieldEntry, text: string): boolean =>
  text === '' || (entry.type === 'uuid' ? UUID : VERSION).test(text);

/**
 * The typed fields as the proposal's `input` (FIX-OPS-006 D-2): exactly the kind's fields, each of
 * its type, or `undefined` while any is missing or malformed. Nothing is corrected: a value is sent
 * as typed or not at all, and the server checks it again.
 */
export function recordedInputOf(
  entry: KindEntry,
  typed: Readonly<Record<string, string>>,
): Readonly<Record<string, string | number>> | undefined {
  const input: Record<string, string | number> = {};
  for (const field of entry.input) {
    const text = typed[field.name] ?? '';
    if (field.type === 'uuid') {
      if (!UUID.test(text)) return undefined;
      input[field.name] = text;
    } else {
      if (!VERSION.test(text)) return undefined;
      input[field.name] = Number(text);
    }
  }
  return Object.freeze(input);
}

/** The recorded input of an action as text, in the kind's field order, then any other field. */
export function recordedInputText(action: OpsManualActionView): readonly string[] {
  const recorded = action.recorded_input;
  const known = kindEntry(action.action_kind)?.input ?? [];
  const names = [
    ...known.map((f) => f.name).filter((n) => Object.hasOwn(recorded, n)),
    ...Object.keys(recorded)
      .filter((n) => !known.some((f) => f.name === n))
      .sort(),
  ];
  return names.map((n) => `${known.find((f) => f.name === n)?.label ?? n}: ${String(recorded[n])}`);
}

export interface ActionOffer {
  readonly authorize: boolean;
  readonly execute: boolean;
}

/**
 * Authorize a PROPOSED action; execute an AUTHORIZED one with the owning key too; both only while
 * the case is open (review M-1: the machine's `requireCaseOpen` refuses both on a case that is not).
 */
export function actionOffer(
  action: OpsManualActionView,
  permissions: readonly string[],
  caseState: CaseState,
): ActionOffer {
  const owning = kindEntry(action.action_kind)?.owningPermission;
  const open = WORKING_STATES.includes(caseState);
  return Object.freeze({
    authorize:
      open && action.state === 'PROPOSED' && permissions.includes(OPS_ACTION_AUTHORIZE_PERMISSION),
    execute:
      open &&
      action.state === 'AUTHORIZED' &&
      permissions.includes(OPS_ACTION_EXECUTE_PERMISSION) &&
      owning !== undefined &&
      permissions.includes(owning),
  });
}

/** What each state means on screen (D-4). Never a success while the answer is not known. */
export const ACTION_STATE_TEXT: Readonly<Record<OpsManualActionView['state'], string>> =
  Object.freeze({
    PROPOSED: 'Proposed: waiting to be authorized.',
    AUTHORIZED: 'Authorized: waiting to be executed.',
    EXECUTING:
      'Executing: the answer of the owning domain is not known yet. Read again; do not propose it again until it is known.',
    SUCCEEDED: 'Succeeded: the owning domain applied it.',
    REJECTED: 'Rejected by the owning domain. Nothing was changed.',
    FAILED:
      'Failed: the call to the owning domain did not complete. Check the record before proposing it again.',
  });

/**
 * The same, on a case that no longer works: an action nobody finished there can never go on (the
 * machine's `requireCaseOpen`), so it is not said to wait. An EXECUTING one still gets its answer.
 */
export function actionStateText(state: OpsManualActionView['state'], caseState: CaseState): string {
  if (WORKING_STATES.includes(caseState)) return ACTION_STATE_TEXT[state];
  const over = `the case is ${caseState === 'CLOSED' ? 'closed' : 'resolved'}, so it can no longer go on. It changed nothing.`;
  if (state === 'PROPOSED') return `Proposed, never authorized: ${over}`;
  if (state === 'AUTHORIZED') return `Authorized, never executed: ${over}`;
  return ACTION_STATE_TEXT[state];
}

/** What the owning domains answer when somebody behind the action has a tie to the record. */
const NOT_INDEPENDENT: ReadonlySet<string> = new Set([
  'FULFILLMENT_ACTOR_NOT_PERMITTED',
  'SERVICE_ACTOR_NOT_PERMITTED',
  'SUPPLY_SELF_APPROVAL_REFUSED',
]);

/** The next step after a refusal; `undefined` when the code says enough. */
export function outcomeNextStep(kind: string, code: string | null): string | undefined {
  if (code === 'SUPPLY_DECIDER_SCOPE_UNKNOWN') {
    return 'Fixora could not check whether somebody behind this action belongs to the company, so it refused the action. Nothing was changed. Propose it again later.';
  }
  if (code === null || !NOT_INDEPENDENT.has(code)) return undefined;
  const others =
    'another staff member to propose it again, and others to authorize and execute it. None of them may have a connection to the job or to the company.';
  // the same code when the technician chose to go on and the assignment has ended: no staff member can
  // confirm that one, and the action does not say which of the two it was
  return kind === 'REJECTION_PATH_CONFIRM'
    ? `If the technician chose to go on with the work and their assignment has ended, nobody can confirm that: propose “${kindEntry('WORK_ORDER_STAFF_CLOSE')?.label ?? ''}” instead. In every other case, ask ${others}`
    : `Ask ${others}`;
}
