import { isAppError } from '@fixora/platform-errors';

/**
 * The Diagnosis facts a booking reads (FIX-DIAG-010 plan D-9, hand-off H-1 to FIX-FUL-006; ADR-0011
 * S4: Fulfillment reads Diagnosis by route composition, no port). One reader for every composition
 * (the bootstrap, the integration harness, the E2E server), so the rule cannot drift between them
 * (lesson 7). The facade queries are taken by shape: this module imports no domain.
 */
export interface BookingDiagnosisQueries {
  getDiagnosticCase(
    caseId: string,
  ): Promise<{ readonly property_id: string; readonly status: string }>;
  getPreliminaryResult(caseId: string): Promise<{ readonly trade_code?: string | null }>;
}

export interface BookingCase {
  readonly propertyId: string;
  readonly status: string;
  /**
   * The bookable trade of the published result (A-52), or `null`. A string only when the case is
   * `CUSTOMER_DECISION`, the household's result read answers (no stop recorded, A-46) and the named
   * reviewer gave the result a trade. `null` for every other status, a stop, a result with no trade
   * and every AI result. The booking takes this, never a client's trade.
   */
  readonly tradeCode: string | null;
}

/** The one status in which a result is published and still awaits the household's decision. */
const PUBLISHED_AWAITING_DECISION = 'CUSTOMER_DECISION';

/**
 * `undefined` for an unknown case; every other failure propagates (S6: a failing read fails closed).
 * Two reads, each in its own Diagnosis read transaction, none held across the other.
 */
export async function readBookingCase(
  queries: BookingDiagnosisQueries,
  caseId: string,
): Promise<BookingCase | undefined> {
  let found;
  try {
    found = await queries.getDiagnosticCase(caseId);
  } catch (error) {
    if (isAppError(error) && error.code === 'DIAGNOSIS_CASE_NOT_FOUND') return undefined;
    throw error;
  }
  let tradeCode: string | null = null;
  if (found.status === PUBLISHED_AWAITING_DECISION) {
    try {
      const result = await queries.getPreliminaryResult(caseId);
      tradeCode = typeof result.trade_code === 'string' ? result.trade_code : null;
    } catch (error) {
      // no result to book from (a stop recorded, or none written): no trade, so not bookable
      if (!isAppError(error) || error.code !== 'DIAGNOSIS_RESULT_NOT_READY') throw error;
    }
  }
  return Object.freeze({ propertyId: found.property_id, status: found.status, tradeCode });
}
