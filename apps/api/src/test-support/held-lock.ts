import type { Database } from '@fixora/platform-database';

/** G-COM-005-62: runs `sql`, which takes a lock, and keeps the lock until the answer is called. */
export async function holdLock(
  database: Database,
  sql: string,
  params: readonly string[] = [],
): Promise<() => Promise<void>> {
  const taken = Promise.withResolvers<undefined>();
  const over = Promise.withResolvers<undefined>();
  const holding = database.transaction(async (tx) => {
    await tx.query(sql, params);
    taken.resolve(undefined);
    await over.promise;
  });
  await Promise.race([taken.promise, holding]);
  return async () => {
    over.resolve(undefined);
    await holding;
  };
}

/** The same, and lets go by itself after `ms`; the answer ends when it has. */
export async function holdLockFor(
  database: Database,
  ms: number,
  sql: string,
): Promise<() => Promise<void>> {
  const release = await holdLock(database, sql);
  const over = new Promise((resolve) => setTimeout(resolve, ms)).then(release);
  return () => over;
}
