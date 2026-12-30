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

interface Source {
  readonly parties: JobPartiesPort | undefined;
  readonly logger: Logger;
}
type Job = Pick<ServiceRequest, 'requesterUserId' | 'propertyId'>;

/** One tie is enough, also when another fact could not be read: an outage never hides a known tie. */
const worst = (found: readonly Independence[]): Independence =>
  found.includes('TIED') ? 'TIED' : found.includes('NOT_KNOWN') ? 'NOT_KNOWN' : 'INDEPENDENT';

/**
 * What ties one staff member to jobs. Their homes and companies are read at most once, however many
 * technicians are asked about; make a new one for every command and every page, never keep it.
 */
export interface StaffTies {
  /** Whether they requested the job, or belong to the household of its home. */
  readonly household: (job: Job) => Promise<Independence>;
  /**
   * Whether they belong to the company of a technician: as that technician, as a member of the company,
   * or as another technician of it. A technician nobody knows is `NOT_KNOWN`.
   */
  readonly company: (technicianId: string) => Promise<Independence>;
}

export function tiesOf({ parties, logger }: Source, userId: string): StaffTies {
  let homes: Promise<readonly string[] | undefined> | undefined;
  let companies: Promise<readonly string[] | undefined> | undefined;
  return Object.freeze({
    async household(job: Job): Promise<Independence> {
      if (job.requesterUserId === userId) return 'TIED';
      if (parties === undefined) return 'NOT_KNOWN';
      homes ??= readFact(
        logger,
        'homes of the staff member',
        () => parties.propertyIdsOfUser(userId),
        isList,
      );
      const own = await homes;
      if (own === undefined) return 'NOT_KNOWN';
      return own.includes(job.propertyId) ? 'TIED' : 'INDEPENDENT';
    },
    async company(technicianId: string): Promise<Independence> {
      if (parties === undefined) return 'NOT_KNOWN';
      companies ??= readFact(
        logger,
        'companies of the staff member',
        () => parties.organizationIdsOfUser(userId),
        isList,
      );
      const [technician, own] = await Promise.all([
        readFact(logger, 'technician of the job', () => parties.technician(technicianId), isParty),
        companies,
      ]);
      if (technician === undefined) return 'NOT_KNOWN';
      if (technician.userId === userId) return 'TIED';
      const { contractorId } = technician;
      if (own?.includes(contractorId) === true) return 'TIED';
      const colleague = await readFact(
        logger,
        'technician row of the staff member in the company',
        () => parties.isTechnicianOfContractor(contractorId, userId),
        isYesOrNo,
      );
      if (colleague === true) return 'TIED';
      return own === undefined || colleague === undefined ? 'NOT_KNOWN' : 'INDEPENDENT';
    },
  });
}

/**
 * The people behind one staff command: who gives it, and who proposed and approved it when it came from an
 * approved manual action (G-FUL-002-2). A tie of any of them counts.
 */
export function tiesOfAll(source: Source, userIds: readonly string[]): StaffTies {
  const people = [...new Set(userIds)].map((userId) => tiesOf(source, userId));
  // one after the other: a call holds at most three of the five decision connections
  const each = async (ask: (ties: StaffTies) => Promise<Independence>): Promise<Independence> => {
    const found: Independence[] = [];
    for (const ties of people) {
      found.push(await ask(ties));
      if (found.includes('TIED')) break;
    }
    return worst(found);
  };
  return Object.freeze({
    household: (job: Job) => each((ties) => ties.household(job)),
    company: (technicianId: string) => each((ties) => ties.company(technicianId)),
  });
}

/**
 * Whether one staff member is independent of a job and of its technician.
 *
 * Three facts are read at the same time and the fourth after them, so an outage costs two waits for a
 * connection and not four; a call holds at most three of the five decision connections.
 */
export async function independenceOf(
  source: Source,
  userId: string,
  job: {
    readonly request: Job;
    /** The technician of the job, or the last one it had; `null` when it never had one. */
    readonly technicianId: string | null;
  },
): Promise<Independence> {
  const { request, technicianId } = job;
  if (request.requesterUserId === userId) return 'TIED';
  const ties = tiesOf(source, userId);
  if (technicianId === null) return await ties.household(request);
  return worst(await Promise.all([ties.household(request), ties.company(technicianId)]));
}
