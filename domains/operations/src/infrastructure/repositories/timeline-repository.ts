import type { QueryRow, Transaction } from '@fixora/platform-database';

import type {
  TimelineEntry,
  TimelineEntryInput,
  TimelineRepository,
} from '../../domain/aggregates/model.js';
import { assertThat, isCode, isDate, isUuid } from '../../domain/value-objects/checks.js';
import { assertTransaction, write } from './sql.js';

/**
 * The unified timeline projection (FIX-OPS-004 Part A2, plan D-15, D-17; OD-W8-18 C). Append only:
 * the schema refuses UPDATE, DELETE and TRUNCATE. An entry is unique by (event, subject), so a
 * redelivery or a rebuild from the outbox writes nothing new. Identifiers, a type, a producer and
 * times only. A read never decides anything (invariant 4).
 */

const EVENT_TYPE = /^fixora\.[a-z_]+\.[a-z_]+$/;
const PRODUCER = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const COLUMNS =
  'id, event_id, event_type, event_version, producer, subject_type, subject_id, occurred_at, recorded_at';

interface EntryRow extends QueryRow {
  readonly id: string;
  readonly event_id: string;
  readonly event_type: string;
  readonly event_version: number;
  readonly producer: string;
  readonly subject_type: string;
  readonly subject_id: string;
  readonly occurred_at: Date;
  readonly recorded_at: Date;
}

const toEntry = (row: EntryRow): TimelineEntry =>
  Object.freeze({
    id: row.id,
    eventId: row.event_id,
    eventType: row.event_type,
    eventVersion: row.event_version,
    producer: row.producer,
    subjectType: row.subject_type,
    subjectId: row.subject_id,
    occurredAt: row.occurred_at,
    recordedAt: row.recorded_at,
  });

function assertEntry(operation: string, entry: TimelineEntryInput): void {
  assertThat(isUuid(entry.eventId), operation, 'eventId', 'a lowercase uuid');
  assertThat(
    typeof entry.eventType === 'string' &&
      entry.eventType.length <= 128 &&
      EVENT_TYPE.test(entry.eventType),
    operation,
    'eventType',
    'a machine event type',
  );
  assertThat(
    Number.isSafeInteger(entry.eventVersion) && entry.eventVersion >= 1,
    operation,
    'eventVersion',
    'a positive integer',
  );
  assertThat(
    typeof entry.producer === 'string' &&
      entry.producer.length <= 64 &&
      PRODUCER.test(entry.producer),
    operation,
    'producer',
    'a domain key',
  );
  assertThat(isCode(entry.subjectType), operation, 'subjectType', 'an upper-case code');
  assertThat(isUuid(entry.subjectId), operation, 'subjectId', 'a lowercase uuid');
  assertThat(isDate(entry.occurredAt), operation, 'occurredAt', 'a valid Date');
}

export function createTimelineRepository(): TimelineRepository {
  return Object.freeze<TimelineRepository>({
    async recordEntries(tx: Transaction, entries) {
      const operation = 'recordEntries';
      assertTransaction(tx, operation);
      assertThat(Array.isArray(entries), operation, 'entries', 'an array');
      let written = 0;
      for (const entry of entries) {
        assertEntry(operation, entry);
        const { rowCount } = await write(
          tx,
          `INSERT INTO operations.timeline_entries (event_id, event_type, event_version, producer,
             subject_type, subject_id, occurred_at) VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT ON CONSTRAINT timeline_entries_event_subject_key DO NOTHING`,
          [
            entry.eventId,
            entry.eventType,
            entry.eventVersion,
            entry.producer,
            entry.subjectType,
            entry.subjectId,
            entry.occurredAt,
          ],
        );
        written += rowCount;
      }
      return written;
    },

    async listForSubject(tx: Transaction, subjectType, subjectId, options) {
      const operation = 'listForSubject';
      assertTransaction(tx, operation);
      assertThat(isCode(subjectType), operation, 'subjectType', 'an upper-case code');
      assertThat(isUuid(subjectId), operation, 'subjectId', 'a lowercase uuid');
      const { after, limit } = options;
      assertThat(after === undefined || isUuid(after), operation, 'after', 'a lowercase uuid');
      assertThat(
        Number.isSafeInteger(limit) && limit >= 1 && limit <= 100,
        operation,
        'limit',
        'an integer from 1 to 100',
      );
      // one more than the page, to know whether another follows; the cursor is an entry of this
      // subject (an id that names none yields an empty page)
      const { rows } = await tx.query<EntryRow>(
        after === undefined
          ? `SELECT ${COLUMNS} FROM operations.timeline_entries
             WHERE subject_type = $1 AND subject_id = $2
             ORDER BY occurred_at, id LIMIT $3`
          : `SELECT ${COLUMNS} FROM operations.timeline_entries e
             WHERE e.subject_type = $1 AND e.subject_id = $2
               AND (e.occurred_at, e.id) > (
                 SELECT c.occurred_at, c.id FROM operations.timeline_entries c
                 WHERE c.id = $4 AND c.subject_type = $1 AND c.subject_id = $2)
             ORDER BY e.occurred_at, e.id LIMIT $3`,
        after === undefined
          ? [subjectType, subjectId, limit + 1]
          : [subjectType, subjectId, limit + 1, after],
      );
      const page = rows.slice(0, limit).map(toEntry);
      return Object.freeze({
        entries: Object.freeze(page),
        nextAfter: rows.length > limit ? (page.at(-1)?.id ?? null) : null,
      });
    },
  });
}

export const timelineRepository = createTimelineRepository();
