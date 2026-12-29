import type { Logger } from '@fixora/platform-observability';

import type { ServiceRequest } from '../../domain/aggregates/model.js';
import type { JobPartiesPort } from '../ports/job-parties.js';
import { readFact } from './read-fact.js';

/**
 * Whether a staff member is independent of a job: the meaning OD-SVC-003-04 gave the word, and a member
 * of the technician's company as well, with or without a technician row (G-FUL-002-1, review M-3).
 */
export type Independence = 'INDEPENDENT' | 'TIED' | 'NOT_KNOWN';

const isList = (value: unknown): value is readonly string[] => Array.isArray(value);
const isYesOrNo = (value: unknown): value is boolean => typeof value === 'boolean';
type Party = NonNullable<Awaited<ReturnType<JobPartiesPort['technician']>>>;
const isParty = (value: unknown): value is Party =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as Partial<Party>).contractorId === 'string';

/**
 * Whether a staff member belongs to the company of a technician: as that technician, as a member of the
 * company, or as another technician of it. A tie that is known counts, also when another fact could not
 * be read; without one, a missing fact is `NOT_KNOWN`, and so is a technician nobody knows.
 */
export async function independenceOfTechnician(
  source: { readonly parties: JobPartiesPort | undefined; readonly logger: Logger },
  userId: string,
  technicianId: string,
): Promise<Independence> {
  const { parties, logger } = source;
  if (parties === undefined) return 'NOT_KNOWN';
  const [technician, companies] = await Promise.all([
    readFact(logger, 'technician of the job', () => parties.technician(technicianId), isParty),
    readFact(
      logger,
      'companies of the staff member',
      () => parties.organizationIdsOfUser(userId),
      isList,
    ),
  ]);
  if (technician === undefined) return 'NOT_KNOWN';
  if (technician.userId === userId) return 'TIED';
  const { contractorId } = technician;
  if (companies?.includes(contractorId) === true) return 'TIED';
  const colleague = await readFact(
    logger,
    'technician row of the staff member in the company',
    () => parties.isTechnicianOfContractor(contractorId, userId),
    isYesOrNo,
  );
  if (colleague === true) return 'TIED';
  return companies === undefined || colleague === undefined ? 'NOT_KNOWN' : 'INDEPENDENT';
}

/**
 * One tie is enough for `TIED`, also when another fact could not be read: an outage never hides a tie
 * that is known. Without a tie, one missing fact is `NOT_KNOWN`.
 *
 * Three facts are read at the same time and the fourth after them, so an outage costs two waits for a
 * connection and not four; a call holds at most three of the five decision connections.
 */
export async function independenceOf(
  source: { readonly parties: JobPartiesPort | undefined; readonly logger: Logger },
  userId: string,
  job: {
    readonly request: Pick<ServiceRequest, 'requesterUserId' | 'propertyId'>;
    /** The technician of the job, or the last one it had; `null` when it never had one. */
    readonly technicianId: string | null;
  },
): Promise<Independence> {
  const { parties, logger } = source;
  if (job.request.requesterUserId === userId) return 'TIED';
  if (parties === undefined) return 'NOT_KNOWN';
  const { technicianId } = job;
  if (technicianId === null) {
    const own = await readFact(
      logger,
      'homes of the staff member',
      () => parties.propertyIdsOfUser(userId),
      isList,
    );
    if (own === undefined) return 'NOT_KNOWN';
    return own.includes(job.request.propertyId) ? 'TIED' : 'INDEPENDENT';
  }
  const [homes, company] = await Promise.all([
    readFact(logger, 'homes of the staff member', () => parties.propertyIdsOfUser(userId), isList),
    independenceOfTechnician(source, userId, technicianId),
  ]);
  if (homes?.includes(job.request.propertyId) === true) return 'TIED';
  if (company !== 'INDEPENDENT') return company;
  return homes === undefined ? 'NOT_KNOWN' : 'INDEPENDENT';
}
