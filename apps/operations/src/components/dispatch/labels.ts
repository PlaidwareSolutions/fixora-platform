/**
 * Plain labels for the server's closed request and work-order states (FIX-OPSW-006). Functional text;
 * the values are the server's. A state not listed here (a later addition) is shown as the server sent
 * it, never hidden; reason codes are shown as they are.
 */

const REQUEST_STATE: Readonly<Record<string, string>> = Object.freeze({
  CREATED: 'Created, matching not started',
  MATCHING: 'Matching',
  OFFERING: 'Offering, no live offer',
  MANUAL_DISPATCH: 'Waiting for a person (manual dispatch)',
  ASSIGNED: 'Assigned',
  SCHEDULED: 'Scheduled',
  CANCELLED: 'Cancelled',
  UNFULFILLED: 'Unfulfilled',
});

export const requestStateLabel = (state: string): string =>
  Object.hasOwn(REQUEST_STATE, state) ? (REQUEST_STATE[state] ?? state) : state;
