import type { Database } from '@fixora/platform-database';

import type { CanonicalEvent } from '../../contracts/application.js';
import { PROJECTED_EVENT_TYPES } from '../../contracts/events.js';
import { METRIC_CATALOG } from '../../domain/value-objects/metric-catalog.js';

/**
 * Support of the FIX-INT-005 batteries. Test-only: it imports neither the test runner nor a
 * `/testing` entry.
 */

/**
 * Plan D-4: "nothing written". A fingerprint of every `intelligence` table (an md5 of its ordered
 * rows; the tables are read from `information_schema`, so a new one joins it) and of the audit
 * rows of the given actors, read by the caller through the platform reader (a domain names no
 * `platform` table in SQL, ARCH_DOMAIN_FOREIGN_SCHEMA_REFERENCE). An Intelligence event is written
 * only with its state change (FIX-INT-004 D-15), so a changed outbox shows as a changed table.
 */
export async function intelligenceFingerprint(
  db: Database,
  actorIds: readonly string[],
  readAudit: (actorId: string) => Promise<readonly { readonly audit_id: unknown }[]>,
): Promise<string> {
  const parts = await db.transaction(async (tx) => {
    const tables = await tx.query<{ name: string }>(
      `SELECT table_name AS name FROM information_schema.tables
        WHERE table_schema = 'intelligence' AND table_type = 'BASE TABLE' ORDER BY table_name`,
    );
    const found: string[] = [];
    for (const { name } of tables.rows) {
      const result = await tx.query<{ h: string | null }>(
        `SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), '')) AS h FROM intelligence.${name} t`,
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

/** Every row of every `intelligence` table as text, for a needle search. */
export async function intelligenceRowsText(db: Database): Promise<{
  readonly tables: readonly string[];
  readonly text: string;
}> {
  return db.transaction(async (tx) => {
    const tables = await tx.query<{ name: string }>(
      `SELECT table_name AS name FROM information_schema.tables
        WHERE table_schema = 'intelligence' AND table_type = 'BASE TABLE' ORDER BY table_name`,
    );
    const text: string[] = [];
    for (const { name } of tables.rows) {
      const result = await tx.query<{ t: string | null }>(
        `SELECT string_agg(t::text, '|') AS t FROM intelligence.${name} t`,
      );
      text.push(`${name}=${result.rows[0]?.t ?? ''}`);
    }
    return { tables: tables.rows.map((r) => r.name), text: text.join('\n') };
  });
}

const DAY_MS = 86_400_000;

/** One expected value: `[metric key, UTC day, market, numerator, denominator, source event ids]`. */
export type ExpectedValue = readonly [
  string,
  string,
  string | null,
  number,
  number | null,
  readonly string[],
];

export const sortValues = (values: readonly ExpectedValue[]): ExpectedValue[] =>
  [...values].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));

/**
 * The oracle of the rebuild proof (plan D-7): what the stored values of every listed metric must
 * be, computed here from the canonical events alone and by other code than the jobs: per metric,
 * closed UTC day and market, the events of its numerator and denominator types. A count has a
 * value where an event of it exists; a ratio where its denominator counted one. A day is closed
 * once it ended at least `settleMs` before `now`.
 */
export function expectedValues(
  events: readonly CanonicalEvent[],
  options: { readonly now: Date; readonly settleMs: number },
): ExpectedValue[] {
  const closedBefore = options.now.getTime() - options.settleMs;
  const out: ExpectedValue[] = [];
  for (const entry of METRIC_CATALOG) {
    const counted = [...entry.numeratorEvents, ...(entry.denominatorEvents ?? [])];
    const groups = new Map<string, CanonicalEvent[]>();
    for (const event of events) {
      if (!counted.includes(event.eventType)) continue;
      const dayStart = Math.floor(event.occurredAt.getTime() / DAY_MS) * DAY_MS;
      if (dayStart + DAY_MS > closedBefore) continue;
      const key = JSON.stringify([new Date(dayStart).toISOString().slice(0, 10), event.marketId]);
      groups.set(key, [...(groups.get(key) ?? []), event]);
    }
    for (const [key, group] of groups) {
      const [day, market] = JSON.parse(key) as [string, string | null];
      const numerator = group.filter((e) => entry.numeratorEvents.includes(e.eventType)).length;
      const denominator =
        entry.denominatorEvents === null
          ? null
          : group.filter((e) => entry.denominatorEvents?.includes(e.eventType)).length;
      if (denominator === null ? numerator === 0 : denominator === 0) continue;
      out.push([
        entry.metricKey,
        day,
        market,
        numerator,
        denominator,
        [...new Set(group.map((e) => e.eventId))].sort(),
      ]);
    }
  }
  return sortValues(out);
}

/** The constant of a projected event type. */
export function constantOf(eventType: string): string {
  const found = Object.keys(PROJECTED_EVENT_TYPES).find(
    (k) => PROJECTED_EVENT_TYPES[k] === eventType,
  );
  if (found === undefined) throw new Error(`not projected: ${eventType}`);
  return found;
}
