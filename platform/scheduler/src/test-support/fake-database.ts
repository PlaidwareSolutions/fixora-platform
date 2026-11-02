import type { Database, QueryResult, QueryRow, Transaction } from '@fixora/platform-database';

import {
  ACQUIRE_LEASE_SQL,
  FINISH_RUN_SQL,
  INSERT_JOB_ROW_SQL,
  READ_LAST_SUCCESS_SQL,
  READ_RUN_STATE_SQL,
} from '../run-state.js';

/** One row of the fake `platform.scheduled_jobs`, times in milliseconds of the fake clock. */
export interface FakeJobRow {
  job_name: string;
  lease_token: string | null;
  lease_expires_at: number | null;
  last_started_at: number | null;
  last_finished_at: number | null;
  last_succeeded_at: number | null;
  last_outcome: string | null;
  last_summary: unknown;
  last_correlation_id: string | null;
}

export interface FakeSchedulerDatabase extends Database {
  readonly rows: Map<string, FakeJobRow>;
  /** Every statement sent, in order. */
  readonly statements: string[];
  /** The next `count` transactions reject before running (a database outage). */
  failTransactions(count: number): void;
}

const date = (ms: number | null): Date | null => (ms === null ? null : new Date(ms));

/**
 * Test-only: an in-memory stand-in for the four run-state statements, on a clock the test controls
 * (fake timers move `Date.now`). Any other statement is refused, so a unit test proves the scheduler
 * sends only these.
 */
export function createFakeSchedulerDatabase(
  clock: () => number = () => Date.now(),
): FakeSchedulerDatabase {
  const rows = new Map<string, FakeJobRow>();
  const statements: string[] = [];
  let failing = 0;
  const result = <Row extends QueryRow>(list: Row[]): QueryResult<Row> => ({
    rows: list,
    rowCount: list.length,
  });
  const tx: Transaction = {
    query<Row extends QueryRow = QueryRow>(sql: string, params: readonly unknown[] = []) {
      statements.push(sql);
      const now = clock();
      const job = params[0] as string;
      const row = rows.get(job);
      if (sql === INSERT_JOB_ROW_SQL) {
        if (row === undefined) {
          rows.set(job, {
            job_name: job,
            lease_token: null,
            lease_expires_at: null,
            last_started_at: null,
            last_finished_at: null,
            last_succeeded_at: null,
            last_outcome: null,
            last_summary: null,
            last_correlation_id: null,
          });
        }
        return Promise.resolve(result<Row>([]));
      }
      if (sql === ACQUIRE_LEASE_SQL) {
        if (row === undefined || (row.lease_expires_at !== null && row.lease_expires_at > now)) {
          return Promise.resolve(result<Row>([]));
        }
        row.lease_token = params[1] as string;
        row.lease_expires_at = now + (params[2] as number);
        row.last_started_at = now;
        row.last_finished_at = null;
        row.last_outcome = 'running';
        row.last_summary = null;
        row.last_correlation_id = params[3] as string;
        return Promise.resolve(result<Row>([{ job_name: job } as unknown as Row]));
      }
      if (sql === READ_LAST_SUCCESS_SQL) {
        return Promise.resolve(
          result<Row>(
            row === undefined
              ? []
              : [
                  {
                    last_succeeded_at: date(row.last_succeeded_at),
                    db_now: new Date(now),
                  } as unknown as Row,
                ],
          ),
        );
      }
      if (sql === FINISH_RUN_SQL) {
        if (row === undefined || row.lease_token !== params[1]) {
          return Promise.resolve(result<Row>([]));
        }
        row.lease_token = null;
        row.lease_expires_at = null;
        row.last_finished_at = now;
        row.last_outcome = params[2] as string;
        row.last_summary = JSON.parse((params[3] as { text: string }).text) as unknown;
        if (params[2] === 'succeeded') row.last_succeeded_at = now;
        return Promise.resolve(
          result<Row>([
            {
              last_succeeded_at: date(row.last_succeeded_at),
              db_now: new Date(now),
            } as unknown as Row,
          ]),
        );
      }
      if (sql === READ_RUN_STATE_SQL) {
        return Promise.resolve(
          result<Row>(row === undefined ? [] : [{ ...row } as unknown as Row]),
        );
      }
      return Promise.reject(new Error(`fake scheduler database: unexpected statement ${sql}`));
    },
  };
  return {
    rows,
    statements,
    failTransactions(count: number) {
      failing = count;
    },
    async transaction<T>(fn: (t: Transaction) => Promise<T>): Promise<T> {
      if (failing > 0) {
        failing -= 1;
        throw new Error('fake scheduler database: unavailable');
      }
      return fn(tx);
    },
    ping: () => Promise.resolve(),
    provisionSchemas: () => Promise.resolve(),
    verifySchemas: () => Promise.reject(new Error('not supported')),
    assertSchemas: () => Promise.resolve(),
    awaitMigrations: () => Promise.resolve(),
    close: () => Promise.resolve(),
  };
}
