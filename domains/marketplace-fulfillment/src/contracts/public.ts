/**
 * @fixora/domain-marketplace-fulfillment - public application contract (`contracts/public.ts`).
 *
 * FIX-FUL-001: the closed vocabularies and the response DTOs, as types and constants only. This
 * file is the domain's sole public entry point ("." in the exports map): other domains and
 * applications can import nothing else from this package. No repository, row, SQL, `Transaction`
 * or persistence type is exported, and no technician position, ETA, price or address is named; the
 * contract test holds the runtime export list. The commands and queries arrive with FIX-FUL-002.
 */
export {
  APPOINTMENT_STATES,
  DISPATCH_MODES,
  ELIGIBILITY_RESULTS,
  JOB_OFFER_STATES,
  SERVICE_REQUEST_STATES,
} from '../domain/value-objects/vocabulary.js';
export type {
  AppointmentState,
  DispatchMode,
  EligibilityResult,
  JobOfferState,
  ServiceRequestState,
} from '../domain/value-objects/vocabulary.js';
export type {
  AppointmentDto,
  AssignmentDto,
  JobOfferDto,
  ServiceRequestDto,
} from '../domain/aggregates/dto.js';
