/**
 * The founder decisions this package holds as code constants, each flipped only by the requirement
 * that records the decision (FIX-FUL-001 decision D-9). Fail closed until then.
 */

/**
 * OD-W4-05: whether technician location is captured at all. `false` until the founder decides; the
 * location repository refuses to write while it is, and a test pins the refusal.
 */
export const LOCATION_CAPTURE_DECIDED = false as boolean;
