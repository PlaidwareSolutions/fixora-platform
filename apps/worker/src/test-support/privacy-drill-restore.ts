import type { Transaction } from '@fixora/platform-database';

import { listTables } from './privacy-drill-search.js';

/**
 * A backup of the whole database and its restore, for the after-restore part of the privacy drill
 * (FIX-PROD-005 Part 2, plan section 12). It is a logical copy, as `pg_dump` makes one: every row of every
 * table, read in one transaction. The restore puts exactly those rows back, with triggers and foreign
 * keys off, as `pg_restore` does. It says nothing about how a provider's own backup behaves; that is
 * FIX-PROD-001's drill.
 */
export type Backup = ReadonlyMap<string, readonly string[]>;

const quoted = (name: string): string => `"${name.replaceAll('"', '""')}"`;
const tableName = (table: string): string => table.split('.').map(quoted).join('.');
const rowsIn = async (tx: Transaction): Promise<string[]> =>
  listTables(async <Row extends Record<string, unknown>>(sql: string) => [
    ...(await tx.query<Row>(sql)).rows,
  ]);

/** Call it in a REPEATABLE READ transaction, or while nothing else writes. */
export async function takeBackup(tx: Transaction): Promise<Backup> {
  const backup = new Map<string, readonly string[]>();
  for (const table of await rowsIn(tx)) {
    const { rows } = await tx.query<{ body: string }>(
      `SELECT to_jsonb(t)::text AS body FROM ${tableName(table)} t ORDER BY 1`,
    );
    backup.set(
      table,
      rows.map(({ body }) => body),
    );
  }
  return backup;
}

export async function restoreBackup(tx: Transaction, backup: Backup): Promise<void> {
  await tx.query('SET LOCAL session_replication_role = replica');
  for (const [table, bodies] of backup) {
    const name = tableName(table);
    await tx.query(`DELETE FROM ${name}`);
    if (bodies.length === 0) continue;
    const { rows } = await tx.query<{ name: string }>(
      `SELECT attname AS name FROM pg_attribute
        WHERE attrelid = $1::regclass AND attnum > 0 AND NOT attisdropped AND attgenerated = ''
        ORDER BY attnum`,
      [name],
    );
    const columns = rows.map((row) => quoted(row.name)).join(', ');
    await tx.query(
      `INSERT INTO ${name} (${columns}) OVERRIDING SYSTEM VALUE
       SELECT ${columns} FROM jsonb_populate_recordset(NULL::${name}, $1::text::jsonb)`,
      [`[${bodies.join(',')}]`],
    );
  }
}
