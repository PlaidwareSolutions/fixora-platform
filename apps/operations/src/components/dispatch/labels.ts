import { readableCode } from '../../lib/words';

/**
 * Plain labels for the server's closed request and work-order states (FIX-OPSW-006). Functional text;
 * the values are the server's. A state not listed here (a later addition) is shown as the server sent
 * it, never hidden; so is a reason code without words of its own.
 */

const REQUEST_STATE: Readonly<Record<string, string>> = Object.freeze({
  CREATED: 'Created, matching not started',
  MATCHING: 'Matching',
  OFFERING: 'Offering',
  MANUAL_DISPATCH: 'Waiting for a person (manual dispatch)',
  ASSIGNED: 'Assigned',
  SCHEDULED: 'Scheduled',
  CANCELLED: 'Cancelled',
  UNFULFILLED: 'Unfulfilled',
});

export const requestStateLabel = (state: string): string =>
  Object.hasOwn(REQUEST_STATE, state) ? (REQUEST_STATE[state] ?? state) : state;

const REASON: Readonly<Record<string, string>> = Object.freeze({
  NO_ELIGIBLE_CANDIDATE: 'No eligible technician was found',
  STAFF_TAKEOVER: 'Staff took the request over from its technician',
  NO_WINDOWS: 'The booked times are over or missing',
  TECHNICIAN_OWN_HOUSEHOLD: 'The assigned technician is the customer or in their household',
});

/** Why a request needs a person, in words. */
export const dispatchReason = (code: string): string =>
  Object.hasOwn(REASON, code) ? (REASON[code] ?? code) : readableCode(code);
