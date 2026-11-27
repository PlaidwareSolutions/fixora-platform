import type { Database } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import { HOME_PROPERTY_NOT_FOUND } from '../../domain/errors/home-errors.js';
import { isUuid } from '../../domain/value-objects/identifiers.js';
import {
  type EntryCursor,
  type FindingRow,
  type OutcomeRow,
  type PartRow,
  entryCursorOf,
  listChildren,
  listEntries,
  propertyStatusOf,
} from '../../infrastructure/projections/service-history-projection.js';
import { readId, requestInvalid } from '../commands/command-support.js';

/**
 * `ListServiceHistory` (FIX-HOME-008 plan D-10; specification section 8 by the amendment of
 * 2026-11-27): the completed work of one property, newest first, each entry with its finding
 * references, installed parts and outcomes, superseded records included with their successor
 * (invariant 3). Identifiers, closed codes, counts, statuses and instants only: no actor id, no
 * text, no price (W7-C10), no evidence (OD-W7-09 placeholder). A read model (ADR-0011 R2): Service
 * Execution remains the authority (invariant 6).
 *
 * OD-W7-09's placeholder C is enforced here, in the query: the caller passes the requesting user's
 * internal id (required), and only entries whose linked service request that user created are
 * returned; an entry whose request link has not arrived, or whose request another user created
 * (another household member, a later owner), is never returned. Property access itself is the
 * route's (FIX-HO-015, ADR-0011 S5); this query does not widen or replace it. An unknown or `ARCHIVED` property answers
 * `HOME_PROPERTY_NOT_FOUND`, as `GetPropertyContextForTechnician` does. An entry appears once its
 * work order is completed and its request is linked to this property (D-4); until both events have
 * arrived it is simply absent.
 */

/** The page bound (input hygiene, not a business value; the FIX-FUL-002 `LIST_LIMIT`). */
export const SERVICE_HISTORY_PAGE_LIMIT = 50;

export type ProjectedStatus = 'CURRENT' | 'SUPERSEDED';

export interface ServiceHistoryFindingResponse {
  readonly finding_id: string;
  readonly observed_at: string;
  readonly source_type: string;
  readonly status: ProjectedStatus;
  readonly superseded_by_finding_id: string | null;
}

export interface ServiceHistoryPartResponse {
  readonly installed_part_id: string;
  readonly work_task_id: string | null;
  readonly quantity: number;
  readonly installed_at: string;
  readonly source_type: string;
  readonly status: ProjectedStatus;
  readonly superseded_by_installed_part_id: string | null;
}

export interface ServiceHistoryOutcomeResponse {
  readonly service_outcome_id: string;
  readonly outcome_code: string;
  readonly recorded_at: string;
  readonly status: ProjectedStatus;
  readonly superseded_by_outcome_id: string | null;
}

export interface ServiceHistoryEntryResponse {
  readonly work_order_id: string;
  readonly service_request_id: string;
  readonly completed_at: string;
  readonly source_type: string;
  readonly findings: readonly ServiceHistoryFindingResponse[];
  readonly installed_parts: readonly ServiceHistoryPartResponse[];
  readonly outcomes: readonly ServiceHistoryOutcomeResponse[];
}

export interface ServiceHistoryResponse {
  readonly property_id: string;
  readonly entries: readonly ServiceHistoryEntryResponse[];
  /** The work order to pass as `after` for the next page, or `null` on the last page. */
  readonly next_after: string | null;
}

export interface ServiceHistoryQueryRuntime {
  readonly database: Database;
}

/** `successor of id` for every record that a later one supersedes (derived on read, D-4). */
function successors<T>(
  rows: readonly T[],
  id: (row: T) => string,
  supersedes: (row: T) => string | null,
): ReadonlyMap<string, string> {
  const map = new Map<string, string>();
  for (const row of rows) {
    const old = supersedes(row);
    if (old !== null) map.set(old, id(row));
  }
  return map;
}

const statusOf = (successor: string | undefined): ProjectedStatus =>
  successor === undefined ? 'CURRENT' : 'SUPERSEDED';

function byWorkOrder<T extends { readonly work_order_id: string }>(
  rows: readonly T[],
): ReadonlyMap<string, T[]> {
  const map = new Map<string, T[]>();
  for (const row of rows) {
    const list = map.get(row.work_order_id) ?? [];
    list.push(row);
    map.set(row.work_order_id, list);
  }
  return map;
}

