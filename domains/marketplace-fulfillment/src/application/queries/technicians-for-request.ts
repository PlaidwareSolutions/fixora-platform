import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import type { ServiceRequest } from '../../domain/aggregates/model.js';
import { FULFILLMENT_PORT_UNAVAILABLE } from '../../domain/errors/fulfillment-application-errors.js';
import { FULFILLMENT_SERVICE_REQUEST_NOT_FOUND } from '../../domain/errors/fulfillment-errors.js';
import { FULFILLMENT_ELIGIBILITY_UNDETERMINED } from '../../domain/errors/fulfillment-rule-errors.js';
import {
  type EligibilityBlock,
  findingForTechnician,
  outcomeOf,
} from '../../domain/state-machines/eligibility.js';
import { isUuid } from '../../domain/value-objects/checks.js';
import { poolRequestOf } from '../commands/offer-commands.js';
import {
  type FulfillmentRuntime,
  readId,
  requestInvalid,
  technicianIdsOf,
} from '../commands/runtime.js';
import { type StaffTies, tiesOf } from '../commands/staff-independence.js';
import type { AreaTechnician } from '../ports/area-technicians.js';

/**
 * `ListTechniciansForRequest`: the technicians a person at Fixora can choose from for a request in
 * `MANUAL_DISPATCH`. The trade and the area are the request's own; the caller can filter by nothing.
 * It decides nothing: `AssignTechnician` checks the chosen one again.
 */

/** Each row is a full eligibility check, so a page is short (an engineering bound). */
export const TECHNICIAN_PAGE = 20;
/** The most technicians the pages of one request reach (an engineering bound). */
export const TECHNICIAN_LIST_LIMIT = 100;

/**
 * How long one page may check its technicians, in milliseconds (an engineering bound). It stays well below
 * the request limit (`API_REQUEST_TIMEOUT_MS`, 10 s where Fixora runs), so a slow source costs no page.
 */
export const TECHNICIAN_CHECKS_MS = 2000;

export const TECHNICIAN_LIST_ACTION = 'service_request.list_technicians';

/** `UNKNOWN`: could not be told now. It is never `YES`. */
export type EligibleNow = 'YES' | 'NO' | 'UNKNOWN';

export interface TechnicianForRequestDto {
  readonly technician_id: string;
  readonly company_name: string;
  readonly eligible_now: EligibleNow;
  /**
   * Why not, for `NO` only. A tie to the household reads as `POLICY`, as a technician is told it, and so
   * does the reader's own tie to the job or to the technician's company (G-FUL-002-2).
   */
  readonly reason_codes: readonly EligibilityBlock[];
}

export interface TechniciansForRequestDto {
  /** The one who has been with Fixora longest first. */
  readonly technicians: readonly TechnicianForRequestDto[];
  readonly next_after: string | null;
  /** There may be technicians no page reaches: the limit was met. */
  readonly limit_reached: boolean;
}

export interface TechniciansForRequestInput {
  readonly userId: string;
  readonly requestId: string;
  readonly after?: string | undefined;
}

/** Any other state is answered like an unknown request: this read tells nobody a state. */
async function waitingRequest(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  requestId: string,
): Promise<ServiceRequest> {
  const request = await runtime.requests.loadServiceRequest(tx, requestId);
  if (request?.state !== 'MANUAL_DISPATCH') {
    throw new AppError(FULFILLMENT_SERVICE_REQUEST_NOT_FOUND);
  }
  return request;
}

/** Everybody Supply names, without the caller's own rows. Unreadable is the retryable port error. */
async function choices(
  runtime: FulfillmentRuntime,
  request: ServiceRequest,
  userId: string,
): Promise<{ readonly technicians: readonly AreaTechnician[]; readonly more: boolean }> {
  const own = new Set(await technicianIdsOf(runtime, userId));
  try {
    if (runtime.areaTechnicians === undefined) throw new Error('no source');
    const found = await runtime.areaTechnicians.techniciansForArea(
      {
        tradeCode: request.tradeCode,
        serviceRegionId: request.serviceRegionId,
        postalCode: request.postalCode,
      },
      TECHNICIAN_LIST_LIMIT,
    );
    if (found === null) return { technicians: [], more: false };
    return {
      technicians: found.technicians.filter((one) => !own.has(one.technicianId)),
      more: found.more,
    };
  } catch {
    throw new AppError(FULFILLMENT_PORT_UNAVAILABLE);
  }
}

type Standing = Pick<TechnicianForRequestDto, 'eligible_now' | 'reason_codes'>;
const NOT_KNOWN: Standing = Object.freeze({
  eligible_now: 'UNKNOWN',
  reason_codes: Object.freeze([]),
});

