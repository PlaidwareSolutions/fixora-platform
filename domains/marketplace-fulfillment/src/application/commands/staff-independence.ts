import type { ServiceRequest } from '../../domain/aggregates/model.js';
import type { JobPartiesPort } from '../ports/job-parties.js';

/**
 * Whether a staff member is independent of a job: the meaning OD-SVC-003-04 gave the word, and a member
 * of the technician's company as well, with or without a technician row (G-FUL-002-1, review M-3).
 */
export type Independence = 'INDEPENDENT' | 'TIED' | 'NOT_KNOWN';

/** `undefined` when a fact could not be read or is no answer. */
async function fact<T>(
  read: () => Promise<unknown>,
  valid: (value: unknown) => value is T,
): Promise<T | undefined> {
  try {
    const value = await read();
    return valid(value) ? value : undefined;
  } catch {
    return undefined;
  }
}
const isList = (value: unknown): value is readonly string[] => Array.isArray(value);
const isYesOrNo = (value: unknown): value is boolean => typeof value === 'boolean';
type Party = NonNullable<Awaited<ReturnType<JobPartiesPort['technician']>>>;
const isParty = (value: unknown): value is Party =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as Partial<Party>).contractorId === 'string';

/**
 * One tie is enough for `TIED`, also when another fact could not be read: an outage never hides a tie
 * that is known. Without a tie, one missing fact is `NOT_KNOWN`.
 */
export async function independenceOf(
  parties: JobPartiesPort | undefined,
  userId: string,
  job: {
    readonly request: Pick<ServiceRequest, 'requesterUserId' | 'propertyId'>;
    readonly technicianId: string;
  },
): Promise<Independence> {
  if (job.request.requesterUserId === userId) return 'TIED';
  if (parties === undefined) return 'NOT_KNOWN';
  const homes = await fact(() => parties.propertyIdsOfUser(userId), isList);
  if (homes?.includes(job.request.propertyId) === true) return 'TIED';
  const technician = await fact(() => parties.technician(job.technicianId), isParty);
  if (technician === undefined) return 'NOT_KNOWN';
  if (technician.userId === userId) return 'TIED';
  const { contractorId } = technician;
  const companies = await fact(() => parties.organizationIdsOfUser(userId), isList);
  if (companies?.includes(contractorId) === true) return 'TIED';
  const colleague = await fact(
    () => parties.isTechnicianOfContractor(contractorId, userId),
    isYesOrNo,
  );
  if (colleague === true) return 'TIED';
  return homes === undefined || companies === undefined || colleague === undefined
    ? 'NOT_KNOWN'
    : 'INDEPENDENT';
}
