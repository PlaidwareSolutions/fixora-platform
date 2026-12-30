import { setTimeout as pause } from 'node:timers/promises';

import type { Transaction } from '@fixora/platform-database';

type InTx = <T>(work: (tx: Transaction) => Promise<T>) => Promise<T>;

/**
 * Forces the order of two requests that race: a transaction takes `lock`, then `late` is begun and waits for it
 * (`waitsIn`: a condition on `pg_stat_activity`), and only then the transaction runs `write` and commits.
 */
export async function whileWaiting<T>(
  inTx: InTx,
  input: {
    readonly lock: (tx: Transaction) => Promise<unknown>;
    readonly late: () => Promise<T>;
    readonly waitsIn: string;
    readonly write: (tx: Transaction) => Promise<unknown>;
  },
): Promise<{ readonly late: Promise<T> }> {
  const locked = Promise.withResolvers<undefined>();
  const waits = Promise.withResolvers<undefined>();
  const first = inTx(async (tx) => {
    await input.lock(tx);
    locked.resolve(undefined);
    await waits.promise;
    await input.write(tx);
  });
  first.catch(locked.reject);
  await locked.promise;
  // begun out here: inside the transaction's work it would count as a part of it
  const late = input.late();
  late.catch(() => undefined);
  try {
    const isWaiting = async (): Promise<boolean> => {
      const { rows } = await inTx((tx) =>
        tx.query(
          `SELECT 1 AS one FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock' AND (${input.waitsIn})`,
        ),
      );
      return rows.length > 0;
    };
    const until = Date.now() + 20_000;
    while (!(await isWaiting())) {
      if (Date.now() > until) throw new Error('the late request never waited for the lock');
      await pause(20);
    }
  } finally {
    waits.resolve(undefined);
  }
  await first;
  return { late };
}
