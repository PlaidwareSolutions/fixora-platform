import type { EventEnvelope } from '@fixora/event-types';
import { recordAuditEvent } from '@fixora/platform-audit';
import { randomUUID } from 'node:crypto';
import type { Transaction } from '@fixora/platform-database';
import { SYSTEM_ACTORS, type SystemActorRegistry, systemActorId } from '@fixora/platform-events';
import { type EventConsumer, defineEventConsumer } from '@fixora/platform-idempotency';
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
 */
export const PRIVACY_EXPORT_CONSUMER = 'diagnosis-ai.privacy-export';
export const PRIVACY_EXPORT_REQUESTED_EVENT_TYPE =
  'fixora.customer_identity.privacy_export_requested';
export const PRIVACY_EXPORT_SECTION_FILE = 'diagnosis-ai.json';

export interface PrivacyExportSectionDeps {
  readonly storage: PrivacyExportStorage;
  /** An engineering bound on one storage call, not a business value. */
  readonly storageTimeoutMs: number;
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

export function createPrivacyExportConsumer(deps: PrivacyExportSectionDeps): EventConsumer {
  const registry = deps.registry ?? SYSTEM_ACTORS;
  const actor = { type: 'system' as const, id: systemActorId(PRIVACY_EXPORT_CONSUMER, registry) };
  return defineEventConsumer({
    name: PRIVACY_EXPORT_CONSUMER,
    eventType: PRIVACY_EXPORT_REQUESTED_EVENT_TYPE,
    versions: [1],
    async handle(tx, event: EventEnvelope) {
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
      const exportId = payload.export_id.toLowerCase();
      const bytes = await buildSection(tx, payload.user_id.toLowerCase());
      await deps.storage.write(
        exportId,
        PRIVACY_EXPORT_SECTION_FILE,
        { bytes, contentType: 'application/json' },
        { correlationId: randomUUID(), cancellation: AbortSignal.timeout(deps.storageTimeoutMs) },
      );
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
