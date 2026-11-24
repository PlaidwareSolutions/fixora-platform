import type {
  Appointment,
  Assignment,
  JobOffer,
  MatchCandidate,
  ServiceRequest,
} from '../aggregates/model.js';
import type {
  AppointmentState,
  JobOfferState,
  ServiceRequestState,
} from '../value-objects/vocabulary.js';
import type { EligibilityFinding } from './eligibility.js';

/** Shared fixtures of the FIX-FUL-003 unit tests. Test-only: excluded from the build. */

export const NOW = new Date('2026-11-10T12:00:00.000Z');
export const EARLIER = new Date('2026-11-10T10:00:00.000Z');
export const LATER = new Date('2026-11-10T14:00:00.000Z');
export const MUCH_LATER = new Date('2026-11-11T14:00:00.000Z');

export const REQUEST_ID = '11111111-1111-4111-8111-111111111111';
export const OTHER_REQUEST_ID = '12121212-1212-4212-8212-121212121212';
export const TECH_A = '22222222-2222-4222-8222-222222222222';
export const TECH_B = '23232323-2323-4323-8323-232323232323';
export const CANDIDATE_A = '33333333-3333-4333-8333-333333333333';
export const CANDIDATE_B = '34343434-3434-4434-8434-343434343434';
export const OFFER_A = '44444444-4444-4444-8444-444444444444';
export const OFFER_B = '45454545-4545-4545-8545-454545454545';
export const ASSIGNMENT_ID = '55555555-5555-4555-8555-555555555555';
export const APPOINTMENT_ID = '66666666-6666-4666-8666-666666666666';
export const OPS_USER = '77777777-7777-4777-8777-777777777777';
export const OVERRIDE_ID = '88888888-8888-4888-8888-888888888888';
const USER = '99999999-9999-4999-8999-999999999999';

export const request = (
  state: ServiceRequestState,
  fields: Partial<ServiceRequest> = {},
): ServiceRequest => ({
  id: REQUEST_ID,
  state,
  stateChangedAt: EARLIER,
  requestedAt: EARLIER,
  requesterUserId: USER,
  propertyId: USER,
  diagnosticCaseId: USER,
  tradeCode: 'PLUMBING',
  serviceRegionId: null,
  postalCode: '77406',
  geographyScope: { geography: {} },
  version: 3,
  createdAt: EARLIER,
  updatedAt: EARLIER,
  ...fields,
});

export const candidate = (fields: Partial<MatchCandidate> = {}): MatchCandidate => ({
  id: CANDIDATE_A,
  serviceRequestId: REQUEST_ID,
  technicianId: TECH_A,
  eligibilityResult: 'ELIGIBLE',
  eligibilityEvaluatedAt: EARLIER,
  overrideId: null,
  rank: null,
  withdrawnAt: null,
  createdAt: EARLIER,
  ...fields,
});

export const offer = (state: JobOfferState, fields: Partial<JobOffer> = {}): JobOffer => ({
  id: OFFER_A,
  matchCandidateId: CANDIDATE_A,
  serviceRequestId: REQUEST_ID,
  technicianId: TECH_A,
  state,
  stateChangedAt: EARLIER,
  offeredAt: state === 'CREATED' ? null : EARLIER,
  expiresAt: state === 'CREATED' ? null : LATER,
  respondedAt: state === 'ACCEPTED' || state === 'DECLINED' ? NOW : null,
  version: 2,
  createdAt: EARLIER,
  updatedAt: EARLIER,
  ...fields,
});

export const assignment = (fields: Partial<Assignment> = {}): Assignment => ({
  id: ASSIGNMENT_ID,
  matchCandidateId: CANDIDATE_A,
  serviceRequestId: REQUEST_ID,
  technicianId: TECH_A,
  jobOfferId: OFFER_A,
  assignedAt: EARLIER,
  endedAt: null,
  endReason: null,
  version: 1,
  createdAt: EARLIER,
  updatedAt: EARLIER,
  ...fields,
});

export const appointment = (
  state: AppointmentState,
  fields: Partial<Appointment> = {},
): Appointment => ({
  id: APPOINTMENT_ID,
  serviceRequestId: REQUEST_ID,
  assignmentId: ASSIGNMENT_ID,
  technicianId: TECH_A,
  state,
  stateChangedAt: EARLIER,
  windowStartsAt: state === 'UNSCHEDULED' ? null : LATER,
  windowEndsAt: state === 'UNSCHEDULED' ? null : MUCH_LATER,
  enRouteAt: null,
  arrivedAt: null,
  cancelledAt: null,
  version: 4,
  createdAt: EARLIER,
  updatedAt: EARLIER,
  ...fields,
});

export const eligible = (
  technicianId: string = TECH_A,
  serviceRequestId: string = REQUEST_ID,
): EligibilityFinding => ({
  technicianId,
  serviceRequestId,
  outcome: 'ELIGIBLE',
  blocks: [],
  evaluatedAt: NOW,
});

export const ineligible = (
  technicianId: string = TECH_A,
  blocks: EligibilityFinding['blocks'] = ['CREDENTIAL'],
  serviceRequestId: string = REQUEST_ID,
): EligibilityFinding => ({
  technicianId,
  serviceRequestId,
  outcome: 'INELIGIBLE',
  blocks,
  evaluatedAt: NOW,
});

export function codeOf(work: () => unknown): { code: string; details?: unknown } {
  try {
    work();
  } catch (error) {
    const e = error as { code?: string; details?: unknown };
    if (typeof e.code === 'string') return { code: e.code, details: e.details };
    throw error;
  }
  throw new Error('expected a refusal');
}
