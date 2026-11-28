import type { QueryParam, QueryRow, Transaction } from '@fixora/platform-database';

import { assertTransaction, write } from '../repositories/sql.js';

/**
 * The service-history read model of Home Intelligence (FIX-HOME-008 plan D-1 to D-6, D-11; ADR-0011
 * R2): projections in the `home` schema built from Service Execution's and Marketplace Fulfillment's
 * events, non-authoritative (specification section 6, invariant 6). Imported only by the consumers
 * (`service-history-consumers.ts`, beside it) and the queries, never by a command or the domain
 * layer (`ARCH_PROJECTION_IMPORT`): a projection serves display, never a command invariant.
 *
 * Every table is insert-only and keyed by the projected record's id (FIX-HOME-008's migration). A record is
 * written with `INSERT ... ON CONFLICT DO NOTHING`; when it already exists, the stored row is read
 * and compared with the delivered one: the same content is a duplicate (`'duplicate'`), a different
 * content is a conflicting copy and throws, naming the kind and the id, never a value (D-5). The
 * module names only `home.*` tables, binds every value and logs nothing.
 */

/** Who recorded the source record (the consumed envelope's actor) and how it reached the twin. */
export interface ProjectionProvenance {
  readonly actorType: 'user' | 'system';
  readonly actorId: string;
  readonly sourceEventId: string;
  /** The consumer's registered system actor id (OD-W7-22 A: the recording mechanism). */
  readonly recordedBy: string;
}

export interface RequestLinkRecord extends ProjectionProvenance {
  readonly serviceRequestId: string;
  readonly propertyId: string;
  /**
   * The request's creator (`SERVICE_REQUESTED.requester_user_id`), a pseudonymous person reference
   * kept only so the read returns an entry to its creator alone (OD-W7-09 placeholder C; plan
   * D-2, D-10; its fate on account erasure is G-HOME-008-2).
   */
  readonly requesterUserId: string;
  readonly requestedAt: Date;
}

export interface HistoryEntryRecord extends ProjectionProvenance {
  readonly workOrderId: string;
  readonly serviceRequestId: string;
  readonly technicianCompletionId: string;
  readonly completedAt: Date;
}

export interface FindingRecord extends ProjectionProvenance {
  readonly findingId: string;
  readonly workOrderId: string;
  readonly observedAt: Date;
  readonly supersedesFindingId: string | null;
}

export interface InstalledPartRecord extends ProjectionProvenance {
  readonly installedPartId: string;
  readonly workOrderId: string;
  readonly workTaskId: string | null;
  readonly quantity: number;
  readonly installedAt: Date;
  readonly supersedesInstalledPartId: string | null;
}

export interface OutcomeRecord extends ProjectionProvenance {
  readonly serviceOutcomeId: string;
  readonly workOrderId: string;
  readonly outcomeCode: string;
  readonly recordedAt: Date;
  readonly supersedesOutcomeId: string | null;
}

export type ProjectionWrite = 'inserted' | 'duplicate';

/** The technician records carry this source type (the finding's own; parts and completion are technician-only). */
export const TECHNICIAN_CONFIRMED = 'TECHNICIAN_CONFIRMED';

type Value = string | number | Date | null;

interface Spec {
  readonly kind: string;
  readonly table: string;
  readonly key: string;
  /** Column -> value, the key first; compared on a duplicate (recorded_at and the event id excluded). */
  readonly columns: readonly (readonly [string, Value])[];
  /** Columns stored but not compared: the event id and the recording consumer. */
  readonly extra: readonly (readonly [string, Value])[];
}

function same(stored: unknown, delivered: Value): boolean {
  if (delivered instanceof Date) {
    return stored instanceof Date && stored.getTime() === delivered.getTime();
  }
  return stored === delivered;
}

async function insertOnce(tx: Transaction, spec: Spec): Promise<ProjectionWrite> {
  assertTransaction(tx, `service history ${spec.kind}`);
  const all = [...spec.columns, ...spec.extra];
  const names = all.map(([name]) => name);
  const placeholders = all.map((_, index) => `$${String(index + 1)}`);
  const inserted = await write(
    tx,
    `INSERT INTO home.${spec.table} (${names.join(', ')}) VALUES (${placeholders.join(', ')}) ON CONFLICT (${spec.key}) DO NOTHING RETURNING ${spec.key}`,
    all.map(([, value]) => value as QueryParam),
  );
  if (inserted.rows.length === 1) return 'inserted';
  const compared = spec.columns.map(([name]) => name);
  const key = spec.columns[0];
  if (key === undefined) throw new TypeError(`service history ${spec.kind}: no key`);
  const stored = await tx.query(
    `SELECT ${compared.join(', ')} FROM home.${spec.table} WHERE ${spec.key} = $1`,
    [key[1]],
  );
  const row = stored.rows[0];
  if (row === undefined || !spec.columns.every(([name, value]) => same(row[name], value))) {
    throw new TypeError(
      `service history: a delivered ${spec.kind} differs from the stored ${spec.kind} ${String(key[1])}`,
    );
  }
  return 'duplicate';
}

