import { AppError } from '@fixora/platform-errors';

import { OPERATIONS_CASE_MOVE_NOT_ALLOWED } from '../errors/operations-application-errors.js';
import { OPERATIONS_CASE_NOT_TAKEN } from '../errors/operations-rule-errors.js';
import { OPS_CASE_STATES, type OpsCaseState } from '../value-objects/vocabulary.js';
import { type MachineDefinition, outcomeOf, row, rows } from './machine.js';

/**
 * The `OpsCase` machine of specification section 5 and its dated amendment of 2026-11-30
 * (FIX-OPS-003 plan section 3, decisions D-2 to D-4). The table is the only place a case move is
 * listed; `machines.test.ts` holds it equal to the drawn arrows (less the column reading
 * `RESOLVED -> ESCALATED`, D-2) plus the amendment's. Each operation answers the state the case is
 * in afterwards, or refuses: `OPERATIONS_CASE_MOVE_NOT_ALLOWED` (`details.state`) for a pair the
 * table does not list, `OPERATIONS_CASE_NOT_TAKEN` for a work move on a case nobody holds (D-4).
 * The operations take Operations states only: never the subject's state (invariant 1), a timeline
 * (invariant 4) or the actor's assignment as an authority (invariant 5).
 */

export const CASE_OPERATIONS = Object.freeze([
  'assignCase',
  'reassignCase',
  'startCaseWork',
  'awaitExternal',
  'awaitCustomer',
  'resumeCaseWork',
  'escalateCase',
  'resolveCase',
  'closeCase',
  'noteCase',
] as const);
export type CaseOperation = (typeof CASE_OPERATIONS)[number];

/** The states a case is open in: every state but `RESOLVED` and `CLOSED`. */
const WORKING: readonly OpsCaseState[] = Object.freeze([
  'OPEN',
  'ASSIGNED',
  'IN_PROGRESS',
  'WAITING_EXTERNAL',
  'WAITING_CUSTOMER',
  'ESCALATED',
]);
const WAITING: readonly OpsCaseState[] = Object.freeze(['WAITING_EXTERNAL', 'WAITING_CUSTOMER']);

export const OPS_CASE_MACHINE: MachineDefinition<OpsCaseState, CaseOperation> = Object.freeze({
  aggregate: 'OpsCase',
  states: OPS_CASE_STATES,
  operations: CASE_OPERATIONS,
  initial: 'OPEN',
  terminal: Object.freeze(['CLOSED'] as const),
  transitions: Object.freeze([
    // drawn (section 5)
    row('OPEN', 'assignCase', 'ASSIGNED'),
    row('ASSIGNED', 'startCaseWork', 'IN_PROGRESS'),
    row('IN_PROGRESS', 'awaitExternal', 'WAITING_EXTERNAL'),
    row('IN_PROGRESS', 'awaitCustomer', 'WAITING_CUSTOMER'),
    ...rows(WAITING, 'resolveCase', 'RESOLVED'),
    row('RESOLVED', 'closeCase', 'CLOSED'),
    // the amendment of 2026-11-30 (D-3): work resumes after a wait; work done without a wait
    ...rows(WAITING, 'resumeCaseWork', 'IN_PROGRESS'),
    ...rows(['ASSIGNED', 'IN_PROGRESS', 'ESCALATED'] as const, 'resolveCase', 'RESOLVED'),
    // the amendment of 2026-11-30 (D-2): the reading of the `\-> ESCALATED` branch
    ...rows(
      ['OPEN', 'ASSIGNED', 'IN_PROGRESS', 'WAITING_EXTERNAL', 'WAITING_CUSTOMER'] as const,
      'escalateCase',
      'ESCALATED',
    ),
  ]),
  stays: Object.freeze([
    // a reassignment in a state someone already took, or an escalated one (FIX-OPS-002 D-4)
    Object.freeze({
      operation: 'reassignCase' as const,
      in: Object.freeze(WORKING.filter((s) => s !== 'OPEN')),
    }),
    // a note on every case that is not finished for good
    Object.freeze({
      operation: 'noteCase' as const,
      in: Object.freeze<OpsCaseState[]>([...WORKING, 'RESOLVED']),
    }),
  ]),
});

/** The fact the work moves need (D-4): the case has a current assignment. */
export interface CaseFacts {
  readonly taken: boolean;
}

function move(state: OpsCaseState, operation: CaseOperation): OpsCaseState {
  const next = outcomeOf(OPS_CASE_MACHINE, state, operation);
  if (next === undefined) {
    throw new AppError(OPERATIONS_CASE_MOVE_NOT_ALLOWED, { details: { state } });
  }
  return next;
}

/** A work move: the table first, then the case must be taken (D-4). */
function workMove(state: OpsCaseState, operation: CaseOperation, facts: CaseFacts): OpsCaseState {
  const next = move(state, operation);
  if (!facts.taken) throw new AppError(OPERATIONS_CASE_NOT_TAKEN, { details: { state } });
  return next;
}

/** AssignOpsCase on an `OPEN` case: `OPEN -> ASSIGNED` (drawn). */
export const assignCase = (state: OpsCaseState): OpsCaseState => move(state, 'assignCase');

/** AssignOpsCase on a case already taken or escalated: a reassignment, no move. */
export const reassignCase = (state: OpsCaseState): OpsCaseState => move(state, 'reassignCase');

/** AssignOpsCase: the first assignment of an `OPEN` case, otherwise a reassignment. */
export const assignOrReassignCase = (state: OpsCaseState): OpsCaseState =>
  outcomeOf(OPS_CASE_MACHINE, state, 'assignCase') !== undefined
    ? assignCase(state)
    : reassignCase(state);

/** `ASSIGNED -> IN_PROGRESS` (drawn). */
export const startCaseWork = (state: OpsCaseState, facts: CaseFacts): OpsCaseState =>
  workMove(state, 'startCaseWork', facts);

/** `IN_PROGRESS -> WAITING_EXTERNAL` (drawn). */
export const awaitExternal = (state: OpsCaseState, facts: CaseFacts): OpsCaseState =>
  workMove(state, 'awaitExternal', facts);

/** `IN_PROGRESS -> WAITING_CUSTOMER` (drawn). */
export const awaitCustomer = (state: OpsCaseState, facts: CaseFacts): OpsCaseState =>
  workMove(state, 'awaitCustomer', facts);

/** `WAITING_* -> IN_PROGRESS` (amendment, D-3). */
export const resumeCaseWork = (state: OpsCaseState, facts: CaseFacts): OpsCaseState =>
  workMove(state, 'resumeCaseWork', facts);

/** EscalateOpsCase: an open working state `-> ESCALATED` (amendment, D-2). */
export const escalateCase = (state: OpsCaseState): OpsCaseState => move(state, 'escalateCase');

/** ResolveOpsCase: `WAITING_* -> RESOLVED` (drawn); `ASSIGNED`, `IN_PROGRESS`, `ESCALATED` (D-3); taken (D-4). */
export const resolveCase = (state: OpsCaseState, facts: CaseFacts): OpsCaseState =>
  workMove(state, 'resolveCase', facts);

/** CloseOpsCase: `RESOLVED -> CLOSED` (drawn). The assignment is kept (D-5). */
export const closeCase = (state: OpsCaseState): OpsCaseState => move(state, 'closeCase');

/** AddInternalNote: no move; refused on a `CLOSED` case. */
export const noteCase = (state: OpsCaseState): OpsCaseState => move(state, 'noteCase');

/** Whether a case in `state` is in a working state (D-14: manual actions serve open cases only). */
export const isWorkingCaseState = (state: OpsCaseState): boolean => WORKING.includes(state);
