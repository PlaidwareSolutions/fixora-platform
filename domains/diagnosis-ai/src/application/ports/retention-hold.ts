/**
 * RETIRED, UNUSED since ADR-0017 (FIX-DIAG-008): the hold check of a deletion is Trust & Risk's own consumer.
 * The retention-hold port (FIX-DIAG-002 decision D-2; ADR-0011 S2, S6): `GetRetentionHolds` of
 * Trust & Risk, a query. Declared with its adapter so the deletion path of FIX-DIAG-008 has it; no
 * Wave 2 command consults it, because no Diagnosis command deletes or releases data. A rejection
 * means "held" to the caller (S6).
 */
export interface RetentionHoldPort {
  isHeld(subject: { readonly type: string; readonly id: string }): Promise<boolean>;
}

export function isRetentionHoldPort(value: unknown): value is RetentionHoldPort {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { isHeld?: unknown }).isHeld === 'function'
  );
}