const provenanceColumns = (record: ProjectionProvenance) =>
  [
    ['actor_type', record.actorType],
    ['actor_id', record.actorId],
  ] as const;

const extraColumns = (record: ProjectionProvenance) =>
  [
    ['source_event_id', record.sourceEventId],
    ['recorded_by', record.recordedBy],
  ] as const;

export const serviceHistoryProjection = Object.freeze({
  recordRequestLink(tx: Transaction, record: RequestLinkRecord): Promise<ProjectionWrite> {
    return insertOnce(tx, {
      kind: 'request link',
      table: 'service_request_links',
      key: 'service_request_id',
      columns: [
        ['service_request_id', record.serviceRequestId],
        ['property_id', record.propertyId],
        ['requester_user_id', record.requesterUserId],
        ['requested_at', record.requestedAt],
        ...provenanceColumns(record),
      ],
      extra: extraColumns(record),
    });
  },

  recordEntry(tx: Transaction, record: HistoryEntryRecord): Promise<ProjectionWrite> {
    return insertOnce(tx, {
      kind: 'completed work order',
      table: 'service_history_entries',
      key: 'work_order_id',
      columns: [
        ['work_order_id', record.workOrderId],
        ['service_request_id', record.serviceRequestId],
        ['technician_completion_id', record.technicianCompletionId],
        ['completed_at', record.completedAt],
        ['source_type', TECHNICIAN_CONFIRMED],
        ...provenanceColumns(record),
      ],
      extra: extraColumns(record),
    });
  },

  recordFinding(tx: Transaction, record: FindingRecord): Promise<ProjectionWrite> {
    return insertOnce(tx, {
      kind: 'finding',
      table: 'service_history_findings',
      key: 'finding_id',
      columns: [
        ['finding_id', record.findingId],
        ['work_order_id', record.workOrderId],
        ['observed_at', record.observedAt],
        ['supersedes_finding_id', record.supersedesFindingId],
        ['source_type', TECHNICIAN_CONFIRMED],
        ...provenanceColumns(record),
      ],
      extra: extraColumns(record),
    });
  },

  recordInstalledPart(tx: Transaction, record: InstalledPartRecord): Promise<ProjectionWrite> {
    return insertOnce(tx, {
      kind: 'installed part',
      table: 'installed_part_projections',
      key: 'installed_part_id',
      columns: [
        ['installed_part_id', record.installedPartId],
        ['work_order_id', record.workOrderId],
        ['work_task_id', record.workTaskId],
        ['quantity', record.quantity],
        ['installed_at', record.installedAt],
        ['supersedes_installed_part_id', record.supersedesInstalledPartId],
        ['source_type', TECHNICIAN_CONFIRMED],
        ...provenanceColumns(record),
      ],
      extra: extraColumns(record),
    });
  },

  recordOutcome(tx: Transaction, record: OutcomeRecord): Promise<ProjectionWrite> {
    return insertOnce(tx, {
      kind: 'outcome',
      table: 'service_history_outcomes',
      key: 'service_outcome_id',
      columns: [
        ['service_outcome_id', record.serviceOutcomeId],
        ['work_order_id', record.workOrderId],
        ['outcome_code', record.outcomeCode],
        ['recorded_at_source', record.recordedAt],
        ['supersedes_outcome_id', record.supersedesOutcomeId],
        ...provenanceColumns(record),
      ],
      extra: extraColumns(record),
    });
  },
});

// reads (the queries) -------------------------------------------------------------------------------

export interface EntryRow extends QueryRow {
  readonly work_order_id: string;
  readonly service_request_id: string;
  readonly completed_at: Date;
  readonly source_type: string;
}

export interface FindingRow extends QueryRow {
  readonly finding_id: string;
  readonly work_order_id: string;
  readonly observed_at: Date;
  readonly supersedes_finding_id: string | null;
  readonly source_type: string;
}

export interface PartRow extends QueryRow {
  readonly installed_part_id: string;
  readonly work_order_id: string;
  readonly work_task_id: string | null;
  readonly quantity: number;
  readonly installed_at: Date;
  readonly supersedes_installed_part_id: string | null;
  readonly source_type: string;
}

export interface OutcomeRow extends QueryRow {
  readonly service_outcome_id: string;
  readonly work_order_id: string;
  readonly outcome_code: string;
  readonly recorded_at_source: Date;
  readonly supersedes_outcome_id: string | null;
}

/** The keyset position of a page: the last entry of the previous page. */
export interface EntryCursor {
  readonly completedAt: Date;
  readonly workOrderId: string;
}

