import { AppError } from '@fixora/platform-errors';
import { type LogFields, type Logger, describeError } from '@fixora/platform-observability';

import type { Driver, DriverConnection } from '../driver.js';
import { DATABASE_UNAVAILABLE } from '../errors.js';
import type { LockWait } from '../pools.js';
import { elapsedMs, now } from '../timing.js';
import { DATABASE_COMMIT_UNKNOWN, DATABASE_STATEMENT_FAILED } from './errors.js';
import {
  normalizeCommitFailure,
  normalizeStatementFailure,
  LOCK_NOT_AVAILABLE,
  serializationSqlstate,
} from './normalize.js';
import { type QueryParam, prepareParams } from './params.js';

/**
 * The transaction foundation (FIX-DATA-003 approved decisions S-3 to S-5): one unit of work on
 * one pooled connection, with the only data-access entry the package offers. The protocol is
 * connect, `BEGIN`, the transaction-local qualification setting, the callback, then `COMMIT` or
 * `ROLLBACK`, then release (or discard, when the connection's state cannot be trusted). There is
 * no nesting, savepoint, isolation option, read-only option, statement timeout or retry; only the wait
 * for a lock has a limit (G-COM-005-62).
 *
 * Invariants:
 * - a `Transaction` is usable only inside its callback; once the callback settles the handle is
 *   sealed and any later use is a `TypeError` that touches no connection;
 * - every statement rejection is an `AppError` of this package, never a raw driver error;
 * - the first failed statement is remembered: if the callback swallows it and returns, the
 *   transaction is rolled back and that failure is thrown, because PostgreSQL silently answers
 *   `COMMIT` with a rollback inside an aborted transaction and that must never look like success;
 * - a callback that throws rolls back and its thrown value propagates unchanged;
 * - a `COMMIT` whose reply never arrived is `DATABASE_COMMIT_UNKNOWN`: an ambiguous outcome,
 *   never retried here, to be reconciled by the caller.
 */
export type QueryRow = Readonly<Record<string, unknown>>;

export interface QueryResult<Row extends QueryRow = QueryRow> {
  /**
   * The rows, typed as the caller's `Row`. That type is a compile-time assertion supplied by the
   * caller over whatever PostgreSQL returned; it is not runtime validation and does not prove the
   * rows have that shape.
   */
  readonly rows: readonly Row[];
  /** Rows affected by `INSERT`, `UPDATE` or `DELETE`, or returned by `SELECT`; `0` when unknown. */
  readonly rowCount: number;
}

export interface Transaction {
  /**
   * Runs one parameterised statement on the transaction's connection. `sql` is a non-empty
   * string with `$1`-style placeholders; `params` are bound, never interpolated (see
   * `QueryParam` and `jsonParam`). Rejects with an `AppError` of this package when PostgreSQL
   * rejects the statement, and with a `TypeError` for a programming error (a sealed handle, a
   * blank statement, an unsupported parameter), which touches no connection.
   */
  query<Row extends QueryRow = QueryRow>(
    sql: string,
    params?: readonly QueryParam[],
  ): Promise<QueryResult<Row>>;
}

/**
 * The transaction-local qualification setting (approved decision S-5): with an empty search path
 * every object name must be schema-qualified, so nothing lands in or reads from `public` by
 * accident. `SET LOCAL` reverts when the transaction ends, so a pooled connection carries nothing
 * out. It establishes no role, grant or row-level-security policy.
 */
export const QUALIFICATION_SQL = "SET LOCAL search_path = ''";

/** The same statement with the limit of the wait for a lock, which ends with the transaction too. */
export const openingSql = (lockWaitMs: LockWait): string =>
  lockWaitMs === 'none'
    ? QUALIFICATION_SQL
    : `${QUALIFICATION_SQL}; SET LOCAL lock_timeout = ${String(lockWaitMs)}`;

export const OPERATION = 'database.transaction';

export type TransactionResult = 'committed' | 'rolled-back' | 'failed' | 'commit-unknown';

type Settled<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: unknown };

async function settle<T>(work: () => Promise<T>): Promise<Settled<T>> {
  try {
    return { ok: true, value: await work() };
  } catch (error) {
    return { ok: false, error };
  }
}

