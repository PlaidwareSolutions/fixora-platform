import type { Transaction } from '@fixora/platform-database';
import { describeError } from '@fixora/platform-observability';

import { isLiveAppointment } from '../../domain/state-machines/appointment-operations.js';
import { type AssignmentWork, workIsToBeDone } from '../../domain/value-objects/visit-work.js';
import { readFact } from '../commands/read-fact.js';
import { type FulfillmentRuntime, readId, standingOf } from '../commands/runtime.js';
import type { ServiceAddressPort } from '../ports/service-address.js';

/**
 * What the assigned technician is told of the customer (OD-W4-09, recommendation A, plan
 * `docs/implementation/customer-disclosure-plan.md`): the address of the job, from the acceptance until
 * the work is completed or cancelled. `undefined` is every case in which nothing is given, and it does
 * not say which case it was: the switch is off, the caller is not the technician of the live
 * assignment, the technician is not `ACTIVE`, the visit is over, the job is not to be done any more, or
 * the home has no address.
 *
 * `UNAVAILABLE` is said only to the active technician of the live assignment: a fact could not be read,
 * or the row could not be written. The visit itself stays readable, because its time and its actions do
 * not depend on the address.
 *
 * Every rule is proved a second time after the address was read, the live assignment in the transaction
 * that writes the audit row, and the address is answered only after that transaction committed: no row,
 * no address. The other domains are asked outside it, so no connection is held while they answer. The
 * row names the reader, the visit and the fields; no value is audited, logged, put in an error or stored.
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

/** The address could not be told now, to somebody who may be told it. */
export interface CustomerDisclosureUnavailable {
  readonly status: 'UNAVAILABLE';
}

const UNAVAILABLE: CustomerDisclosureUnavailable = Object.freeze({ status: 'UNAVAILABLE' });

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

const isAnswer = (value: unknown): value is boolean => typeof value === 'boolean';

/** The caller's Supply status is exactly `ACTIVE`; `undefined` when it cannot be read. */
const isActive = (runtime: FulfillmentRuntime, input: CustomerDisclosureInput) =>
  readFact(
    runtime.logger,
    'standing of the technician',
    async () => (await standingOf(runtime, input.userId, input.technicianId)) === 'ACTIVE',
    isAnswer,
  );

/** The job is still to be done, as Service Execution says; `undefined` when it cannot be read. */
async function isToBeDone(
  runtime: FulfillmentRuntime,
  input: CustomerDisclosureInput,
  visit: Entitled,
): Promise<boolean | undefined> {
  const answer = await readFact(
    runtime.logger,
    'state of the work',
    () => input.readWork(visit.serviceRequestId),
    isWorkList,
  );
  return answer === undefined ? undefined : workIsToBeDone(answer, visit.assignmentId);
}

export async function discloseCustomer(
  runtime: FulfillmentRuntime,
  read: Read,
  addresses: ServiceAddressPort | undefined,
  given: CustomerDisclosureInput,
): Promise<CustomerDisclosureDto | CustomerDisclosureUnavailable | undefined> {
  if (addresses === undefined) return undefined;
  const input: CustomerDisclosureInput = {
    userId: readId(given.userId, 'userId'),
    appointmentId: readId(given.appointmentId, 'appointmentId'),
    technicianId: readId(given.technicianId, 'technicianId'),
    readWork: given.readWork,
  };
  const visit = await read((tx) => liveVisitOf(runtime, tx, input));
  // a standing that cannot be read is no proof, so it does not even say "unavailable"
  if (visit === undefined || (await isActive(runtime, input)) !== true) return undefined;
  const toBeDone = await isToBeDone(runtime, input, visit);
  if (toBeDone !== true) return toBeDone === undefined ? UNAVAILABLE : undefined;

  const address = await readFact(
    runtime.logger,
    'address of the job',
    () => addresses.addressOf(visit.propertyId),
    (value): value is string | null => value === null || typeof value === 'string',
  );
  if (address === undefined) return UNAVAILABLE;
  if (address === null || address.trim() === '') return undefined;

  const [stillActive, stillToBeDone] = [
    await isActive(runtime, input),
    await isToBeDone(runtime, input, visit),
  ];
  if (stillActive === false || stillToBeDone === false) return undefined;
  if (stillActive === undefined || stillToBeDone === undefined) return UNAVAILABLE;

  let recorded: boolean;
  try {
    recorded = await read(async (tx) => {
      const still = await liveVisitOf(runtime, tx, input);
      if (still?.assignmentId !== visit.assignmentId || still.propertyId !== visit.propertyId) {
        return false;
      }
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
  } catch (error) {
    // the code only: no id and no value
    runtime.logger.warn('fulfillment: the address was not told, its record failed', {
      error_code: describeError(error).error_code,
    });
    return UNAVAILABLE;
  }
  return recorded ? Object.freeze({ address }) : undefined;
}
