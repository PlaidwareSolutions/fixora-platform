import type { Transaction } from '@fixora/platform-database';

type Query = Transaction['query'];

/**
 * A statement that takes a lock has to run every time, and what was read before it may be out of date after it. One
 * that draws a number has to run every time too.
 */
const PLAIN_READ =
  /^\s*select\b(?!.*\b(?:for\s+(?:no\s+key\s+|key\s+)?(?:update|share)|pg_(?:try_)?advisory\w*|nextval))/is;

/**
 * The same transaction for a judgement that only reads: a statement that it already ran, with the same values, is
 * answered from memory. The parts of such a judgement ask for the same few rows again and again (whose a payout is,
 * what was reported about it), and a check that looks at a page of payouts then sends most of its statements twice or
 * more.
 *
 * Under READ COMMITTED a second read could have seen what somebody committed in between. Here the answer is as old as
 * the first read, as if the judgement had ended a moment earlier. That is enough only for two things:
 *
 * - the regular check of payouts: it holds the locks of the payout's requests, all it can do is open an alert, and
 *   the next run judges again;
 * - the page that staff see of a payment: it changes nothing, whether something moved meanwhile is looked at without
 *   this memory (`one-moment.ts`), and every command judges again by itself.
 *
 * Never use it where money is sent, released, asked for again or confirmed. The memory belongs to one call inside one
 * transaction, and ends with it.
 */
export function readOnce(tx: Transaction): Transaction {
  const seen = new Map<string, Promise<unknown>>();
  const query = (sql: string, params?: readonly unknown[]): Promise<unknown> => {
    if (!PLAIN_READ.test(sql)) {
      seen.clear();
      return tx.query(sql, params as never);
    }
    const key = JSON.stringify([sql, params ?? []], (_, value: unknown) =>
      typeof value === 'bigint' ? `${value.toString()}n` : value,
    );
    const known = seen.get(key) ?? tx.query(sql, params as never);
    seen.set(key, known);
    return known;
  };
  return Object.freeze({ ...tx, query: query as Query });
}
