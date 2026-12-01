import type { OpsCaseViewResponse, OpsManualActionView } from '@fixora/api-client';

import {
  OPS_ACTION_AUTHORIZE_PERMISSION,
  OPS_ACTION_EXECUTE_PERMISSION,
  OPS_ACTION_PROPOSE_PERMISSION,
} from '../access';
import { type ReasonOption, TAKEOVER_REASONS, WORK_ORDER_CLOSE_REASONS } from '../reason-codes';
import { type CaseState, WORKING_STATES } from './offer';

/**
 * The manual-action kinds the workspace offers (FIX-OPSW-011 D-2, D-3), mirroring the server's
 * declared kinds (`MANUAL_ACTION_KINDS`, OD-W8-17 A) and the execute route's owning keys. Each is
 * proposed on the case's own subject, so the record a person proposes is always the one the case is
 * about. A kind with no closed reason list is not offered (G-OPSW-011-1). Presentation only: the
 * routes decide every step; `manual-actions.test.ts` holds this table to the server's.
 */

export type ManualActionKind =
  'DISPATCH_TAKEOVER' | 'REJECTION_PATH_CONFIRM' | 'WORK_ORDER_STAFF_CLOSE';

export interface KindEntry {
  readonly kind: ManualActionKind;
  readonly label: string;
  readonly targetType: 'SERVICE_REQUEST' | 'WORK_ORDER';
  /** The owning domain's key the execute route also requires. */
  readonly owningPermission: string;
  /** What the owning command changes, in functional text. */
  readonly changes: string;
  /** The owning domain's closed reasons; `undefined`: none exists, the kind is not offered. */
  readonly reasons: readonly ReasonOption[] | undefined;
}

export const MANUAL_ACTION_KINDS: readonly KindEntry[] = Object.freeze([
  Object.freeze({
    kind: 'DISPATCH_TAKEOVER',
    label: 'Take over dispatch',
    targetType: 'SERVICE_REQUEST',
    owningPermission: 'dispatch.assign',
    changes:
      'Marketplace Fulfillment takes the service request back from its technician into manual dispatch, if its state still allows it.',
    reasons: TAKEOVER_REASONS,
  }),
  Object.freeze({
    kind: 'REJECTION_PATH_CONFIRM',
    label: 'Confirm the rejection path',
    targetType: 'WORK_ORDER',
    owningPermission: 'work-order.rejection-path.confirm',
    changes: 'Service Execution confirms the path the technician recorded after the rejection.',
    // G-OPSW-011-1: no closed reason list exists for this kind, so it is not offered
    reasons: undefined,
  }),
  Object.freeze({
    kind: 'WORK_ORDER_STAFF_CLOSE',
    label: 'Close the work order (assignment ended)',
    targetType: 'WORK_ORDER',
    owningPermission: 'work-order.ended-assignment.close',
    changes:
      'Service Execution closes the work order whose assignment ended. No fee, refund or other money follows.',
    reasons: WORK_ORDER_CLOSE_REASONS,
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
      k.targetType === view.case.subject_type &&
      k.reasons !== undefined &&
      !actions.some((a) => a.action_kind === k.kind && PENDING.includes(a.state)),
  );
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
