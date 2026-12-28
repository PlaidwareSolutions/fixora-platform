import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { RETENTION_CLASSES } from '@fixora/platform-retention';
import { describe, expect, test } from 'vitest';

/**
 * G-FUL-DEL-1 (registered 2026-11-29): every table the fulfillment migrations create has exactly one
 * retention class, owned by this package. The idempotency key's class is active (FIX-FUL-004 D-16,
 * FD-14 statement 8); every other class is deferred on OD-FUL-RET-01 (the location and the ETA also on
 * OD-W4-05 and OD-W4-06), so nothing in the schema is expired by the job until a reviewed registry
 * change activates its class. Eleven tables had shipped without a class (migrations 0041, 0042, 0047).
 */
const migrations = fileURLToPath(
  new URL('../../../../../platform/database/migrations/', import.meta.url),
);
// every migration, whoever owns it: a fulfillment table created anywhere must be found
const sql = readdirSync(migrations)
  .filter((name) => name.endsWith('.sql'))
  .sort()
  .map((name) => readFileSync(`${migrations}${name}`, 'utf8'))
  .join('\n');
/** Every CREATE TABLE form PostgreSQL accepts here (UNLOGGED, IF NOT EXISTS, indentation, digits). */
const CREATE_TABLE =
  /^[ \t]*CREATE\s+(?:UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-z_][a-z0-9_]*)\.([a-z_][a-z0-9_]*)\s*\(/gim;
/** Any CREATE ... TABLE at all: the parser must account for each one, so a missed form fails loudly. */
const ANY_CREATE_TABLE = /CREATE\s+(?:\w+\s+)*TABLE\b/gi;
const created = [...sql.matchAll(CREATE_TABLE)].map(
  (m) => `${(m[1] ?? '').toLowerCase()}.${(m[2] ?? '').toLowerCase()}`,
);
const tables = created.filter((table) => table.startsWith('fulfillment.'));

/**
 * The changes a schema trigger refuses outright (the two unconditional refusal functions only). A
 * refusal of `UPDATE OF <columns>` refuses only some updates: it is `UPDATE_OF`, which no reason's
 * wording claims, so such a trigger fails the exact-claims test until the reason says what it refuses.
 */
type Change = 'UPDATE' | 'DELETE' | 'TRUNCATE';
type Refusal = Change | 'UPDATE_OF';
const REFUSERS = new Set(['fulfillment.reject_append_only_change', 'fulfillment.reject_delete']);
const NAME = String.raw`(?:"[^"]+"|[A-Za-z_][\w$]*)`;
const QUALIFIED = String.raw`(${NAME}(?:\.${NAME})?)`;
const EVENT = String.raw`(?:INSERT|DELETE|TRUNCATE|UPDATE(?:\s+OF\s+[\w$",\s]+?)?)`;
/** CREATE [OR REPLACE] [CONSTRAINT] TRIGGER, any timing and event list, then the function; or DROP TRIGGER. */
const TRIGGER_STATEMENT = new RegExp(
  String.raw`CREATE\s+(?:OR\s+REPLACE\s+)?(?:CONSTRAINT\s+)?TRIGGER\s+(${NAME})\s+(BEFORE|AFTER|INSTEAD\s+OF)\s+(${EVENT}(?:\s+OR\s+${EVENT})*)\s+ON\s+(?:ONLY\s+)?${QUALIFIED}[\s\S]*?EXECUTE\s+(?:FUNCTION|PROCEDURE)\s+${QUALIFIED}\s*\(` +
    String.raw`|DROP\s+TRIGGER\s+(?:IF\s+EXISTS\s+)?(${NAME})\s+ON\s+${QUALIFIED}`,
  'gi',
);
/** Any CREATE ... TRIGGER or DROP TRIGGER at all: the parser must account for each one. */
const ANY_CREATE_TRIGGER = /CREATE\s+(?:OR\s+REPLACE\s+)?(?:CONSTRAINT\s+)?TRIGGER\b/gi;
const ANY_DROP_TRIGGER = /DROP\s+TRIGGER\b/gi;
const unquote = (name: string): string => name.replace(/"/g, '').toLowerCase();
const triggerStatements = [...sql.matchAll(TRIGGER_STATEMENT)];
/** The triggers in force after every migration, in file order: a later CREATE OR REPLACE replaces, a DROP removes. */
const triggers = new Map<string, { timing: string; events: string; fn: string; table: string }>();
for (const m of triggerStatements) {
  if (m[1] !== undefined) {
    const table = unquote(m[4] ?? '');
    triggers.set(`${table}|${unquote(m[1])}`, {
      timing: (m[2] ?? '').toUpperCase().replace(/\s+/g, ' '),
      events: (m[3] ?? '').toUpperCase(),
      fn: unquote(m[5] ?? ''),
      table,
    });
  } else {
    triggers.delete(`${unquote(m[7] ?? '')}|${unquote(m[6] ?? '')}`);
  }
}
const refusedBySchema = (table: string): Set<Refusal> => {
  const refused = new Set<Refusal>();
  for (const trigger of triggers.values()) {
    if (trigger.table !== table || trigger.timing !== 'BEFORE' || !REFUSERS.has(trigger.fn))
      continue;
    for (const event of trigger.events.split(/\s+OR\s+(?=INSERT|DELETE|TRUNCATE|UPDATE)/)) {
      const op = event.trim();
      if (/^UPDATE\s+OF\b/.test(op)) refused.add('UPDATE_OF');
      else if (op === 'UPDATE' || op === 'DELETE' || op === 'TRUNCATE') refused.add(op);
    }
  }
  return refused;
};
const CHANGES: readonly Change[] = ['UPDATE', 'DELETE', 'TRUNCATE'];
const changesIn = (text: string): Set<Change> =>
  new Set(CHANGES.filter((change) => new RegExp(`\\b${change}\\b`).test(text)));
/** What a class's reason claims: the changes it says the schema refuses, and those it says it does not. */
const claimsOf = (
  reason: string,
): { refuses: Set<Change>; notRefused: Set<Change> | undefined } => {
  if (reason.includes('The schema refuses no change on this table')) {
    return { refuses: new Set(), notRefused: new Set(CHANGES) };
  }
  const refuses = /The schema refuses ([A-Z, ]+?(?: and [A-Z]+)?) on this table/.exec(reason)?.[1];
  const notRefused = /it does not refuse ([A-Z, ]+?(?: or [A-Z]+)?)\./.exec(reason)?.[1];
  return {
    refuses: changesIn(refuses ?? ''),
    notRefused: notRefused === undefined ? undefined : changesIn(notRefused),
  };
};

const fulfillment = RETENTION_CLASSES.filter((entry) => entry.table.startsWith('fulfillment.'));

describe('G-FUL-DEL-1: one retention class per fulfillment table', () => {
  test('the migrations create the twelve tables', () => {
    expect(tables).toHaveLength(12);
  });

  test('every table has exactly one class, and every fulfillment class names a table of the migrations', () => {
    for (const table of tables) {
      expect(
        fulfillment.filter((entry) => entry.table === table),
        table,
      ).toHaveLength(1);
    }
    expect(fulfillment.map((entry) => entry.table).sort()).toEqual([...tables].sort());
  });

  test('the key class is active; every other class is deferred on OD-FUL-RET-01, location and ETA on OD-W4-05 and OD-W4-06 too', () => {
    for (const entry of fulfillment) {
      expect(entry.owner, entry.id).toBe('@fixora/domain-marketplace-fulfillment');
      expect(entry.id, entry.id).toMatch(/^fulfillment-/);
      if (entry.table === 'fulfillment.aggregate_operations') {
        expect(entry).toMatchObject({ status: 'active', window: { days: 30 } });
        continue;
      }
      expect(entry.status, entry.id).toBe('deferred');
      if (entry.status !== 'deferred') continue;
      expect(entry.blockedBy, entry.id).toMatch(
        entry.table === 'fulfillment.technician_operational_locations'
          ? /^OD-W4-05 [\s\S]* and OD-FUL-RET-01 /
          : entry.table === 'fulfillment.eta_records'
            ? /^OD-W4-06 [\s\S]* and OD-FUL-RET-01 /
            : /^OD-FUL-RET-01 /,
      );
      expect(entry.reason, entry.id).toMatch(/OD-FUL-RET-01[\s\S]*never purged automatically/);
    }
  });

  test('each class carries the classification of its table comment', () => {
    for (const entry of fulfillment) {
      // the files are in order, and the database keeps the last comment a migration sets
      const comment = [
        ...sql.matchAll(
          new RegExp(`COMMENT ON TABLE ${entry.table.replace('.', '\\.')} IS '([A-Z]+):`, 'g'),
        ),
      ].at(-1)?.[1];
      expect(entry.classification, entry.id).toBe(comment);
    }
  });

  test('the parser accounts for every CREATE TABLE of the migrations', () => {
    expect(created.length).toBeGreaterThan(100);
    expect(created).toHaveLength([...sql.matchAll(ANY_CREATE_TABLE)].length);
  });

  test('the trigger parser accounts for every CREATE TRIGGER and DROP TRIGGER of the migrations', () => {
    const creates = triggerStatements.filter((m) => m[1] !== undefined).length;
    const drops = triggerStatements.length - creates;
    expect(creates).toBeGreaterThan(100);
    expect(creates).toBe([...sql.matchAll(ANY_CREATE_TRIGGER)].length);
    expect(drops).toBe([...sql.matchAll(ANY_DROP_TRIGGER)].length);
  });

  test("each deferred reason states exactly the changes the schema's triggers refuse outright", () => {
    for (const entry of fulfillment) {
      if (entry.status !== 'deferred') continue;
      const refused = refusedBySchema(entry.table);
      const claims = claimsOf(entry.reason);
      expect(claims.refuses.size > 0 || claims.notRefused !== undefined, entry.id).toBe(true);
      expect([...claims.refuses].sort(), entry.id).toEqual([...refused].sort());
      if (claims.notRefused !== undefined) {
        expect([...claims.notRefused].sort(), entry.id).toEqual(
          CHANGES.filter((change) => !refused.has(change)).sort(),
        );
      }
    }
    // the derivation itself, pinned on one table of each kind
    expect([...refusedBySchema('fulfillment.service_requests')].sort()).toEqual([
      'DELETE',
      'TRUNCATE',
    ]);
    expect([...refusedBySchema('fulfillment.dispatch_attempts')].sort()).toEqual([
      'DELETE',
      'TRUNCATE',
      'UPDATE',
    ]);
    expect([...refusedBySchema('fulfillment.eta_records')]).toEqual(['UPDATE']);
    expect([...refusedBySchema('fulfillment.technician_operational_locations')]).toEqual([]);
  });
});
