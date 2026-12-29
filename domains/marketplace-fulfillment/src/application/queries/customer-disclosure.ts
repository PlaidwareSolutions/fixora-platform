import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import { FULFILLMENT_PORT_UNAVAILABLE } from '../../domain/errors/fulfillment-application-errors.js';
import { isLiveAppointment } from '../../domain/state-machines/appointment-operations.js';
import { type AssignmentWork, workOfAssignment } from '../../domain/value-objects/visit-work.js';
import { readFact } from '../commands/read-fact.js';
import { type FulfillmentRuntime, readId, standingOf } from '../commands/runtime.js';
import type { ServiceAddressPort } from '../ports/service-address.js';

/**
 * What the assigned technician is told of the customer (OD-W4-09, recommendation A, plan
 * `docs/implementation/customer-disclosure-plan.md`): the address of the job, from the acceptance until
 * the work is completed. `undefined` is every case in which nothing is given, and it does not say which
 * case it was: the switch is off, the caller is not the technician of the live assignment, the
 * technician is not `ACTIVE`, the visit is over, the work is completed, or the home has no address.
 *
 * Every rule is proved a second time in the transaction that writes the audit row, and the address is
 * answered only after that transaction committed: no row, no address. The row names the reader, the
 * visit and the fields; no value is audited, logged, put in an error or stored.
 */
export interface CustomerDisclosureInput {
  readonly userId: string;
  readonly appointmentId: string;
  /** The technician row the route already proved for this user. */
  readonly technicianId: string;
  /** How far the work is: Service Execution's fact, which the route hands over (ADR-0011 S4). */
  readonly readWork: (serviceRequestId: string) => Promise<readonly AssignmentWork[]>;
}

export interface CustomerDisclosureDto {
  readonly address: string;
}

export const CUSTOMER_DISCLOSURE_ACTION = 'appointment.disclose_customer';

type Read = <T>(work: (tx: Transaction) => Promise<T>) => Promise<T>;

const isWorkList = (value: unknown): value is readonly AssignmentWork[] => Array.isArray(value);

interface Entitled {
  readonly assignmentId: string;
  readonly serviceRequestId: string;
  readonly propertyId: string;
}

/** Fulfillment's own half: the live visit of this technician's live assignment, as stored now. */
async function liveVisitOf(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  input: CustomerDisclosureInput,
): Promise<Entitled | undefined> {
  const appointment = await runtime.appointments.loadAppointment(tx, input.appointmentId);
  if (appointment === undefined || !isLiveAppointment(appointment)) return undefined;
  const assignment = await runtime.assignments.loadAssignment(tx, appointment.assignmentId);
  if (assignment?.endedAt !== null || assignment.technicianId !== input.technicianId) {
    return undefined;
  }
  const request = await runtime.requests.loadServiceRequest(tx, appointment.serviceRequestId);
  if (request === undefined) return undefined;
  return {
    assignmentId: assignment.id,
    serviceRequestId: request.id,
    propertyId: request.propertyId,
  };
}

/** The other owners' half. A fact that cannot be read is the retryable error, never "allowed". */
async function mayBeTold(
  runtime: FulfillmentRuntime,
  input: CustomerDisclosureInput,
  visit: Entitled,
): Promise<boolean> {
  if ((await standingOf(runtime, input.userId, input.technicianId)) !== 'ACTIVE') return false;
  const answer = await readFact(
    runtime.logger,
    'state of the work',
    () => input.readWork(visit.serviceRequestId),
    isWorkList,
  );
  if (answer === undefined) throw new AppError(FULFILLMENT_PORT_UNAVAILABLE);
  // a state that says nothing about the work was read well: asking again would not help, so nothing is
  // told and the visit stays readable
  return !['COMPLETED', 'NOT_KNOWN'].includes(workOfAssignment(answer, visit.assignmentId));
}

export async function discloseCustomer(
  runtime: FulfillmentRuntime,
  read: Read,
  addresses: ServiceAddressPort | undefined,
  given: CustomerDisclosureInput,
): Promise<CustomerDisclosureDto | undefined> {
  if (addresses === undefined) return undefined;
  const input: CustomerDisclosureInput = {
    userId: readId(given.userId, 'userId'),
    appointmentId: readId(given.appointmentId, 'appointmentId'),
    technicianId: readId(given.technicianId, 'technicianId'),
    readWork: given.readWork,
  };
  const visit = await read((tx) => liveVisitOf(runtime, tx, input));
  if (visit === undefined || !(await mayBeTold(runtime, input, visit))) return undefined;

  const address = await readFact(
    runtime.logger,
    'address of the job',
    () => addresses.addressOf(visit.propertyId),
    (value): value is string | null => value === null || typeof value === 'string',
  );
  if (address === undefined) throw new AppError(FULFILLMENT_PORT_UNAVAILABLE);
  if (address === null || address.trim() === '') return undefined;

  const recorded = await read(async (tx) => {
    const still = await liveVisitOf(runtime, tx, input);
    if (still?.propertyId !== visit.propertyId) return false;
    if (!(await mayBeTold(runtime, input, still))) return false;
    await runtime.audit(tx, {
      actor: { type: 'user', id: input.userId },
      action: CUSTOMER_DISCLOSURE_ACTION,
      resource: { type: 'appointment', id: input.appointmentId },
      after: {
        service_request_id: still.serviceRequestId,
        technician_id: input.technicianId,
        fields: ['address'],
      },
    });
    return true;
  });
  return recorded ? Object.freeze({ address }) : undefined;
}
