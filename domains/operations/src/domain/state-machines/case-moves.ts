import { AppError } from '@fixora/platform-errors';

import { OPERATIONS_CASE_MOVE_NOT_ALLOWED } from '../errors/operations-application-errors.js';
import type { OpsCaseState } from '../value-objects/vocabulary.js';

/**
 * The case moves the FIX-OPS-002 Part 1 commands make (plan D-4; G-OPS-002-2), one pure function per
 * command, each answering the state the case is in after the command or refusing with
 * `OPERATIONS_CASE_MOVE_NOT_ALLOWED` (409, `details.state`). INTERIM until FIX-OPS-003 builds the
 * section 5 machines: the drawn arrows are used as drawn (`OPEN -> ASSIGNED`, `RESOLVED -> CLOSED`),
 * and the arrows the drawing leaves implicit are those of the dated specification amendment of
 * 2026-11-30 (docs/04-domains/11-operations.md). No command here moves a case to `IN_PROGRESS` or a
 * waiting state: no section 7 command names one. A command never sets a state any other way.
 */

/** The states a case is open in (every state but `RESOLVED` and `CLOSED`). */
const OPEN_STATES: readonly OpsCaseState[] = Object.freeze([
  'OPEN',
  'ASSIGNED',
  'IN_PROGRESS',
  'WAITING_EXTERNAL',
  'WAITING_CUSTOMER',
  'ESCALATED',
]);

function refuse(state: OpsCaseState): never {
  throw new AppError(OPERATIONS_CASE_MOVE_NOT_ALLOWED, { details: { state } });
}

/** AssignOpsCase: `OPEN -> ASSIGNED` (drawn); in any other open state a reassignment, no move. */
export function assignMove(state: OpsCaseState): OpsCaseState {
  if (state === 'OPEN') return 'ASSIGNED';
  if (OPEN_STATES.includes(state)) return state;
  return refuse(state);
}

/** EscalateOpsCase: any open state but `ESCALATED` itself `-> ESCALATED` (interim). */
export function escalateMove(state: OpsCaseState): OpsCaseState {
  if (state !== 'ESCALATED' && OPEN_STATES.includes(state)) return 'ESCALATED';
  return refuse(state);
}

/** ResolveOpsCase: an open state someone took (not `OPEN`) `-> RESOLVED` (interim but the waiting states, drawn). */
export function resolveMove(state: OpsCaseState): OpsCaseState {
  if (state !== 'OPEN' && OPEN_STATES.includes(state)) return 'RESOLVED';
  return refuse(state);
}

/** CloseOpsCase: `RESOLVED -> CLOSED` (drawn). */
export function closeMove(state: OpsCaseState): OpsCaseState {
  if (state === 'RESOLVED') return 'CLOSED';
  return refuse(state);
}

/** AddInternalNote: no move; refused on a `CLOSED` case (a finished case takes no more work). */
export function noteMove(state: OpsCaseState): OpsCaseState {
  if (state === 'CLOSED') return refuse(state);
  return state;
}
