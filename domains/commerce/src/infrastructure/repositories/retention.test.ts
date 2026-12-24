import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { RETENTION_CLASSES } from '@fixora/platform-retention';
import { describe, expect, test } from 'vitest';

/**
 * FIX-COM-001 decision D-14 (OD-W6-14, FD-14 statement 8): every table the commerce migration
 * creates has exactly one retention class, owned by this package and deferred, so nothing in the
 * schema is ever expired by the job until a reviewed registry change activates its class. The
 * financial records wait for OD-W6-14 (counsel with a CPA): nothing is deleted. The idempotency
 * key's 30 days are decided but dark until FIX-COM-004 binds its operation. HONEST LIMIT: this test
 * cannot detect FIX-COM-004 never activating that class; the obligation is the FIX-COM-004 hand-off
 * of the plan (section 7).
 */
const migrations = fileURLToPath(
  new URL('../../../../../platform/database/migrations/', import.meta.url),
);
// FIX-COM-002: the provider-call intents (migration 0071) join the foundation's fourteen tables
const files = readdirSync(migrations).filter(
  (name) =>
    name.endsWith('_commerce-foundation.sql') ||
    name.endsWith('_commerce-provider-call-intents.sql') ||
    // FIX-COM-004 Part 1: the records of consumed facts (migration 0082)
    name.endsWith('_commerce-consumed-facts.sql') ||
    // FIX-COM-004 Part 2: the fact a webhook carried (migration 0092)
    name.endsWith('_commerce-provider-event-facts.sql') ||
    // FIX-COM-004 Part 3: the provider sweep's records (migration 0113)
    name.endsWith('_commerce-provider-fact-sweep.sql') ||
    // FIX-COM-002 Part 3: the payee references and the payout release intents (migration 0117)
    name.endsWith('_commerce-payout-release.sql') ||
    // G-COM-002-1: the asks of a payer's customer reference (migration 0134)
    name.endsWith('_commerce-payment-entry.sql') ||
    // FIX-COM-002 Part 11: the asks of a payee company's provider account (migration 0146)
    name.endsWith('_commerce-payee-onboarding.sql') ||
    // G-COM-005-2: the provider sweep's failed attempts on a kept dispute (migration 0149)
    name.endsWith('_commerce-early-dispute.sql'),
);
const sql = files.map((file) => readFileSync(`${migrations}${file}`, 'utf8')).join('\n');
const tables = [...sql.matchAll(/^CREATE TABLE (commerce\.[a-z_]+) \(/gm)].map((m) => m[1] ?? '');
const commerce = RETENTION_CLASSES.filter((entry) => entry.table.startsWith('commerce.'));

describe('FIX-COM-001 D-14: one deferred retention class per commerce table', () => {
  test('the nine commerce migrations create the twenty-seven tables', () => {
    expect(files).toHaveLength(9);
    expect(tables).toHaveLength(27);
  });

  test('every table has exactly one class, and every commerce class names a table of the migration', () => {
    for (const table of tables) {
      expect(
        commerce.filter((entry) => entry.table === table),
        table,
      ).toHaveLength(1);
    }
    expect(commerce.map((entry) => entry.table).sort()).toEqual([...tables].sort());
  });

  test('every commerce class is deferred, owned by this package and blocked by its decision', () => {
    for (const entry of commerce) {
      expect(entry.status, entry.id).toBe('deferred');
      expect(entry.owner, entry.id).toBe('@fixora/domain-commerce');
      expect(entry.id, entry.id).toMatch(/^commerce-/);
      if (entry.status !== 'deferred') continue;
      expect(entry.blockedBy, entry.id).toMatch(
        entry.table === 'commerce.aggregate_operations' ? /FIX-COM-004/ : /OD-W6-14/,
      );
    }
  });

  test('each class carries the classification of its table comment', () => {
    for (const entry of commerce) {
      const comment = new RegExp(
        `COMMENT ON TABLE ${entry.table.replace('.', '\\.')} IS '([A-Z]+):`,
      ).exec(sql)?.[1];
      expect(entry.classification, entry.id).toBe(comment);
    }
  });
});
