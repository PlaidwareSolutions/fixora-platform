import type { OpsCaseViewResponse } from '@fixora/api-client';

import {
  OPS_CASE_ASSIGN_PERMISSION,
  OPS_CASE_CLOSE_PERMISSION,
  OPS_CASE_ESCALATE_PERMISSION,
  OPS_CASE_NOTE_PERMISSION,
  OPS_CASE_RESOLVE_PERMISSION,
  STAFF_USER_READ_PERMISSION,
} from '../access';

/**
 * Which case actions the workspace offers (FIX-OPSW-010 D-2), derived from the state the server
 * answered, its current assignment and the person's permission list. Presentation only: each route
 * authorises its caller and the case machine (`case-machine.ts`) decides the move; this table only
 * keeps the screen from offering what the server would refuse. The states are the machine's (F3).
 */

export type CaseState = OpsCaseViewResponse['case']['state'];

/** Every state but RESOLVED and CLOSED (the machine's `WORKING`). */
export const WORKING_STATES: readonly CaseState[] = Object.freeze([
  'OPEN',
  'ASSIGNED',
  'IN_PROGRESS',
  'WAITING_EXTERNAL',
  'WAITING_CUSTOMER',
  'ESCALATED',
]);

/** `escalateCase` rows: every working state but ESCALATED. */
export const ESCALATE_FROM: readonly CaseState[] = Object.freeze(
  WORKING_STATES.filter((s) => s !== 'ESCALATED'),
);

/** `resolveCase` rows: every working state but OPEN (and the case must be taken). */
export const RESOLVE_FROM: readonly CaseState[] = Object.freeze(
  WORKING_STATES.filter((s) => s !== 'OPEN'),
);

/** `noteCase` stays: every state but CLOSED. */
export const NOTE_IN: readonly CaseState[] = Object.freeze([...WORKING_STATES, 'RESOLVED']);

export interface CaseOffer {
  /** Assign the case to the signed-in person. */
  readonly take: boolean;
  /** Assign the case to another staff member, picked from the staff read. */
  readonly assign: boolean;
  /** `ops-case.assign` is held but `user.read` is not: say why no picker is shown. */
  readonly assignNeedsStaffRead: boolean;
  readonly escalate: boolean;
  readonly note: boolean;
  readonly resolve: boolean;
  readonly close: boolean;
}

export const NO_OFFER: CaseOffer = Object.freeze({
  take: false,
  assign: false,
  assignNeedsStaffRead: false,
  escalate: false,
  note: false,
  resolve: false,
  close: false,
});

export function caseOffer(
  view: OpsCaseViewResponse,
  permissions: readonly string[],
  userId: string | undefined,
): CaseOffer {
  const holds = (key: string): boolean => permissions.includes(key);
  const { state } = view.case;
  const assignee = view.current_assignment?.assignee_user_id;
  const working = WORKING_STATES.includes(state);
  const canAssign = holds(OPS_CASE_ASSIGN_PERMISSION) && working;
  return Object.freeze({
    take: canAssign && userId !== undefined && assignee !== userId,
    assign: canAssign && holds(STAFF_USER_READ_PERMISSION),
    assignNeedsStaffRead: canAssign && !holds(STAFF_USER_READ_PERMISSION),
    escalate: holds(OPS_CASE_ESCALATE_PERMISSION) && ESCALATE_FROM.includes(state),
    note: holds(OPS_CASE_NOTE_PERMISSION) && NOTE_IN.includes(state),
    resolve:
      holds(OPS_CASE_RESOLVE_PERMISSION) && RESOLVE_FROM.includes(state) && assignee !== undefined,
    close: holds(OPS_CASE_CLOSE_PERMISSION) && state === 'RESOLVED',
  });
}

/**
 * The server's note rule (`isNoteText`): 1 to 4000 code points, at least one that is not whitespace,
 * and no control character but tab, line feed and carriage return.
 */
export const NOTE_MAX_LENGTH = 4000;
// eslint-disable-next-line no-control-regex -- the server's own rule, matched here on purpose
const FORBIDDEN_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

export function noteValid(text: string): boolean {
  const length = Array.from(text).length;
  return (
    length >= 1 && length <= NOTE_MAX_LENGTH && /\S/u.test(text) && !FORBIDDEN_CONTROL.test(text)
  );
}