function toFindings(rows: readonly FindingRow[]): readonly ServiceHistoryFindingResponse[] {
  const next = successors(
    rows,
    (row) => row.finding_id,
    (row) => row.supersedes_finding_id,
  );
  return Object.freeze(
    rows.map((row) =>
      Object.freeze({
        finding_id: row.finding_id,
        observed_at: row.observed_at.toISOString(),
        source_type: row.source_type,
        status: statusOf(next.get(row.finding_id)),
        superseded_by_finding_id: next.get(row.finding_id) ?? null,
      }),
    ),
  );
}

function toParts(rows: readonly PartRow[]): readonly ServiceHistoryPartResponse[] {
  const next = successors(
    rows,
    (row) => row.installed_part_id,
    (row) => row.supersedes_installed_part_id,
  );
  return Object.freeze(
    rows.map((row) =>
      Object.freeze({
        installed_part_id: row.installed_part_id,
        work_task_id: row.work_task_id,
        quantity: row.quantity,
        installed_at: row.installed_at.toISOString(),
        source_type: row.source_type,
        status: statusOf(next.get(row.installed_part_id)),
        superseded_by_installed_part_id: next.get(row.installed_part_id) ?? null,
      }),
    ),
  );
}

function toOutcomes(rows: readonly OutcomeRow[]): readonly ServiceHistoryOutcomeResponse[] {
  const next = successors(
    rows,
    (row) => row.service_outcome_id,
    (row) => row.supersedes_outcome_id,
  );
  return Object.freeze(
    rows.map((row) =>
      Object.freeze({
        service_outcome_id: row.service_outcome_id,
        outcome_code: row.outcome_code,
        recorded_at: row.recorded_at_source.toISOString(),
        status: statusOf(next.get(row.service_outcome_id)),
        superseded_by_outcome_id: next.get(row.service_outcome_id) ?? null,
      }),
    ),
  );
}

/**
 * `ListServiceHistory`: one page of the entries `requestingUserId` may see (the requests they
 * created, placeholder C); `after` is the `next_after` of the previous page.
 */
export async function listServiceHistory(
  runtime: ServiceHistoryQueryRuntime,
  propertyId: string,
  requestingUserId: string,
  after?: string,
): Promise<ServiceHistoryResponse> {
  const id = readId(propertyId, 'property_id');
  // the caller's own principal, never client input: a wrong value is a programming error
  if (!isUuid(requestingUserId)) {
    throw new TypeError('ListServiceHistory: requestingUserId must be a uuid');
  }
  const requester = requestingUserId;
  if (after !== undefined && !isUuid(after)) throw requestInvalid(['after']);
  return runtime.database.transaction(async (tx) => {
    const status = await propertyStatusOf(tx, id);
    if (status === undefined || status === 'ARCHIVED') throw new AppError(HOME_PROPERTY_NOT_FOUND);
    let cursor: EntryCursor | undefined;
    if (after !== undefined) {
      cursor = await entryCursorOf(tx, id, requester, after);
      if (cursor === undefined) throw requestInvalid(['after']);
    }
    // one row more than the page tells whether another page follows
    const rows = await listEntries(tx, id, requester, cursor, SERVICE_HISTORY_PAGE_LIMIT + 1);
    const page = rows.slice(0, SERVICE_HISTORY_PAGE_LIMIT);
    const children = await listChildren(
      tx,
      page.map((row) => row.work_order_id),
    );
    const findings = byWorkOrder(children.findings);
    const parts = byWorkOrder(children.parts);
    const outcomes = byWorkOrder(children.outcomes);
    const last = page.at(-1);
    return Object.freeze({
      property_id: id,
      entries: Object.freeze(
        page.map((row) =>
          Object.freeze({
            work_order_id: row.work_order_id,
            service_request_id: row.service_request_id,
            completed_at: row.completed_at.toISOString(),
            source_type: row.source_type,
            findings: toFindings(findings.get(row.work_order_id) ?? []),
            installed_parts: toParts(parts.get(row.work_order_id) ?? []),
            outcomes: toOutcomes(outcomes.get(row.work_order_id) ?? []),
          }),
        ),
      ),
      next_after: rows.length > SERVICE_HISTORY_PAGE_LIMIT && last ? last.work_order_id : null,
    });
  });
}
