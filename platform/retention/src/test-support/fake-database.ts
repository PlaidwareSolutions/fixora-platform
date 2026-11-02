import type { Database, QueryResult, QueryRow, Transaction } from '@fixora/platform-database';

import { RETENTION_CUTOFF_SQL } from '../window.js';

/** One statement the fake saw, with the transaction it ran in. */
export interface FakeStatement {
  readonly transaction: number;
  readonly sql: string;
  readonly params: readonly unknown[];
}

export interface FakeRetentionDatabase extends Database {
  readonly statements: FakeStatement[];
  /** Transactions that committed (their callback resolved). */
  readonly committed: Set<number>;
  /** Statements of committed transactions only. */
  committedStatements(): FakeStatement[];
}

/**
 * Test-only: answers the statements the expiry job sends itself (the cutoff read, the audit insert,
 * the failure upsert and resolution) without a database, and records each with its transaction, so a
 * unit test sees what committed and what rolled back. The cutoff is `asOf` minus the window in days
 * (years as 365 days, enough for a unit test); the real reading is proved against PostgreSQL.
 */
export function createFakeRetentionDatabase(
  asOf: Date = new Date('2026-11-02T12:00:00.000Z'),
): FakeRetentionDatabase {
  const statements: FakeStatement[] = [];
  const committed = new Set<number>();
  let next = 0;
  const result = <Row extends QueryRow>(rows: unknown[], rowCount = rows.length) =>
    ({ rows, rowCount }) as unknown as QueryResult<Row>;
  return {
    statements,
    committed,
    committedStatements: () => statements.filter((s) => committed.has(s.transaction)),
    async transaction<T>(fn: (tx: Transaction) => Promise<T>): Promise<T> {
      next += 1;
      const id = next;
      const tx = {
        query<Row extends QueryRow = QueryRow>(sql: string, params: readonly unknown[] = []) {
          statements.push({ transaction: id, sql, params });
          if (sql === RETENTION_CUTOFF_SQL) {
            const days = (params[1] as number) * 365 + (params[2] as number);
            return Promise.resolve(
              result<Row>([{ as_of: asOf, cutoff: new Date(asOf.getTime() - days * 86_400_000) }]),
            );
          }
          if (sql.startsWith('INSERT INTO platform.audit_events')) {
            return Promise.resolve(
              result<Row>([{ audit_id: `audit-${String(statements.length)}` }]),
            );
          }
          if (sql.startsWith('INSERT INTO platform.job_failures')) {
            return Promise.resolve(result<Row>([], 1));
          }
          return Promise.resolve(result<Row>([], 0));
        },
      };
      const value = await fn(tx);
      committed.add(id);
      return value;
    },
    ping: () => Promise.resolve(),
    provisionSchemas: () => Promise.resolve(),
    verifySchemas: () => Promise.reject(new Error('not supported')),
    assertSchemas: () => Promise.resolve(),
    awaitMigrations: () => Promise.resolve(),
    close: () => Promise.resolve(),
  };
}
