import type { ServiceRequest, ServiceRequestChange } from '../aggregates/model.js';
import type { ServiceRequestState } from '../value-objects/vocabulary.js';
import { type TransitionRecord, assertAggregate, moveTarget, record } from './common.js';
import { SERVICE_REQUEST_MACHINE, type ServiceRequestOperation } from './transitions.js';

/**
 * SERVICE-ONLY. The `ServiceRequest` operations of FIX-FUL-003 (plan section 3). Each is a pure
 * function of the loaded request: it returns the change to save (with the version it read, for the
 * compare-and-set save) and a transition record, or throws and has written nothing. No controller or
 * job sets a request state: this is the only code that picks a target.
 *
 * `cancelRequest` and `markUnfulfilled` have NO command by design (specification ambiguities A-1 and
 * A-2): they are internal legal moves whose triggers arrive with FIX-FUL-002 and FIX-FUL-004. Who may
 * cancel and what a cancellation does are OD-W4-10; nothing here ends an assignment, withdraws an
 * offer or touches an appointment.
 *
 * `assignRequest` and `scheduleRequest` are reachable only through `assignTechnician`,
 * `dispatchTechnicianManually` and `scheduleAppointment`, which check what they depend on first.
 */

export interface ServiceRequestResult {
  readonly change: ServiceRequestChange;
  readonly transition: TransitionRecord;
}

/** Internal to the operations of this directory: callers outside it use the named operations. */
export function requestMove(
  request: ServiceRequest,
  operation: ServiceRequestOperation,
): ServiceRequestResult {
  assertAggregate(request, operation, 'request');
  const to: ServiceRequestState = moveTarget(SERVICE_REQUEST_MACHINE, request.state, operation);
  return Object.freeze({
    change: Object.freeze({ id: request.id, state: to, version: request.version }),
    transition: record(SERVICE_REQUEST_MACHINE, operation, request, request.state, to),
  });
}

export const startMatching = (request: ServiceRequest) => requestMove(request, 'startMatching');
export const beginOffering = (request: ServiceRequest) => requestMove(request, 'beginOffering');

/** Section 17: automation could not match safely. The same eligibility checks apply to the manual path. */
export const escalateToManualDispatch = (request: ServiceRequest) =>
  requestMove(request, 'escalateToManualDispatch');

/** No command (A-1): a legal move whose trigger and consequences are OD-W4-10. */
export const cancelRequest = (request: ServiceRequest) => requestMove(request, 'cancelRequest');

/** No command (A-2): a legal move whose trigger arrives with FIX-FUL-004's time-driven jobs. */
export const markUnfulfilled = (request: ServiceRequest) => requestMove(request, 'markUnfulfilled');

/**
 * FIX-FUL-008 (founder round 17, GAP-2): the staff takeover, `ASSIGNED|SCHEDULED -> MANUAL_DISPATCH`.
 * Reachable only through `TakeOverServiceRequest`, which ends the assignment (`STAFF_TAKEOVER`),
 * withdraws the open offers and cancels the cancellable visits in the same transaction.
 */
export const takeOverAssignment = (request: ServiceRequest) =>
  requestMove(request, 'takeOverAssignment');

/**
 * G-FUL-002-1, Q7a: `MANUAL_DISPATCH -> CANCELLED` by staff. Reachable only through
 * `CloseServiceRequestBeforeWork`, which checks the tries to reach the homeowner and the work.
 */
export const closeRequestBeforeWork = (request: ServiceRequest) =>
  requestMove(request, 'closeRequestBeforeWork');
