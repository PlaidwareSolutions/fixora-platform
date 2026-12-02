import type { Database } from '@fixora/platform-database';

/**
 * FIX-GROW-005 plan D-4: "nothing written". A fingerprint of every `growth` table (an md5 of its
 * ordered rows, `aggregate_operations` and `erasure_intents` included; the tables are read from
 * `information_schema`, so a new one joins it) and of the audit rows of the given actors (read by
 * the caller through the platform reader, `readAudit`: a domain names no `platform` table in SQL,
 * ARCH_DOMAIN_FOREIGN_SCHEMA_REFERENCE, and only test files import a `/testing` entry). A Growth event is written only with its state change (FIX-GROW-004 D-2), so a
 * changed outbox shows as a changed table. Equal before and after a refusal or a redelivery.
 */
export async function growthFingerprint(
  db: Database,
  actorIds: readonly string[],
  readAudit: (actorId: string) => Promise<readonly { readonly audit_id: unknown }[]>,
): Promise<string> {
  const parts = await db.transaction(async (tx) => {
    const tables = await tx.query<{ name: string }>(
      `SELECT table_name AS name FROM information_schema.tables
        WHERE table_schema = 'growth' AND table_type = 'BASE TABLE' ORDER BY table_name`,
    );
    const found: string[] = [];
    for (const { name } of tables.rows) {
      const result = await tx.query<{ h: string | null }>(
        `SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), '')) AS h FROM growth.${name} t`,
      );
      found.push(`${name}:${result.rows[0]?.h ?? ''}`);
    }
    return found;
  });
  for (const actorId of [...new Set(actorIds)].sort()) {
    const rows = await readAudit(actorId);
    parts.push(`audit:${actorId}:${rows.map((row) => JSON.stringify(row.audit_id)).join(',')}`);
  }
  return parts.join(';');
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
