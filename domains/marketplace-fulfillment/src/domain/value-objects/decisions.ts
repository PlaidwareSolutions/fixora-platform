/**
 * The founder decisions this package holds as code constants, each flipped only by the requirement
 * that records the decision (FIX-FUL-001 decision D-9). Fail closed until then.
 */

/**
 * OD-W4-05: whether technician location is captured at all. `false` until the founder decides; the
 * location repository refuses to write while it is, and a test pins the refusal.
 */
export const LOCATION_CAPTURE_DECIDED = false as boolean;

/**
 * The decision a consumer records for an ASSIGNED or SCHEDULED request whose technician was suspended or
 * blocked (FIX-FUL-004 D-9): the machines have no way out of those states (A-9), so a person decides;
 * `ListOpenDispatchExceptions` shows the request while this is its latest decision.
 */
export const ASSIGNED_TECHNICIAN_UNAVAILABLE = 'ASSIGNED_TECHNICIAN_UNAVAILABLE';
