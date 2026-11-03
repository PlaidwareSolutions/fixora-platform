/**
 * @fixora/platform-outbox/testing (FIX-EVT-002).
 *
 * A recording fake `Transaction` for unit tests of producers and of this package: it records every
 * statement and its parameters and answers with the rows it was given. Test-only by contract; the
 * shared lint preset refuses the import outside test files. No database, no I/O, except
 * `readOutboxEvents` (FIX-RISK-004), the read-back of a producer's integration suite, which a domain
 * cannot write itself because it names no `platform` table (`ARCH_DOMAIN_FOREIGN_SCHEMA_REFERENCE`).
 */
import type { EventEnvelope } from '@fixora/event-types';
import type {
  Database,
  QueryParam,
  QueryResult,
  QueryRow,
  Transaction,
} from '@fixora/platform-database';

export interface RecordedCall {
  readonly sql: string;
  readonly params: readonly QueryParam[] | undefined;
}

export interface RecordingTransactionOptions {
  /** The rows every query answers with; `[]` by default. */
  readonly rows?: readonly QueryRow[];
  /** The affected-row count every query reports; the row count by default. */
  readonly rowCount?: number;
  /** When set, every query rejects with this error instead of answering. */
  readonly failure?: Error;
}

export interface RecordingTransaction {
  readonly tx: Transaction;
  readonly calls: readonly RecordedCall[];
}

export function createRecordingTransaction(
  options: RecordingTransactionOptions = {},
): RecordingTransaction {
  const calls: RecordedCall[] = [];
  const rows = options.rows ?? [];
  const rowCount = options.rowCount ?? rows.length;
  const tx: Transaction = {
    query<Row extends QueryRow = QueryRow>(sql: string, params?: readonly QueryParam[]) {
      calls.push({ sql, params });
      if (options.failure !== undefined) return Promise.reject(options.failure);
      return Promise.resolve({ rows, rowCount } as unknown as QueryResult<Row>);
    },
  };
  return { tx, calls };
}

/** The serialised text of a JSON parameter built by `jsonParam`, for assertions. */
export function jsonParamText(param: QueryParam | undefined): string | undefined {
  return (param as unknown as { readonly text?: string } | null)?.text;
}

/** What the in-memory publisher received, in order. */
export interface MemoryEventPublisher {
  publish(envelope: EventEnvelope): Promise<void>;
  readonly published: readonly EventEnvelope[];
  /** The next `publish` calls reject with these errors, in order, before recording anything. */
  failNext(...errors: readonly Error[]): void;
}

/** An `EventPublisher` that records envelopes and fails on request; no queue, no I/O. */
export function createMemoryEventPublisher(): MemoryEventPublisher {
  const published: EventEnvelope[] = [];
  const failures: Error[] = [];
  return {
    published,
    failNext(...errors) {
      failures.push(...errors);
    },
    publish(envelope) {
      const failure = failures.shift();
      if (failure !== undefined) return Promise.reject(failure);
      published.push(envelope);
      return Promise.resolve();
    },
  };
}

/** One stored outbox row, as `readOutboxEvents` returns it. */
export interface OutboxEventRow extends QueryRow {
  readonly id: string;
  readonly event_type: string;
  readonly event_version: number;
  readonly aggregate_type: string;
  readonly aggregate_id: string;
  readonly payload_json: unknown;
  readonly metadata_json: unknown;
  readonly occurred_at: Date;
  readonly recorded_at: Date;
  readonly published_at: Date | null;
  readonly correlation_id: string;
  readonly causation_id: string | null;
  readonly market_id: string | null;
  readonly actor_type: string;
  readonly actor_id: string;
}

const SELECT_OUTBOX_EVENTS_BY_AGGREGATE_SQL =
  'SELECT id, event_type, event_version, aggregate_type, aggregate_id, payload_json, metadata_json, occurred_at, recorded_at, published_at, correlation_id, causation_id, market_id, actor_type, actor_id FROM platform.outbox_events WHERE aggregate_id = $1 ORDER BY recorded_at, id';

/**
 * Every outbox row of one aggregate, oldest first, read in its own transaction on the given handle
 * (FIX-RISK-004: a producer's integration suite asserts its rows through the platform package, as
 * `readAuditEvents` of `@fixora/platform-audit/testing` does for audit rows). Test-only.
 */
export async function readOutboxEvents(
  database: Pick<Database, 'transaction'>,
  filter: { readonly aggregateId: string },
): Promise<readonly OutboxEventRow[]> {
  if (typeof filter.aggregateId !== 'string' || filter.aggregateId === '') {
    throw new TypeError('readOutboxEvents: filter.aggregateId must be a non-empty string');
  }
  const result = await database.transaction((tx) =>
    tx.query<OutboxEventRow>(SELECT_OUTBOX_EVENTS_BY_AGGREGATE_SQL, [filter.aggregateId]),
  );
  return Object.freeze(result.rows.map((row) => Object.freeze({ ...row })));
}
