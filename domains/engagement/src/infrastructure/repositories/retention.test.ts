import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { RETENTION_CLASSES } from '@fixora/platform-retention';
import { describe, expect, test } from 'vitest';

/**
 * FIX-ENG-001 decision D-13 (OD-W7-14, FD-14 statement 8), with FIX-ENG-004 D-12 and D-13: every
 * table the engagement migrations create has exactly one retention class, owned by this package.
 * The records are deferred, blocked by OD-W7-14: nothing in them is expired by the job until a
 * reviewed registry change activates its class (account erasure is not a retention period, ADR-0017).
 * The idempotency key's 30 days are active since FIX-ENG-004, which exports its expiry operation and
 * binds it in the worker.
 */
const migrations = fileURLToPath(
  new URL('../../../../../platform/database/migrations/', import.meta.url),
);
const sql = readdirSync(migrations)
  .filter((name) => name.includes('_engagement-'))
  .sort()
  .map((name) => readFileSync(`${migrations}${name}`, 'utf8'))
  .join('\n');
const tables = [...sql.matchAll(/^CREATE TABLE (engagement\.[a-z_]+) \(/gm)].map((m) => m[1] ?? '');
const engagement = RETENTION_CLASSES.filter((entry) => entry.table.startsWith('engagement.'));

describe('FIX-ENG-001 D-13, FIX-ENG-004 D-13: one retention class per engagement table', () => {
  test('the migrations create the ten tables (eight of FIX-ENG-001, the erasure tombstones of FIX-ENG-004, the email send claims of FIX-ENG-006) the two of FIX-ENG-007 and the two of FIX-ENG-008', () => {
    expect(tables).toHaveLength(14);
    expect(tables).toContain('engagement.referrals');
    expect(tables).toContain('engagement.referral_attributions');
    expect(tables).toContain('engagement.promotional_sends');
    expect(tables).toContain('engagement.marketing_opt_out_requests');
    expect(tables).toContain('engagement.erasure_intents');
    expect(tables).toContain('engagement.email_send_claims');
  });

  test('every table has exactly one class, and every engagement class names a table of the migrations', () => {
    for (const table of tables) {
      expect(
        engagement.filter((entry) => entry.table === table),
        table,
      ).toHaveLength(1);
    }
    expect(engagement.map((entry) => entry.table).sort()).toEqual([...tables].sort());
  });

  test('every record class is deferred and blocked by OD-W7-14; the key class is active with 30 days', () => {
    for (const entry of engagement) {
      expect(entry.owner, entry.id).toBe('@fixora/domain-engagement');
      expect(entry.id, entry.id).toMatch(/^engagement-/);
      if (entry.table === 'engagement.aggregate_operations') {
        expect(entry.status, entry.id).toBe('active');
        if (entry.status === 'active') {
          expect(entry.window).toEqual({ days: 30 });
          expect(entry.operation).toBe('ENGAGEMENT_AGGREGATE_OPERATION_RETENTION');
        }
        continue;
      }
      expect(entry.status, entry.id).toBe('deferred');
      if (entry.status === 'deferred') expect(entry.blockedBy, entry.id).toMatch(/OD-W7-14/);
    }
  });

  test('each class carries the classification of its table comment', () => {
    for (const entry of engagement) {
      const comment = new RegExp(
        `COMMENT ON TABLE ${entry.table.replace('.', '\\.')} IS '([A-Z]+):`,
      ).exec(sql)?.[1];
      expect(entry.classification, entry.id).toBe(comment);
    }
  });
});
