/**
 * @fixora/platform-outbox/testing (FIX-EVT-002).
 *
 * A recording fake `Transaction` for unit tests of producers and of this package: it records every
 * statement and its parameters and answers with the rows it was given. Test-only by contract; the
 * shared lint preset refuses the import outside test files. No database, no I/O.
 */
import type { EventEnvelope } from '@fixora/event-types';
import type { QueryParam, QueryResult, QueryRow, Transaction } from '@fixora/platform-database';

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
