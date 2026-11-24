/**
 * The Diagnosis facts a booking reads (FIX-DIAG-010 plan D-9, hand-off H-1 to FIX-FUL-006; review
 * items 2 and 3; ADR-0011 S4, P1): Fulfillment reads Diagnosis by route composition, no port. One
 * reader for every composition (the bootstrap, the integration harness, the E2E server), so the rule
 * cannot drift between them (lesson 7). The reader is Diagnosis's `createDiagnosisBookingReader`
 * built on the **decision pool**: the booking handler holds its request connection, and this read
 * never waits on that pool. Taken by shape: this module imports no domain.
 */
export interface BookingDiagnosisReader {
  bookingFacts(
    caseId: string,
    propertyId: string,
  ): Promise<{ readonly status: string; readonly tradeCode: string | null } | undefined>;
}

export interface BookingCase {
  readonly propertyId: string;
  readonly status: string;
  /**
   * The bookable trade of the published result (A-52), or `null`. A string only when the case is
   * `CUSTOMER_DECISION`, its result is served (no stop recorded, A-46) and the named reviewer gave
   * it a trade. `null` for every other status, a stop, a result with no trade and every AI result.
   * The booking takes this, never a client's trade.
   */
  readonly tradeCode: string | null;
}

/**
 * `undefined` when the case is unknown **or belongs to another property than `propertyId`** (the
 * property the caller was authorised on): the two are one answer, decided by Diagnosis before any
 * result row is read. Every other failure propagates (S6: a failing read fails closed).
 */
export async function readBookingCase(
  reader: BookingDiagnosisReader,
  caseId: string,
  propertyId: string,
): Promise<BookingCase | undefined> {
  const facts = await reader.bookingFacts(caseId, propertyId);
  if (facts === undefined) return undefined;
  return Object.freeze({ propertyId, status: facts.status, tradeCode: facts.tradeCode });
}
