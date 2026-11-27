/**
 * @fixora/platform-idempotency/testing (FIX-ID-008, G-ID-008-1).
 *
 * A test-only reader of the HTTP records of `platform.idempotency_records`, so a domain's integration
 * suite can prove that its operation left none behind without naming a `platform` table in its own
 * SQL (`ARCH_DOMAIN_FOREIGN_SCHEMA_REFERENCE`), as `@fixora/platform-audit/testing` does for audit
 * rows. Test-only by contract; the shared lint preset refuses the import outside test files.
 */
import type { Database, QueryRow } from '@fixora/platform-database';

import type { IdempotencyActor } from './http.js';

/** One stored HTTP record of an actor: where it sits and its state, never its fingerprint. */
export interface HttpRecordRow extends QueryRow {
  readonly operation: string;
  readonly status: string;
}

/** The one statement of the reader; the `provider:subject` text is a bind parameter. */
export const SELECT_HTTP_RECORDS_OF_SQL =
  "SELECT operation, status FROM platform.idempotency_records WHERE operation LIKE 'http:%' AND actor_id = $1 ORDER BY operation, idempotency_key";

/** Every HTTP record of one verified identity, read in its own transaction on the given handle. */
export async function readHttpRecordsOf(
  database: Database,
  actor: IdempotencyActor,
): Promise<readonly HttpRecordRow[]> {
  if (typeof actor.provider !== 'string' || typeof actor.subject !== 'string') {
    throw new TypeError(
      'readHttpRecordsOf: actor must be a verified identity { provider, subject }',
    );
  }
  const result = await database.transaction((tx) =>
    tx.query<HttpRecordRow>(SELECT_HTTP_RECORDS_OF_SQL, [`${actor.provider}:${actor.subject}`]),
  );
  return Object.freeze(result.rows.map((row) => Object.freeze({ ...row })));
}
