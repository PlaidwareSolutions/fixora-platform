import type { QueryRow, Transaction } from '@fixora/platform-database';

import { assertTransaction, assertUuid, write } from './sql.js';

/**
 * The records of migration `0051` (FIX-ID-006 Part C; version provisional): the privacy-export
 * requests. Domain-private. It opens no transaction, logs nothing, binds every value and names only
 * `identity.*` tables (T1). The database guard is the backstop of the state moves.
 */

export const EXPORT_REQUEST_STATES = Object.freeze([
  'REQUESTED',
  'PREPARING',
  'READY',
  'FAILED',
  'EXPIRED',
] as const);
export type ExportRequestState = (typeof EXPORT_REQUEST_STATES)[number];

/** What a contributing domain is told about an export (`sectionState`). */
export type ExportSectionState = 'open' | 'ready' | 'closed';

export interface ExportRequest {
  readonly id: string;
  readonly userId: string;
  readonly state: ExportRequestState;
  readonly requestedAt: Date;
  readonly readyAt: Date | null;
  readonly failedAt: Date | null;
  readonly expiredAt: Date | null;
  readonly objectsDeletedAt: Date | null;
  readonly bundleBytes: number | null;
  readonly version: number;
}

interface Row extends QueryRow {
  readonly id: string;
  readonly user_id: string;
  readonly state: ExportRequestState;
  readonly requested_at: Date;
  readonly ready_at: Date | null;
  readonly failed_at: Date | null;
  readonly expired_at: Date | null;
  readonly objects_deleted_at: Date | null;
  readonly bundle_bytes: string | number | null;
  readonly version: number;
}

const COLUMNS =
  'id, user_id, state, requested_at, ready_at, failed_at, expired_at, objects_deleted_at, bundle_bytes, version';

const toRequest = (row: Row): ExportRequest =>
  Object.freeze({
    id: row.id,
    userId: row.user_id,
    state: row.state,
    requestedAt: row.requested_at,
    readyAt: row.ready_at,
    failedAt: row.failed_at,
    expiredAt: row.expired_at,
    objectsDeletedAt: row.objects_deleted_at,
    bundleBytes: row.bundle_bytes === null ? null : Number(row.bundle_bytes),
    version: row.version,
  });

const first = (rows: readonly Row[]): ExportRequest | undefined => {
  const row = rows[0];
  return row === undefined ? undefined : toRequest(row);
};

const OPEN = "state IN ('REQUESTED', 'PREPARING')";

