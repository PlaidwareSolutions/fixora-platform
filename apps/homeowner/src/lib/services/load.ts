import { type ApiClient, type ApiFailure, classifyFailure, isUuid } from '@fixora/api-client';
import type { PropertyResponse } from '@fixora/api-client';

import { type Outcome, outcomeOf, readRequest } from '../booking/request-view';
import type { LoadAnswer } from '../property-dashboard/use-revalidating-load';
import { addressLine } from '../property-dashboard/views';
import { loadServiceWork } from '../service-work/load';
import type { WorkOutcome } from '../service-work/work-status';
import {
  type AppointmentOutcome,
  type ArrivalWindow,
  readAppointment,
} from '../tracking/appointment-view';
import { type Standing, standingOf } from './words';

/**
 * What is open in the caller's homes. No route lists the requests of a person, so the rows are put
 * together from the reads that exist: the open cases of each home (`listDiagnosticCases`), the
 * caller's own requests of each case (`listCaseServiceRequests`), and, while a technician is on a
 * request, its current visit and work. Every value is the server's, through the same allowlists as
 * the request page; a read the server refuses (403, 404) or answers in a form this app cannot read
 * leaves its part out and `notRead` says so; any other failure fails the whole load, so a row is never
 * shown with a part silently missing.
 *
 * `listCaseServiceRequests` answers the caller's OWN requests: one that another member of the
 * household made is not in it, and no read says that it exists (G-HO-CALENDAR-1).
 */
export interface ServiceHome {
  readonly propertyId: string;
  readonly address: string;
  readonly zone: string | null;
}

interface RowBase {
  readonly key: string;
  readonly home: ServiceHome;
  readonly caseId: string;
  /** The instant the row is ordered by: the case's start, or the request's last change. */
  readonly at: string;
}

export interface CaseRow extends RowBase {
  readonly kind: 'case';
  /** The server's case status. */
  readonly status: string;
}

export interface RequestRow extends RowBase {
  readonly kind: 'request';
  readonly requestId: string;
  readonly tradeCode: string;
  readonly outcome: Outcome;
  readonly standing: Standing;
  readonly visit: AppointmentOutcome | undefined;
  readonly work: WorkOutcome | undefined;
  /** The arrival window of the current visit, in the zone the server names for it. */
  readonly window: ArrivalWindow | undefined;
  readonly windowZone: string | undefined;
}

export type ServiceRow = CaseRow | RequestRow;

export interface ServicesView {
  /** Cases with no request yet and requests under way, newest first. */
  readonly open: readonly ServiceRow[];
  /** Requests, visits or work that were cancelled, or found no technician, newest first. */
  readonly ended: readonly RequestRow[];
  /** True when a home's case list came back at the server's page size: older cases may be missing. */
  readonly mayHaveOlder: boolean;
  /** True when a part of a home, a case, a request, its visit or its work was refused or unreadable. */
  readonly notRead: boolean;
}

/** The server's page of open cases for one home (no next page exists). */
export const CASE_PAGE = 20;
/** The visit states in which the server has a time to state. */
const TIMED: ReadonlySet<AppointmentOutcome> = new Set(['scheduled', 'enroute', 'arrived']);
/** How many reads of one load run at the same time. */
const PARALLEL = 4;

type Caller = Pick<ApiClient, 'call'>;

export function serviceHomes(properties: readonly PropertyResponse[]): readonly ServiceHome[] {
  return properties.map((property) =>
    Object.freeze({
      propertyId: property.property_id,
      address: addressLine(property.address),
      zone: property.geography.time_zone,
    }),
  );
}

class LoadFailed extends Error {
  constructor(readonly failure: ApiFailure) {
    super('load failed');
  }
}

/** The answer's data; `undefined` when the server refuses it to this caller; throws otherwise. */
function dataOrRefused<T>(answer: LoadAnswer<T>): T | undefined {
  if (answer === 'pending') return undefined;
  if (answer.ok) return answer.data;
  const state = classifyFailure(answer.failure);
  if (state === 'forbidden' || state === 'not_found') return undefined;
  throw new LoadFailed(answer.failure);
}

/** `items` through `run`, at most `PARALLEL` at a time, answers in the order of the items. */
async function pooled<T, R>(
  items: readonly T[],
  run: (item: T) => Promise<R>,
): Promise<readonly R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    for (let index = next++; index < items.length; index = next++) {
      out[index] = await run(items[index] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, items.length) }, worker));
  return out;
}

const STATE = /^[A-Z_]{1,40}$/;
const TRADE = /^[A-Z][A-Z0-9_]{0,63}$/;

interface ListedRequest {
  readonly id: string;
  readonly state: string;
  readonly tradeCode: string;
  readonly changedAt: string;
}

/** The listed requests through an allowlist; an item that cannot be read whole is left out. */
export function readListedRequests(data: unknown): readonly ListedRequest[] {
  if (typeof data !== 'object' || data === null) return [];
  const list = (data as { service_requests?: unknown }).service_requests;
  if (!Array.isArray(list)) return [];
  const out: ListedRequest[] = [];
  for (const item of list as unknown[]) {
    if (typeof item !== 'object' || item === null) continue;
    const { id, state, trade_code, state_changed_at } = item as Record<string, unknown>;
    if (!isUuid(id) || typeof state !== 'string' || !STATE.test(state)) continue;
    if (typeof trade_code !== 'string' || !TRADE.test(trade_code)) continue;
    if (typeof state_changed_at !== 'string' || Number.isNaN(Date.parse(state_changed_at)))
      continue;
    out.push(Object.freeze({ id, state, tradeCode: trade_code, changedAt: state_changed_at }));
  }
  return out;
}

