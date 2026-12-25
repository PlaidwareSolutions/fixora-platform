import type { EventEnvelope } from '@fixora/event-types';
import { recordAuditEvent } from '@fixora/platform-audit';
import { randomUUID } from 'node:crypto';
import type { Transaction } from '@fixora/platform-database';
import { SYSTEM_ACTORS, type SystemActorRegistry, systemActorId } from '@fixora/platform-events';
import { type EventConsumer, defineEventConsumer, fileAround } from '@fixora/platform-idempotency';
import type { PrivacyExportStorage } from '@fixora/platform-storage';
import { isRecord } from '@fixora/shared-types';

import { isUuid } from '../../domain/value-objects/checks.js';

/**
 * The Diagnosis & AI consumer of `PRIVACY_EXPORT_REQUESTED` (FIX-ID-006 Part C; plan C2, C10; founder round
 * 15): builds the requester's own diagnosis-ai section from this domain's own tables and writes it as a
 * private object `exports/privacy/<export-id>/diagnosis-ai.json` through the storage port. The event
 * carries identifiers only; the section holds the requester's own records (their cases and a list of their media assets), never another
 * person's, never media bytes or links. Idempotent: a retry rewrites nothing that already exists.
 * The identity assembly job later collects the object; nothing here reads or writes another domain's
 * table.
 * G-PROD-004-1: the file is written with no transaction open. The rows are read in a short transaction,
 * and the transaction that records the event asks again whether the export is still open: a person
 * erased in between gets no section, and the file is removed at once.
 */
export const PRIVACY_EXPORT_CONSUMER = 'diagnosis-ai.privacy-export';
export const PRIVACY_EXPORT_REQUESTED_EVENT_TYPE =
  'fixora.customer_identity.privacy_export_requested';
export const PRIVACY_EXPORT_SECTION_FILE = 'diagnosis-ai.json';

export interface PrivacyExportSectionDeps {
  readonly storage: PrivacyExportStorage;
  /** An engineering bound on one storage call, not a business value. */
  readonly storageTimeoutMs: number;
  /**
   * Customer & Identity's answer, read in the given transaction and held until it ends: `open` while
   * the export takes sections, `ready` once its bundle is stored, `closed` when it failed, expired or
   * its person is erased (G-PROD-004-1). `closed` is final.
   */
  readonly exportState: (tx: Transaction, exportId: string) => Promise<'open' | 'ready' | 'closed'>;
  /** Test-only: a registry replacing `SYSTEM_ACTORS`. */
  readonly registry?: SystemActorRegistry;
}

async function buildSection(tx: Transaction, userId: string): Promise<Uint8Array> {
  const cases = await tx.query<{
    id: string;
    property_id: string;
    status: string;
    created_at: Date;
    status_changed_at: Date;
  }>(
    'SELECT id, property_id, status, created_at, status_changed_at FROM diagnosis.diagnostic_cases WHERE user_id = $1 ORDER BY created_at, id',
    [userId],
  );
  // a media list only: ids, type, size and state; never an object key, a link or the bytes
  const media = await tx.query<{
    id: string;
    case_id: string;
    content_type: string;
    size_bytes: string | number;
    processing_status: string;
    deletion_status: string;
    created_at: Date;
  }>(
    `SELECT m.id, m.owner_entity_id AS case_id, m.content_type, m.size_bytes, m.processing_status,
            m.deletion_status, m.created_at
       FROM diagnosis.media_assets m
       JOIN diagnosis.diagnostic_cases c ON c.id = m.owner_entity_id
      WHERE c.user_id = $1 ORDER BY m.created_at, m.id`,
    [userId],
  );
  return new TextEncoder().encode(
    JSON.stringify(
      {
        section: 'diagnosis-ai',
        user_id: userId,
        cases: cases.rows.map((row) => ({
          diagnostic_case_id: row.id,
          property_id: row.property_id,
          status: row.status,
          created_at: row.created_at.toISOString(),
          status_changed_at: row.status_changed_at.toISOString(),
        })),
        media: media.rows.map((row) => ({
          media_asset_id: row.id,
          diagnostic_case_id: row.case_id,
          content_type: row.content_type,
          size_bytes: Number(row.size_bytes),
          processing_status: row.processing_status,
          deletion_status: row.deletion_status,
          created_at: row.created_at.toISOString(),
        })),
      },
      null,
      2,
    ),
  );
}

function payloadOf(event: EventEnvelope): { readonly exportId: string; readonly userId: string } {
  const payload: unknown = event.payload;
  if (
    !isRecord(payload) ||
    typeof payload.export_id !== 'string' ||
    typeof payload.user_id !== 'string' ||
    !isUuid(payload.export_id.toLowerCase()) ||
    !isUuid(payload.user_id.toLowerCase())
  ) {
    throw new TypeError(`${PRIVACY_EXPORT_CONSUMER}: the payload is invalid`);
  }
  return { exportId: payload.export_id.toLowerCase(), userId: payload.user_id.toLowerCase() };
}

export function createPrivacyExportConsumer(deps: PrivacyExportSectionDeps): EventConsumer {
  const registry = deps.registry ?? SYSTEM_ACTORS;
  const actor = { type: 'system' as const, id: systemActorId(PRIVACY_EXPORT_CONSUMER, registry) };
  const storageCall = () => ({
    correlationId: randomUUID(),
    cancellation: AbortSignal.timeout(deps.storageTimeoutMs),
  });
  return defineEventConsumer({
    name: PRIVACY_EXPORT_CONSUMER,
    eventType: PRIVACY_EXPORT_REQUESTED_EVENT_TYPE,
    versions: [1],
    around: fileAround({
      consumer: PRIVACY_EXPORT_CONSUMER,
      async read(tx, event) {
        const { exportId, userId } = payloadOf(event);
        if ((await deps.exportState(tx, exportId)) !== 'open') return undefined;
        return buildSection(tx, userId);
      },
      write: (bytes, event) =>
        deps.storage.write(
          payloadOf(event).exportId,
          PRIVACY_EXPORT_SECTION_FILE,
          { bytes, contentType: 'application/json' },
          storageCall(),
        ),
      wanted: async (tx, event) =>
        (await deps.exportState(tx, payloadOf(event).exportId)) !== 'closed',
      remove: (event) =>
        deps.storage.remove(payloadOf(event).exportId, PRIVACY_EXPORT_SECTION_FILE, storageCall()),
    }),
    async handle(tx, event: EventEnvelope) {
      const { exportId } = payloadOf(event);
      // asked again here: `ready` holds this section already, so its row is still recorded
      if ((await deps.exportState(tx, exportId)) === 'closed') return 'skipped';
      await recordAuditEvent(
        tx,
        {
          actor,
          action: 'diagnosis.privacy_export.section_written',
          resource: { type: 'export_request', id: exportId },
          after: { section: 'diagnosis-ai' },
        },
        deps.registry === undefined ? {} : { registry: deps.registry },
      );
      return 'applied';
    },
  });
}