export const exportRequestRepository = Object.freeze({
  /** Records the user's request, or returns the open one (a repeat). */
  async record(
    tx: Transaction,
    input: { readonly userId: string; readonly requestedAt: Date },
  ): Promise<{ readonly request: ExportRequest; readonly created: boolean }> {
    assertTransaction(tx, 'ExportRequestRepository.record');
    assertUuid(input.userId, 'ExportRequestRepository.record', 'userId');
    const inserted = await write<Row>(
      tx,
      `INSERT INTO identity.export_requests (user_id, requested_at) VALUES ($1, $2)
       ON CONFLICT (user_id) WHERE ${OPEN} DO NOTHING RETURNING ${COLUMNS}`,
      [input.userId, input.requestedAt.toISOString()],
    );
    const created = first(inserted.rows);
    if (created !== undefined) return Object.freeze({ request: created, created: true });
    const open = await tx.query<Row>(
      `SELECT ${COLUMNS} FROM identity.export_requests WHERE user_id = $1 AND ${OPEN}`,
      [input.userId],
    );
    const request = first(open.rows);
    if (request === undefined) throw new Error('record: no open export request after a conflict');
    return Object.freeze({ request, created: false });
  },

  async findLatest(tx: Transaction, userId: string): Promise<ExportRequest | undefined> {
    assertTransaction(tx, 'ExportRequestRepository.findLatest');
    assertUuid(userId, 'ExportRequestRepository.findLatest', 'userId');
    const result = await tx.query<Row>(
      `SELECT ${COLUMNS} FROM identity.export_requests WHERE user_id = $1 ORDER BY requested_at DESC, id DESC LIMIT 1`,
      [userId],
    );
    return first(result.rows);
  },

  /** The user's most recent READY request: the one a download serves. */
  async findLatestReady(tx: Transaction, userId: string): Promise<ExportRequest | undefined> {
    assertTransaction(tx, 'ExportRequestRepository.findLatestReady');
    assertUuid(userId, 'ExportRequestRepository.findLatestReady', 'userId');
    const result = await tx.query<Row>(
      `SELECT ${COLUMNS} FROM identity.export_requests WHERE user_id = $1 AND state = 'READY' ORDER BY ready_at DESC, id DESC LIMIT 1`,
      [userId],
    );
    return first(result.rows);
  },

  async listForUser(tx: Transaction, userId: string): Promise<readonly ExportRequest[]> {
    assertTransaction(tx, 'ExportRequestRepository.listForUser');
    assertUuid(userId, 'ExportRequestRepository.listForUser', 'userId');
    const result = await tx.query<Row>(
      `SELECT ${COLUMNS} FROM identity.export_requests WHERE user_id = $1 ORDER BY requested_at, id`,
      [userId],
    );
    return Object.freeze(result.rows.map(toRequest));
  },

  async find(tx: Transaction, id: string, lock = false): Promise<ExportRequest | undefined> {
    assertTransaction(tx, 'ExportRequestRepository.find');
    const result = await tx.query<Row>(
      `SELECT ${COLUMNS} FROM identity.export_requests WHERE id = $1${lock ? ' FOR UPDATE' : ''}`,
      [id],
    );
    return first(result.rows);
  },

  /**
   * Whether a contributing domain may write its section (G-PROD-004-1): `open` while the export is being
   * collected, `ready` once the bundle holds every section, `closed` when it failed, expired, does not
   * exist or its person is erased. The row is locked `FOR SHARE` until the caller's transaction ends: an
   * erasure fails the person's open requests (`failOpenForUser`), so it waits for a section being marked,
   * and a section marked after it sees `closed`.
   */
  async sectionState(tx: Transaction, id: string): Promise<ExportSectionState> {
    assertTransaction(tx, 'ExportRequestRepository.sectionState');
    assertUuid(id, 'ExportRequestRepository.sectionState', 'id');
    const result = await tx.query<QueryRow & { state: ExportRequestState; erased_at: Date | null }>(
      `SELECT r.state, u.erased_at FROM identity.export_requests r
         JOIN identity.users u ON u.id = r.user_id WHERE r.id = $1 FOR SHARE OF r`,
      [id],
    );
    const row = result.rows[0];
    // no row at all reads as closed too
    if (row?.erased_at !== null) return 'closed';
    if (row.state === 'READY') return 'ready';
    return row.state === 'REQUESTED' || row.state === 'PREPARING' ? 'open' : 'closed';
  },

  /** Open requests, oldest first, for the preparation job (not locked). */
  async listOpen(tx: Transaction, limit: number): Promise<readonly string[]> {
    assertTransaction(tx, 'ExportRequestRepository.listOpen');
    const result = await tx.query<QueryRow & { id: string }>(
      `SELECT id FROM identity.export_requests WHERE ${OPEN} ORDER BY requested_at, id LIMIT $1`,
      [limit],
    );
    return Object.freeze(result.rows.map((row) => row.id));
  },

  async markPreparing(tx: Transaction, id: string): Promise<ExportRequest | undefined> {
    assertTransaction(tx, 'ExportRequestRepository.markPreparing');
    const result = await write<Row>(
      tx,
      `UPDATE identity.export_requests SET state = 'PREPARING', version = version + 1, updated_at = now()
        WHERE id = $1 AND state = 'REQUESTED' RETURNING ${COLUMNS}`,
      [id],
    );
    return first(result.rows);
  },

  async markReady(
    tx: Transaction,
    input: { readonly id: string; readonly readyAt: Date; readonly bundleBytes: number },
  ): Promise<ExportRequest | undefined> {
    assertTransaction(tx, 'ExportRequestRepository.markReady');
    const result = await write<Row>(
      tx,
      `UPDATE identity.export_requests
          SET state = 'READY', ready_at = $2, bundle_bytes = $3, version = version + 1, updated_at = now()
        WHERE id = $1 AND state = 'PREPARING' RETURNING ${COLUMNS}`,
      [input.id, input.readyAt.toISOString(), input.bundleBytes],
    );
    return first(result.rows);
  },

  async markFailed(
    tx: Transaction,
    input: { readonly id: string; readonly failedAt: Date },
  ): Promise<ExportRequest | undefined> {
    assertTransaction(tx, 'ExportRequestRepository.markFailed');
    const result = await write<Row>(
      tx,
      `UPDATE identity.export_requests SET state = 'FAILED', failed_at = $2, version = version + 1, updated_at = now()
        WHERE id = $1 AND state IN ('REQUESTED', 'PREPARING') RETURNING ${COLUMNS}`,
      [input.id, input.failedAt.toISOString()],
    );
    return first(result.rows);
  },

  /** The retention class: READY requests whose ready_at is at or before the cutoff become EXPIRED. */
  async expireReady(
    tx: Transaction,
    input: { readonly cutoff: Date; readonly asOf: Date; readonly batchSize: number },
  ): Promise<number> {
    assertTransaction(tx, 'ExportRequestRepository.expireReady');
    const result = await write<QueryRow & { id: string }>(
      tx,
      `UPDATE identity.export_requests SET state = 'EXPIRED', expired_at = $2, version = version + 1, updated_at = now()
        WHERE id IN (
          SELECT id FROM identity.export_requests WHERE state = 'READY' AND ready_at <= $1
           ORDER BY ready_at, id LIMIT $3 FOR UPDATE SKIP LOCKED)
      RETURNING id`,
      [input.cutoff.toISOString(), input.asOf.toISOString(), input.batchSize],
    );
    return result.rows.length;
  },

  async oldestOverdueReady(tx: Transaction, cutoff: Date): Promise<Date | null> {
    assertTransaction(tx, 'ExportRequestRepository.oldestOverdueReady');
    const result = await tx.query<QueryRow & { ready_at: Date }>(
      "SELECT min(ready_at) AS ready_at FROM identity.export_requests WHERE state = 'READY' AND ready_at <= $1",
      [cutoff.toISOString()],
    );
    return result.rows[0]?.ready_at ?? null;
  },

  /**
   * Erasure dominates export (security review): marks every open request of the user FAILED, in the
   * erase transaction, so no assembly continues. READY requests stay (objects are removed by the cleanup
   * pass, which selects the requests of erased users in any state).
   */
  async failOpenForUser(
    tx: Transaction,
    input: { readonly userId: string; readonly at: Date },
  ): Promise<number> {
    assertTransaction(tx, 'ExportRequestRepository.failOpenForUser');
    assertUuid(input.userId, 'ExportRequestRepository.failOpenForUser', 'userId');
    const result = await write<QueryRow & { id: string }>(
      tx,
      `UPDATE identity.export_requests SET state = 'FAILED', failed_at = $2, version = version + 1, updated_at = now()
        WHERE user_id = $1 AND ${OPEN} RETURNING id`,
      [input.userId, input.at.toISOString()],
    );
    return result.rows.length;
  },

  /**
   * The requester's own Identity records for the export section (HIGH review): profile fields,
   * communication preferences, provider identity references (provider and subject) and, since FIX-ID-008,
   * contact addresses. Ids, settings, instants and the requester's own addresses; no other person's row.
   */
  async readSubjectRecords(tx: Transaction, userId: string) {
    assertTransaction(tx, 'ExportRequestRepository.readSubjectRecords');
    assertUuid(userId, 'ExportRequestRepository.readSubjectRecords', 'userId');
    const profile = await tx.query<QueryRow & { created_at: Date; updated_at: Date }>(
      'SELECT created_at, updated_at FROM identity.user_profiles WHERE user_id = $1',
      [userId],
    );
    const preferences = await tx.query<
      QueryRow & { channel: string; topic: string; enabled: boolean; updated_at: Date }
    >(
      'SELECT channel, topic, enabled, updated_at FROM identity.communication_preferences WHERE user_id = $1 ORDER BY channel, topic',
      [userId],
    );
    const references = await tx.query<
      QueryRow & { id: string; provider: string; subject: string; created_at: Date }
    >(
      'SELECT id, provider, subject, created_at FROM identity.auth_identity_references WHERE user_id = $1 ORDER BY created_at, id',
      [userId],
    );
    // FIX-ID-008 (plan D-9): the requester's own contact addresses, the address included (their data)
    const addresses = await tx.query<
      QueryRow & {
        channel: string;
        address: string;
        state: string;
        verified_at: Date | null;
        updated_at: Date;
      }
    >(
      'SELECT channel, address, state, verified_at, updated_at FROM identity.contact_addresses WHERE user_id = $1 ORDER BY channel',
      [userId],
    );
    return Object.freeze({
      profile: profile.rows[0] ?? null,
      preferences: Object.freeze(preferences.rows),
      references: Object.freeze(references.rows),
      contactAddresses: Object.freeze(addresses.rows),
    });
  },

  /**
   * Requests whose objects are not yet deleted and are no longer to be kept: EXPIRED or FAILED, or of an
   * erased user in any state (READY included). Requests never cleaned come first, so the re-sweep of
   * already cleaned ones can never fill a batch ahead of them; the re-sweep takes what is left. In each
   * group the one that was touched longest ago comes first: a visit that could not finish a request puts
   * it at the back (`moveToBack`), so requests that keep failing never hold up the others.
   */
  async listCleanup(
    tx: Transaction,
    input: { readonly limit: number; readonly resweepSince: Date },
  ): Promise<readonly string[]> {
    assertTransaction(tx, 'ExportRequestRepository.listCleanup');
    // not yet deleted, or deleted inside the re-sweep window (a late section write is caught: `remove` is idempotent)
    const result = await tx.query<QueryRow & { id: string }>(
      `SELECT id FROM identity.export_requests
        WHERE (objects_deleted_at IS NULL OR objects_deleted_at > $2)
          AND (state IN ('EXPIRED', 'FAILED')
               OR EXISTS (SELECT 1 FROM identity.users u WHERE u.id = export_requests.user_id AND u.erased_at IS NOT NULL))
        ORDER BY (objects_deleted_at IS NULL) DESC, updated_at, requested_at, id LIMIT $1`,
      [input.limit, input.resweepSince.toISOString()],
    );
    return Object.freeze(result.rows.map((row) => row.id));
  },

  /** Puts a visited request at the back of the clean-up queue; nothing else about it changes. */
  async moveToBack(tx: Transaction, id: string): Promise<void> {
    assertTransaction(tx, 'ExportRequestRepository.moveToBack');
    assertUuid(id, 'ExportRequestRepository.moveToBack', 'id');
    await write(tx, 'UPDATE identity.export_requests SET updated_at = now() WHERE id = $1', [id]);
  },

  async markObjectsDeleted(
    tx: Transaction,
    input: { readonly id: string; readonly at: Date },
  ): Promise<ExportRequest | undefined> {
    assertTransaction(tx, 'ExportRequestRepository.markObjectsDeleted');
    const result = await write<Row>(
      tx,
      `UPDATE identity.export_requests SET objects_deleted_at = $2, version = version + 1, updated_at = now()
        WHERE id = $1 AND objects_deleted_at IS NULL RETURNING ${COLUMNS}`,
      [input.id, input.at.toISOString()],
    );
    return first(result.rows);
  },
});