/**
 * The case statuses in which the server refuses a request (`BOOKABLE_CASE_STATUSES` of the booking
 * route is `CUSTOMER_DECISION` alone, and every step to it moves the case's version). A request and
 * its visit change without moving that version, so a case that has or may get one is never settled;
 * neither is one in a status this app does not know.
 */
const NOT_BOOKABLE: ReadonlySet<string> = new Set([
  'DRAFT',
  'SUBMITTED',
  'MEDIA_PROCESSING',
  'ANALYZING',
  'REVIEW_REQUIRED',
  'REVIEWING',
  'PRELIMINARY_RESULT_READY',
  'CLOSED',
  'CANCELLED',
]);

/**
 * What an earlier load of the same open page found settled: the version of each case that had no
 * request and cannot get one in its status. A return to the tab asks for its requests again only once
 * `SETTLED_MS` have passed or the case itself changed; every other case is always asked for again. It
 * lives with the page, in memory: opening the page anew reads everything.
 */
export type SettledCases = Map<string, { readonly version: number; readonly readAt: number }>;
export const SETTLED_MS = 5 * 60 * 1000;

export async function loadServices(
  api: Caller,
  homes: readonly ServiceHome[],
  correlationId: string,
  signal?: AbortSignal,
  settled: SettledCases = new Map(),
): Promise<LoadAnswer<ServicesView>> {
  const extra = { correlationId, ...(signal === undefined ? {} : { signal }) };

  let notRead = false;
  const orNotRead = <T>(answer: LoadAnswer<T>): T | undefined => {
    const data = dataOrRefused(answer);
    if (data === undefined) notRead = true;
    return data;
  };

  const requestRow = async (
    base: Omit<RowBase, 'key' | 'at'>,
    listed: ListedRequest,
  ): Promise<RequestRow> => {
    const outcome = outcomeOf(listed.state);
    let visit: AppointmentOutcome | undefined;
    let work: WorkOutcome | undefined;
    let window: ArrivalWindow | undefined;
    let windowZone: string | undefined;
    if (outcome === 'assigned' || outcome === 'scheduled') {
      const request = readRequest(
        orNotRead(
          await api.call('getServiceRequest', { params: { requestId: listed.id }, ...extra }),
        ),
      );
      const appointmentId = request?.currentAppointmentId;
      if (appointmentId === undefined) {
        // an assigned request may have no visit yet; a scheduled one has, so its visit was not read
        if (request === undefined || request.outcome === 'scheduled') notRead = true;
      } else {
        const shown = readAppointment(
          orNotRead(await api.call('getAppointment', { params: { appointmentId }, ...extra })),
          listed.id,
        );
        // a visit the server calls set or under way has a window: without a valid one it was not read
        if (shown === undefined || (TIMED.has(shown.outcome) && shown.window === undefined)) {
          notRead = true;
        }
        visit = shown?.outcome;
        window = shown?.window;
        windowZone = shown?.timeZone;
      }
      const current = orNotRead(await loadServiceWork(api, listed.id, correlationId, signal));
      if (current?.kind === 'work') work = current.outcome;
      else if (current?.kind === 'unreadable') notRead = true;
    }
    return Object.freeze({
      ...base,
      kind: 'request',
      key: listed.id,
      at: listed.changedAt,
      requestId: listed.id,
      tradeCode: listed.tradeCode,
      outcome,
      standing: standingOf({ outcome, visit, work }),
      visit,
      work,
      window,
      windowZone,
    });
  };

  try {
    const lists = await pooled(homes, async (home) => ({
      home,
      cases:
        orNotRead(
          await api.call('listDiagnosticCases', {
            query: { property_id: home.propertyId },
            ...extra,
          }),
        )?.cases ?? [],
    }));
    const cases = lists.flatMap(({ home, cases }) => cases.map((one) => ({ home, one })));
    const listed = await pooled(cases, async ({ home, one }) => {
      const caseId = one.diagnostic_case_id;
      const known = settled.get(caseId);
      if (
        known?.version === one.version &&
        NOT_BOOKABLE.has(one.status) &&
        Date.now() - known.readAt < SETTLED_MS
      ) {
        return { home, one, requests: [], rows: [] };
      }
      const answer = orNotRead(
        await api.call('listCaseServiceRequests', {
          query: { property_id: home.propertyId, diagnostic_case_id: caseId },
          ...extra,
        }),
      );
      const requests = readListedRequests(answer);
      if (answer !== undefined && requests.length !== answer.service_requests.length)
        notRead = true;
      const rows: RequestRow[] = [];
      for (const request of requests) rows.push(await requestRow({ home, caseId }, request));
      if (answer !== undefined && requests.length === 0 && NOT_BOOKABLE.has(one.status)) {
        settled.set(caseId, { version: one.version, readAt: Date.now() });
      } else {
        settled.delete(caseId);
      }
      return { home, one, requests, rows };
    });
    const requests = listed.flatMap(({ rows }) => rows);
    const caseRows: CaseRow[] = listed
      .filter(({ requests }) => requests.length === 0)
      .map(({ home, one }) =>
        Object.freeze({
          kind: 'case',
          key: one.diagnostic_case_id,
          home,
          caseId: one.diagnostic_case_id,
          at: one.created_at,
          status: one.status,
        }),
      );
    const newest = (a: ServiceRow, b: ServiceRow): number => Date.parse(b.at) - Date.parse(a.at);
    return {
      ok: true,
      data: Object.freeze({
        open: [...caseRows, ...requests.filter((row) => row.standing === 'open')].sort(newest),
        ended: requests.filter((row) => row.standing === 'ended').sort(newest),
        mayHaveOlder: lists.some(({ cases }) => cases.length >= CASE_PAGE),
        notRead,
      }),
    };
  } catch (error) {
    if (error instanceof LoadFailed) return { ok: false, failure: error.failure };
    throw error;
  }
}
