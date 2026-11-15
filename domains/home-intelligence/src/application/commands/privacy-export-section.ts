import type { EventEnvelope } from '@fixora/event-types';
import { recordAuditEvent } from '@fixora/platform-audit';
import { randomUUID } from 'node:crypto';
import type { Transaction } from '@fixora/platform-database';
import { SYSTEM_ACTORS, type SystemActorRegistry, systemActorId } from '@fixora/platform-events';
import { type EventConsumer, defineEventConsumer } from '@fixora/platform-idempotency';
import type { PrivacyExportStorage } from '@fixora/platform-storage';
import { isRecord } from '@fixora/shared-types';

import { isUuid } from '../../domain/value-objects/identifiers.js';
import { assertTransaction } from '../../infrastructure/repositories/sql.js';

/**
 * The Home Intelligence consumer of `PRIVACY_EXPORT_REQUESTED` (FIX-ID-006 Part C; plan C2, C10; founder round
 * 15): builds the requester's own home-intelligence section from this domain's own tables and writes it as a
 * private object `exports/privacy/<export-id>/home-intelligence.json` through the storage port. The event
 * carries identifiers only; the section holds the requester's own records (the waitlist entries), never another
 * person's, never media bytes or links. Idempotent: a retry rewrites nothing that already exists.
 * The identity assembly job later collects the object; nothing here reads or writes another domain's
 * table.
 */
export const PRIVACY_EXPORT_CONSUMER = 'home-intelligence.privacy-export';
export const PRIVACY_EXPORT_REQUESTED_EVENT_TYPE =
  'fixora.customer_identity.privacy_export_requested';
export const PRIVACY_EXPORT_SECTION_FILE = 'home-intelligence.json';

export interface PrivacyExportSectionDeps {
  readonly storage: PrivacyExportStorage;
  /** An engineering bound on one storage call, not a business value. */
  readonly storageTimeoutMs: number;
  /** Test-only: a registry replacing `SYSTEM_ACTORS`. */
  readonly registry?: SystemActorRegistry;
}

async function buildSection(tx: Transaction, userId: string): Promise<Uint8Array> {
  assertTransaction(tx, 'privacy export section');
  const entries = await tx.query<{
    id: string;
    postal_code: string;
    market_id: string | null;
    created_at: Date;
  }>(
    'SELECT id, postal_code, market_id, created_at FROM home.waitlist_entries WHERE user_id = $1 ORDER BY created_at, id',
    [userId],
  );
  return new TextEncoder().encode(
    JSON.stringify(
      {
        section: 'home-intelligence',
        user_id: userId,
        waitlist_entries: entries.rows.map((row) => ({
          waitlist_entry_id: row.id,
          postal_code: row.postal_code,
          market_id: row.market_id,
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
          action: 'home.privacy_export.section_written',
          resource: { type: 'export_request', id: exportId },
          after: { section: 'home-intelligence' },
        },
        deps.registry === undefined ? {} : { registry: deps.registry },
      );
      return 'applied';
    },
  });
}
