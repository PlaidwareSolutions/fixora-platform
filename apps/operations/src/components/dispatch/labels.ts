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

/** The server's reason for a job whose technician can set no visit any more: the customer's times are over. */
export const ASSIGNED_TIMES_PASSED = 'ASSIGNED_TIMES_PASSED';

const REASON: Readonly<Record<string, string>> = Object.freeze({
  NO_ELIGIBLE_CANDIDATE: 'No eligible technician was found',
  STAFF_TAKEOVER: 'Staff took the request over from its technician',
  NO_WINDOWS: 'The booked times are over or missing',
  [ASSIGNED_TIMES_PASSED]: 'The customer’s times have passed and no visit is booked',
  TECHNICIAN_OWN_HOUSEHOLD: 'The assigned technician is the customer or in their household',
});

const NOT_NOW: Readonly<Record<string, string>> = Object.freeze({
  AVAILABILITY: 'has not set any times to work',
  CREDENTIAL: 'a required document is missing or out of date',
  POLICY: 'Fixora’s rules do not allow it for this job',
  TRADE: 'does not do this trade',
  ZONE: 'does not work in this area',
});

/** Why a technician cannot take a job now, in words. */
export const notNowReason = (code: string): string =>
  Object.hasOwn(NOT_NOW, code) ? (NOT_NOW[code] ?? code) : readableCode(code);

/** Why a request needs a person, in words. */
export const dispatchReason = (code: string): string =>
  Object.hasOwn(REASON, code) ? (REASON[code] ?? code) : readableCode(code);