export async function runTransaction<T>(
  driver: Driver,
  log: Logger,
  fn: (tx: Transaction) => Promise<T>,
  lockWaitMs: LockWait = 'none',
): Promise<T> {
  if (typeof fn !== 'function') throw new TypeError('transaction needs a callback function');
  const started = now();
  let statementCount = 0;

  /** Logging never fails the transaction: the logger contract is non-throwing, and this is belt and braces. */
  const emit = (
    level: 'debug' | 'info' | 'warn' | 'error',
    message: string,
    result: TransactionResult,
    fields: LogFields = {},
  ): void => {
    try {
      log[level](message, {
        operation: OPERATION,
        result,
        duration_ms: elapsedMs(started),
        statement_count: statementCount,
        ...fields,
      });
    } catch {
      // deliberately swallowed
    }
  };

  /** Error tracking gets no failure that may be repeated, so a wait that reached its limit is its own line. */
  const noteLockWait = (failure: AppError): void => {
    if (serializationSqlstate(failure) !== LOCK_NOT_AVAILABLE) return;
    emit('warn', 'database lock wait reached its limit', 'failed', {
      ...(lockWaitMs === 'none' ? {} : { lock_wait_ms: lockWaitMs }),
      sqlstate: LOCK_NOT_AVAILABLE,
    });
  };
  /** Which of the three it was; `describeError` leaves the cause out on purpose. */
  const sqlstateField = (error: unknown): LogFields => {
    const sqlstate = serializationSqlstate(error);
    return sqlstate === undefined ? {} : { sqlstate };
  };

  let connection: DriverConnection;
  try {
    connection = await driver.connect();
  } catch (error) {
    const failure = new AppError(DATABASE_UNAVAILABLE, { cause: error });
    emit('error', 'database transaction not started: connection failed', 'failed', {
      ...describeError(failure),
    });
    throw failure;
  }

  let discard = false;
  let open = true;
  let remembered: AppError | undefined;
  const inFlight = new Set<Promise<void>>();

  const handle: Transaction = Object.freeze({
    query<Row extends QueryRow = QueryRow>(
      sql: string,
      params?: readonly QueryParam[],
    ): Promise<QueryResult<Row>> {
      if (!open) {
        return Promise.reject(
          new TypeError(
            'the transaction has ended; a Transaction is usable only inside the callback it was given to',
          ),
        );
      }
      if (typeof sql !== 'string' || sql.trim() === '') {
        return Promise.reject(new TypeError('query needs a non-empty SQL string'));
      }
      let values: readonly unknown[] | undefined;
      try {
        values = prepareParams(params);
      } catch (error) {
        return Promise.reject(error instanceof Error ? error : new TypeError(String(error)));
      }
      statementCount += 1;
      const execution = (async (): Promise<QueryResult<Row>> => {
        try {
          const result = await connection.query(sql, values);
          return Object.freeze({
            rows: Object.freeze([...result.rows]) as readonly Row[],
            rowCount: result.rowCount ?? 0,
          });
        } catch (error) {
          const failure = normalizeStatementFailure(error);
          remembered ??= failure;
          noteLockWait(failure);
          throw failure;
        }
      })();
      const tracked: Promise<void> = execution.then(
        () => undefined,
        () => undefined,
      );
      inFlight.add(tracked);
      void tracked.then(() => inFlight.delete(tracked));
      return execution;
    },
  });

  /** Waits for every statement still running when the callback settled, so none can abort the transaction behind a `COMMIT`. */
  const drain = async (): Promise<void> => {
    while (inFlight.size > 0) await Promise.all([...inFlight]);
  };

  const rollback = async (): Promise<boolean> => {
    try {
      await connection.query('ROLLBACK');
      return true;
    } catch {
      return false;
    }
  };

  const discardedField = (): LogFields => (discard ? { connection_discarded: true } : {});

  try {
    try {
      await connection.query('BEGIN');
      await connection.query(openingSql(lockWaitMs));
    } catch (error) {
      discard = true; // BEGIN may have succeeded: the session's state is unknown
      const failure = normalizeStatementFailure(error);
      emit('error', 'database transaction not started: BEGIN failed', 'failed', {
        ...describeError(failure),
        ...discardedField(),
      });
      throw failure;
    }

    const outcome = await settle(() => fn(handle));
    open = false;
    await drain();

    if (!outcome.ok) {
      if (!(await rollback())) discard = true;
      emit('info', 'database transaction rolled back', 'rolled-back', {
        ...describeError(outcome.error),
        ...sqlstateField(outcome.error),
        ...discardedField(),
      });
      throw outcome.error;
    }

    if (remembered !== undefined) {
      if (!(await rollback())) discard = true;
      emit(
        'error',
        'database transaction failed: a failed statement cannot be committed',
        'failed',
        {
          ...describeError(remembered),
          ...sqlstateField(remembered),
          ...discardedField(),
        },
      );
      throw remembered;
    }

    let commit;
    try {
      commit = await connection.query('COMMIT');
    } catch (error) {
      discard = true;
      const failure = normalizeCommitFailure(error);
      if (failure.code === DATABASE_COMMIT_UNKNOWN.code) {
        emit(
          'error',
          'database transaction outcome unknown: reconcile before any retry',
          'commit-unknown',
          { ...describeError(failure), ...discardedField() },
        );
      } else {
        // a check that waits for the commit can wait for a lock too
        noteLockWait(failure);
        emit('error', 'database transaction failed at commit', 'failed', {
          ...describeError(failure),
          ...sqlstateField(failure),
          ...discardedField(),
        });
      }
      throw failure;
    }
    if (commit.command !== undefined && commit.command !== 'COMMIT') {
      // Defence in depth: PostgreSQL answered COMMIT with ROLLBACK, so it had aborted the
      // transaction without this handle seeing a failed statement. Nothing was committed.
      const failure = new AppError(DATABASE_STATEMENT_FAILED);
      emit('error', 'database transaction failed: the server rolled it back at commit', 'failed', {
        ...describeError(failure),
      });
      throw failure;
    }

    emit('debug', 'database transaction committed', 'committed');
    return outcome.value;
  } finally {
    connection.release(discard);
  }
}
