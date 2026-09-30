import { Pool } from 'pg';

import type { Driver, DriverConnection } from './driver.js';

/**
 * The `pg` (node-postgres) adapter behind the internal `Driver` seam. `pg` was selected by
 * FIX-DATA-001 (approved decision S-2) as the replaceable PostgreSQL driver behind
 * `platform/database`; it is not Fixora's complete long-term query layer. Nothing else in the
 * package imports `pg`.
 *
 * Pool construction is lazy: no connection exists until the first `connect()`. Pool sizing,
 * connection and statement timeouts are the driver's own defaults; Fixora sets no value and none
 * is policy (S-9). The connection string is handed to the pool and not retained here.
 */
export function createPgDriver(
  connectionString: string,
  onIdleError: (error: unknown) => void,
): Driver {
  const pool = new Pool({ connectionString });
  // An idle client that errors emits on the pool; without a listener the process crashes.
  pool.on('error', onIdleError);
  return {
    async connect(): Promise<DriverConnection> {
      const client = await pool.connect();
      return {
        async query(text, values) {
          const result = await client.query(text, values === undefined ? undefined : [...values]);
          // A multi-statement simple query (a migration file, FIX-DATA-002) yields one result per
          // statement; the seam reports no rows for it, since nothing reads them.
          const rows: unknown = Array.isArray(result) ? [] : result.rows;
          return { rows: rows as readonly Record<string, unknown>[] };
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
