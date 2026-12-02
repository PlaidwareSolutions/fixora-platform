import type { Database } from '@fixora/platform-database';

/**
 * FIX-GROW-005 plan D-4: "nothing written". A fingerprint of every `growth` table (an md5 of its
 * ordered rows, `aggregate_operations` and `erasure_intents` included), with the Growth audit rows
 * and the Growth outbox rows, read in one statement. Equal before and after a refusal; equal before
 * and after a redelivery.
 */
export async function growthFingerprint(db: Database): Promise<string> {
  return db.transaction(async (tx) => {
    const tables = await tx.query<{ name: string }>(
      `SELECT table_name AS name FROM information_schema.tables
        WHERE table_schema = 'growth' AND table_type = 'BASE TABLE' ORDER BY table_name`,
    );
    const parts: string[] = [];
    for (const { name } of tables.rows) {
      const result = await tx.query<{ h: string | null }>(
        `SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), '')) AS h FROM growth.${name} t`,
      );
      parts.push(`${name}:${result.rows[0]?.h ?? ''}`);
    }
    const audit = await tx.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM platform.audit_events WHERE action LIKE 'growth.%'`,
    );
    const outbox = await tx.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM platform.outbox_events WHERE event_type LIKE 'fixora.growth.%'`,
    );
    parts.push(`audit:${audit.rows[0]?.n ?? ''}`, `outbox:${outbox.rows[0]?.n ?? ''}`);
    return parts.join(';');
  });
}

/** How many `growth` tables the fingerprint reads (so a test can show it reads them all). */
export async function growthTableCount(db: Database): Promise<number> {
  const result = await db.transaction((tx) =>
    tx.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM information_schema.tables
        WHERE table_schema = 'growth' AND table_type = 'BASE TABLE'`,
    ),
  );
  return Number(result.rows[0]?.n);
}