/** The property's status, or `undefined` for an unknown property; no lock (D-16). */
export async function propertyStatusOf(
  tx: Transaction,
  propertyId: string,
): Promise<string | undefined> {
  const found = await tx.query<{ status: string }>(
    'SELECT status FROM home.properties WHERE id = $1',
    [propertyId],
  );
  return found.rows[0]?.status;
}

/**
 * The position of an entry of this property visible to `requesterUserId`, for a cursor naming it;
 * `undefined` otherwise (an entry of another property or another requester is not a position).
 */
export async function entryCursorOf(
  tx: Transaction,
  propertyId: string,
  requesterUserId: string,
  workOrderId: string,
): Promise<EntryCursor | undefined> {
  const found = await tx.query<{ completed_at: Date; work_order_id: string }>(
    `SELECT e.completed_at, e.work_order_id FROM home.service_history_entries e
     JOIN home.service_request_links l ON l.service_request_id = e.service_request_id
     WHERE l.property_id = $1 AND l.requester_user_id = $2 AND e.work_order_id = $3`,
    [propertyId, requesterUserId, workOrderId],
  );
  const row = found.rows[0];
  return row === undefined
    ? undefined
    : { completedAt: row.completed_at, workOrderId: row.work_order_id };
}

/**
 * Completed entries of a property whose linked request `requesterUserId` created (OD-W7-09
 * placeholder C, in the query: an entry without a request link, or of another requester, is never
 * returned), newest first, after `cursor`; at most `limit` rows.
 */
export async function listEntries(
  tx: Transaction,
  propertyId: string,
  requesterUserId: string,
  cursor: EntryCursor | undefined,
  limit: number,
): Promise<readonly EntryRow[]> {
  const base = `SELECT e.work_order_id, e.service_request_id, e.completed_at, e.source_type
     FROM home.service_history_entries e
     JOIN home.service_request_links l ON l.service_request_id = e.service_request_id
     WHERE l.property_id = $1 AND l.requester_user_id = $2`;
  const order = 'ORDER BY e.completed_at DESC, e.work_order_id DESC';
  const found =
    cursor === undefined
      ? await tx.query<EntryRow>(`${base} ${order} LIMIT $3`, [propertyId, requesterUserId, limit])
      : await tx.query<EntryRow>(
          `${base} AND (e.completed_at, e.work_order_id) < ($3, $4) ${order} LIMIT $5`,
          [propertyId, requesterUserId, cursor.completedAt, cursor.workOrderId, limit],
        );
  return found.rows;
}

export interface EntryChildren {
  readonly findings: readonly FindingRow[];
  readonly parts: readonly PartRow[];
  readonly outcomes: readonly OutcomeRow[];
}

/** The findings, parts and outcomes of the given work orders, oldest first. */
export async function listChildren(
  tx: Transaction,
  workOrderIds: readonly string[],
): Promise<EntryChildren> {
  if (workOrderIds.length === 0) return { findings: [], parts: [], outcomes: [] };
  const ids = [...workOrderIds];
  const findings = await tx.query<FindingRow>(
    `SELECT finding_id, work_order_id, observed_at, supersedes_finding_id, source_type
     FROM home.service_history_findings WHERE work_order_id = ANY($1::uuid[])
     ORDER BY observed_at, finding_id`,
    [ids],
  );
  const parts = await tx.query<PartRow>(
    `SELECT installed_part_id, work_order_id, work_task_id, quantity, installed_at,
            supersedes_installed_part_id, source_type
     FROM home.installed_part_projections WHERE work_order_id = ANY($1::uuid[])
     ORDER BY installed_at, installed_part_id`,
    [ids],
  );
  const outcomes = await tx.query<OutcomeRow>(
    `SELECT service_outcome_id, work_order_id, outcome_code, recorded_at_source, supersedes_outcome_id
     FROM home.service_history_outcomes WHERE work_order_id = ANY($1::uuid[])
     ORDER BY recorded_at_source, service_outcome_id`,
    [ids],
  );
  return { findings: findings.rows, parts: parts.rows, outcomes: outcomes.rows };
}

/**
 * FIX-SVC-008 D-6: the property a request is linked to, or `undefined` when the link has not
 * arrived. Read by the equipment-fact consumer as a cross-check that can only refuse a fact (the
 * subject is Home's own equipment row); never by a command (`ARCH_PROJECTION_IMPORT`).
 */
export async function linkedPropertyOf(
  tx: Transaction,
  serviceRequestId: string,
): Promise<string | undefined> {
  assertTransaction(tx, 'linkedPropertyOf');
  const { rows } = await tx.query<{ property_id: string }>(
    'SELECT property_id FROM home.service_request_links WHERE service_request_id = $1',
    [serviceRequestId],
  );
  return rows[0]?.property_id;
}
