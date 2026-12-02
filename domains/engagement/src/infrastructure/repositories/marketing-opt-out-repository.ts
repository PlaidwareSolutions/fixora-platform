import type { QueryRow, Transaction } from '@fixora/platform-database';

import type {
  MarketingOptOutRepository,
  MarketingOptOutRequest,
} from '../../domain/aggregates/model.js';
import { assertThat, isDate, isRecord, isUuid } from '../../domain/value-objects/checks.js';
import { assertTransaction, write } from './sql.js';

/**
 * The marketing opt-out requests (FIX-ENG-007 plan D-11): one row per person who used an
 * unsubscribe link, written in the link's transaction and forwarded once to Customer & Identity by
 * the job `engagement.marketing-opt-out-forward`. The insert is idempotent on the person: a second
 * valid link inserts nothing and never aborts the transaction. `forwarded_at` and
 * `stale_flagged_at` are each written once (the migration's guard). The row names the person by
 * reference only: no token, no notice, no address. Nothing here reads another schema.
 */

const COLUMNS = 'id, user_id, requested_at, forwarded_at, stale_flagged_at';

interface RequestRow extends QueryRow {
  readonly id: string;
  readonly user_id: string;
  readonly requested_at: Date;
  readonly forwarded_at: Date | null;
  readonly stale_flagged_at: Date | null;
}

const toRequest = (row: RequestRow): MarketingOptOutRequest =>
  Object.freeze({
    id: row.id,
    userId: row.user_id,
    requestedAt: row.requested_at,
    forwardedAt: row.forwarded_at,
    staleFlaggedAt: row.stale_flagged_at,
  });

const INSERT_SQL = `INSERT INTO engagement.marketing_opt_out_requests (id, user_id, requested_at)
  VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING id`;
const UNFORWARDED_SQL = `SELECT ${COLUMNS} FROM engagement.marketing_opt_out_requests
  WHERE forwarded_at IS NULL ORDER BY requested_at, id LIMIT $1`;
const FORWARDED_SQL = `UPDATE engagement.marketing_opt_out_requests SET forwarded_at = $2
  WHERE id = $1 AND forwarded_at IS NULL RETURNING id`;
const STALE_SQL = `UPDATE engagement.marketing_opt_out_requests SET stale_flagged_at = $2
  WHERE id = $1 AND forwarded_at IS NULL AND stale_flagged_at IS NULL RETURNING id`;
const OLDEST_SQL = `SELECT min(requested_at) AS oldest FROM engagement.marketing_opt_out_requests
  WHERE forwarded_at IS NULL`;

export function createMarketingOptOutRepository(): MarketingOptOutRepository {
  const mark = async (tx: Transaction, operation: string, sql: string, id: string, at: Date) => {
    assertTransaction(tx, operation);
    assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
    assertThat(isDate(at), operation, 'at', 'a valid Date');
    return (await write<{ readonly id: string } & QueryRow>(tx, sql, [id, at])).rows.length === 1;
  };
  return Object.freeze<MarketingOptOutRepository>({
    async recordRequest(tx: Transaction, input) {
      const operation = 'recordRequest';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isUuid(input.id), operation, 'id', 'a lowercase uuid');
      assertThat(isUuid(input.userId), operation, 'userId', 'a lowercase uuid');
      assertThat(isDate(input.requestedAt), operation, 'requestedAt', 'a valid Date');
      const { rows } = await write<{ readonly id: string } & QueryRow>(tx, INSERT_SQL, [
        input.id,
        input.userId,
        input.requestedAt,
      ]);
      return Object.freeze({ created: rows.length === 1 });
    },

    async listUnforwarded(tx: Transaction, limit) {
      assertTransaction(tx, 'listUnforwarded');
      assertThat(
        Number.isSafeInteger(limit) && limit >= 1 && limit <= 500,
        'listUnforwarded',
        'limit',
        'an integer from 1 to 500',
      );
      const { rows } = await tx.query<RequestRow>(UNFORWARDED_SQL, [limit]);
      return Object.freeze(rows.map(toRequest));
    },

    markForwarded: (tx, id, at) => mark(tx, 'markForwarded', FORWARDED_SQL, id, at),
    markStaleFlagged: (tx, id, at) => mark(tx, 'markStaleFlagged', STALE_SQL, id, at),

    async oldestUnforwarded(tx: Transaction) {
      assertTransaction(tx, 'oldestUnforwarded');
      const { rows } = await tx.query<{ readonly oldest: Date | null } & QueryRow>(OLDEST_SQL, []);
      return rows[0]?.oldest ?? null;
    },
  });
}

export const marketingOptOutRepository: MarketingOptOutRepository =
  createMarketingOptOutRepository();
