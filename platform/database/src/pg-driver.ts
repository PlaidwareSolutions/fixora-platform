import { DatabaseError, Pool, type PoolClient } from 'pg';

import { type Driver, type DriverConnection, DriverQueryError } from './driver.js';
import type { DatabasePoolSettings } from './pools.js';

/**
 * The `pg` (node-postgres) adapter behind the internal `Driver` seam. `pg` was selected by
 * FIX-DATA-001 (approved decision S-2) as the replaceable PostgreSQL driver behind
 * `platform/database`; it is not Fixora's complete long-term query layer. Nothing else in the
 * package imports `pg` (the test-only administration under `test-support/` excepted).
 *
 * Pool construction is lazy: no connection exists until the first `connect()`. Without `pool`
 * settings, sizing and timeouts are the driver's own defaults (S-9); since FIX-HOME-006 (D7;
 * ADR-0011 P1 to P3) a caller may pass a size and an acquire bound (`pools.ts`), which become
 * `max` and `connectionTimeoutMillis`, the latter bounding the wait for a pooled connection too.
 * No statement timeout is set. The connection string is handed to the pool and not retained here.
 *
 * Since FIX-DATA-003 (S-7) every rejection of a statement is translated into a `DriverQueryError`
 * before it leaves the seam, so no caller ever sees a raw `pg` error: a `DatabaseError` keeps its
 * SQLSTATE and identifiers, classified as a connection-class or a statement failure; anything
 * else the driver throws is a transport failure and is classified as `connection`.
 *
 * A lost connection never ends the process. `pg` reports a lost connection as an `error` event on
 * its client, and Node ends the process when nobody listens; the pool listens only while the
 * client is idle. This adapter therefore listens on every client for its whole life, from the
 * moment the pool creates it, so no moment of a checkout is uncovered and a reused client gathers
 * no listener. The statement in progress, or the next one, rejects, which is how the caller learns
 * of it; `onConnectionLost` is for the log and is called once per lost connection.
 */

/** Whether a lost connection was held by a caller (`in-use`) or waiting in the pool (`idle`). */
export type ConnectionUse = 'idle' | 'in-use';

/** SQLSTATE values after which the session cannot be trusted (class 08, server shutdown, no slot). */
const CONNECTION_SQLSTATES: ReadonlySet<string> = new Set(['57P01', '57P02', '57P03', '53300']);

export function isConnectionSqlstate(sqlstate: string): boolean {
  return sqlstate.startsWith('08') || CONNECTION_SQLSTATES.has(sqlstate);
}

/** Internal: the translation of a `pg` rejection, exported for the server-free unit test only. */
export function toDriverQueryError(error: unknown): DriverQueryError {
  if (error instanceof DatabaseError) {
    const sqlstate = typeof error.code === 'string' ? error.code : undefined;
    return new DriverQueryError({
      kind: sqlstate !== undefined && isConnectionSqlstate(sqlstate) ? 'connection' : 'statement',
      sqlstate,
      constraint: error.constraint,
      schema: error.schema,
      table: error.table,
      cause: error,
    });
  }
  return new DriverQueryError({ kind: 'connection', cause: error });
}

export function createPgDriver(
  connectionString: string,
  onConnectionLost: (error: unknown, use: ConnectionUse) => void,
  settings?: DatabasePoolSettings,
): Driver {
  const pool = new Pool({
    connectionString,
    ...(settings === undefined ? {} : { max: settings.max }),
    ...(settings?.acquireTimeoutMs === undefined
      ? {}
      : { connectionTimeoutMillis: settings.acquireTimeoutMs }),
  });
  const held = new WeakSet<PoolClient>();
  const reported = new WeakSet<PoolClient>();
  const report = (client: PoolClient, error: unknown, use: ConnectionUse): void => {
    if (reported.has(client)) return; // one loss can raise several events
    reported.add(client);
    onConnectionLost(error, use);
  };
  pool.on('connect', (client) => {
    client.on('error', (error) => {
      if (held.has(client)) report(client, error, 'in-use');
    });
  });
  pool.on('acquire', (client) => {
    held.add(client);
  });
  pool.on('release', (_error, client) => {
    held.delete(client);
  });
  // An idle client that errors emits on the pool; without a listener the process crashes.
  pool.on('error', (error, client) => {
    report(client, error, 'idle');
  });
  return {
    async connect(): Promise<DriverConnection> {
      const client = await pool.connect();
      return {
        async query(text, values) {
          let result;
          try {
            result = await client.query(text, values === undefined ? undefined : [...values]);
          } catch (error) {
            throw toDriverQueryError(error);
          }
          // A multi-statement simple query (a migration file, FIX-DATA-002) yields one result per
          // statement; the seam reports no rows and no count for it, since nothing reads them.
          if (Array.isArray(result)) return { rows: [], rowCount: 0 };
          const rows: unknown = result.rows;
          const command: unknown = result.command;
          return {
            rows: rows as readonly Record<string, unknown>[],
            rowCount: typeof result.rowCount === 'number' ? result.rowCount : 0,
            ...(typeof command === 'string' ? { command } : {}),
          };
        },
        release(discard) {
          client.release(discard === true ? true : undefined);
        },
      };
    },
    async end(): Promise<void> {
      await pool.end();
    },
  };
}
