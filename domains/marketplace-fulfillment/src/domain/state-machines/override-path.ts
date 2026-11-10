/**
 * Invariant 6: manual dispatch uses the same eligibility checks "unless an explicitly authorized,
 * audited policy override exists". The schema can store an `OVERRIDDEN` admission (FIX-FUL-001 D-3),
 * but no source says who may authorise an override, by which policy, or how it is audited. Until a
 * requirement records that source it flips this constant, replaces the test that pins it, and the
 * check cannot be bypassed: an `OVERRIDDEN` admission is refused by every dispatch rule
 * (`FULFILLMENT_OVERRIDE_NOT_AUTHORIZED`). Do not add a parameter, an environment variable or a
 * default that switches it: `override-path.test.ts` scans for them.
 */
export const OVERRIDE_PATH_AUTHORIZED = false as boolean;
