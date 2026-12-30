import type { Database } from '@fixora/platform-database';
import { isRecord } from '@fixora/shared-types';

import { isUuid } from '../../domain/value-objects/checks.js';

/**
 * FIX-COM-005 box 4: the photos and the parts recorded on one work order, for the staff member who proposes
 * to charge a kept hold for unfinished work (Commerce, through the composition root). A photo counts once it
 * is uploaded and while it is not deleted; a part counts unless a later record corrected it. No picture,
 * address, serial number, person or price leaves this read. It runs in a transaction of its own on the handle
 * it is given (ADR-0011 T2, P1); a failed read rejects and is never read as "no records" (S6).
 * Authorization is the caller's.
 */
export interface JobRecord {
  readonly kind: 'PHOTO' | 'MATERIAL';
  readonly id: string;
  readonly recordedAt: Date;
  /** The kind of the photo, or the technician's own words for the part. */
  readonly label: string;
}

export interface ServiceExecutionJobRecords {
  /** Oldest first. A work order nobody knows has none; an id that is not a lowercase uuid is a `TypeError`. */
  readonly recordsOfWorkOrder: (workOrderId: string) => Promise<readonly JobRecord[]>;
}

export function createServiceExecutionJobRecords(options: {
  readonly database: Database;
}): ServiceExecutionJobRecords {
  if (!isRecord(options) || !isRecord(options.database)) {
    throw new TypeError('createServiceExecutionJobRecords: database is required');
  }
  const { database } = options;
  return Object.freeze({
    recordsOfWorkOrder: async (workOrderId: string) => {
      if (!isUuid(workOrderId)) {
        throw new TypeError('recordsOfWorkOrder: workOrderId must be a lowercase uuid');
      }
      const { rows } = await database.transaction((tx) =>
        tx.query<{ kind: JobRecord['kind']; id: string; recorded_at: Date; label: string }>(
          `SELECT 'PHOTO' AS kind, id, uploaded_at AS recorded_at, evidence_kind AS label
             FROM service.completion_evidence
            WHERE work_order_id = $1 AND processing_status = 'UPLOADED'
              AND deletion_status = 'ACTIVE' AND uploaded_at IS NOT NULL
           UNION ALL
           SELECT 'MATERIAL', part.id, part.installed_at, part.description
             FROM service.installed_parts part
            WHERE part.work_order_id = $1 AND NOT EXISTS (
              SELECT 1 FROM service.installed_parts later
               WHERE later.supersedes_installed_part_id = part.id)
           ORDER BY recorded_at, id`,
          [workOrderId],
        ),
      );
      return Object.freeze(
        rows.map((row) =>
          Object.freeze({
            kind: row.kind,
            id: row.id,
            recordedAt: row.recorded_at,
            label: row.label,
          }),
        ),
      );
    },
  });
}