const NOT_FOR_THIS_READER: Standing = Object.freeze({
  eligible_now: 'NO',
  reason_codes: Object.freeze(['POLICY'] as const),
});

/** The answer of the one eligibility assembly, now; whatever could not be read is `UNKNOWN`. */
async function eligibleNow(
  runtime: FulfillmentRuntime,
  request: ServiceRequest,
  reader: StaffTies,
  technicianId: string,
): Promise<Standing> {
  try {
    // `AssignTechnician` refuses this reader for a job or a technician they are not independent of
    const ties = [await reader.household(request), await reader.company(technicianId)] as const;
    if (ties.includes('TIED')) return NOT_FOR_THIS_READER;
    if (ties.includes('NOT_KNOWN')) return NOT_KNOWN;
    const assessment = await runtime.pool?.assessOne(
      { ...poolRequestOf(request), rejectUnavailable: true },
      technicianId,
    );
    if (assessment === undefined || assessment === null) return NOT_KNOWN;
    const outcome = outcomeOf(assessment.finding, {
      technicianId,
      serviceRequestId: request.id,
      now: runtime.clock(),
    });
    if (outcome === 'ELIGIBLE') return { eligible_now: 'YES', reason_codes: Object.freeze([]) };
    if (outcome === 'UNDETERMINED') return NOT_KNOWN;
    return { eligible_now: 'NO', reason_codes: findingForTechnician(assessment.finding).blocks };
  } catch {
    return NOT_KNOWN;
  }
}

/**
 * The rows of one page, checked one after another. When the time for it is up, the technician being
 * checked and the rest are not known: a slow source must not cost the whole page.
 */
async function rowsOf(
  runtime: FulfillmentRuntime,
  request: ServiceRequest,
  userId: string,
  page: readonly AreaTechnician[],
): Promise<readonly TechnicianForRequestDto[]> {
  // their homes and companies are read once for the page
  const reader = tiesOf({ parties: runtime.jobParties, logger: runtime.logger }, userId);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const time = { up: false };
  const timeUp = new Promise<Standing>((resolve) => {
    timer = setTimeout(() => {
      time.up = true;
      resolve(NOT_KNOWN);
    }, TECHNICIAN_CHECKS_MS);
  });
  const rows: TechnicianForRequestDto[] = [];
  try {
    for (const { technicianId, companyName } of page) {
      const standing = time.up
        ? NOT_KNOWN
        : await Promise.race([eligibleNow(runtime, request, reader, technicianId), timeUp]);
      rows.push(
        Object.freeze({ technician_id: technicianId, company_name: companyName, ...standing }),
      );
    }
  } finally {
    clearTimeout(timer);
  }
  return Object.freeze(rows);
}

/** `read` opens a transaction; the other domains are read with none open (ADR-0011 P1). */
export async function listTechniciansForRequest(
  runtime: FulfillmentRuntime,
  read: <T>(work: (tx: Transaction) => Promise<T>) => Promise<T>,
  input: TechniciansForRequestInput,
): Promise<TechniciansForRequestDto> {
  const requestId = readId(input.requestId, 'requestId');
  const userId = readId(input.userId, 'userId');
  if (input.after !== undefined && !isUuid(input.after)) throw requestInvalid(['after']);
  const request = await read((tx) => waitingRequest(runtime, tx, requestId));
  // `AssignTechnician` refuses everybody for a request without a stored area, with this same answer
  if (request.geographyScope === null) {
    throw new AppError(FULFILLMENT_ELIGIBILITY_UNDETERMINED, { details: { ops_review: true } });
  }
  const { technicians, more } = await choices(runtime, request, userId);
  // an `after` that is no longer on the list has no next page: the reader starts again
  const start =
    input.after === undefined
      ? 0
      : technicians.findIndex((one) => one.technicianId === input.after) + 1;
  if (input.after !== undefined && start === 0) throw requestInvalid(['after']);
  const page = technicians.slice(start, start + TECHNICIAN_PAGE);
  const rows = await rowsOf(runtime, request, userId, page);
  // shown only once it is on record, and only while the request still waits for a person
  await read(async (tx) => {
    await waitingRequest(runtime, tx, requestId);
    await runtime.audit(tx, {
      actor: { type: 'user', id: userId },
      action: TECHNICIAN_LIST_ACTION,
      resource: { type: 'service_request', id: requestId },
      after: {
        rows: rows.length,
        after: input.after ?? null,
        technician_ids: rows.map((row) => row.technician_id),
      },
    });
  });
  return Object.freeze({
    technicians: rows,
    next_after:
      start + TECHNICIAN_PAGE < technicians.length ? (page.at(-1)?.technicianId ?? null) : null,
    limit_reached: more,
  });
}
