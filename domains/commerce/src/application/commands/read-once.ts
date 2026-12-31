import type { Transaction } from '@fixora/platform-database';

type Query = Transaction['query'];

/** A statement that takes a lock has to run every time, and what was read before it may be out of date after it. */
const PLAIN_READ =
  /^\s*select\b(?!.*\b(?:for\s+(?:no\s+key\s+|key\s+)?(?:update|share)|pg_advisory\w*))/is;

/**
 * The same transaction for a judgement that only reads: a statement that it already ran, with the same values, is
 * answered from memory. The parts of such a judgement ask for the same few rows again and again (whose a payout is,
 * what was reported about it), and a check that looks at a page of payouts then sends most of its statements twice or
 * more. Use it only under the locks of what is judged, and never for a decision that follows a write.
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
