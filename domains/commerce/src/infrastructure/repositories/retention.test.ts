import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { RETENTION_CLASSES } from '@fixora/platform-retention';
import { describe, expect, test } from 'vitest';

/**
 * FIX-COM-001 decision D-14 (OD-W6-14, FD-14 statement 8): every table the commerce migration
 * creates has exactly one retention class, owned by this package. The financial records are deferred:
 * they wait for OD-W6-14 (counsel with a CPA) and nothing in them is deleted. The idempotency keys
 * alone are active, 30 days, since FIX-COM-004 Part 4, by the owner decision of 2026-12-24
 * (`owner-decision-2026-12-24-payment-operation-keys-30-days.md`), not by FD-14.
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
    name.endsWith('_commerce-early-dispute.sql') ||
    // G-COM-005-9: a second person sends a release again (migration 0153)
    name.endsWith('_commerce-payout-release-repeat.sql') ||
    // G-COM-005-5: the staff checks of a payment's disputes (migration 0161)
    name.endsWith('_commerce-dispute-checks.sql') ||
    // G-COM-002-31: the failures in a row of a scheduled check (migration 0162)
    name.endsWith('_commerce-check-failures.sql') ||
    // FIX-COM-005 box 4: the decisions about a kept hold and the check of a false report (migration 0169)
    name.endsWith('_commerce-kept-hold-decisions.sql') ||
    // G-COM-005-13: the staff checks of an earlier refund (migration 0172)
    name.endsWith('_commerce-refund-checks.sql') ||
    // G-COM-002-16: a request that never arrived (migration 0173)
    name.endsWith('_commerce-not-taken-reads.sql') ||
    // G-COM-005-15: the holds that such a read showed
    name.endsWith('_commerce-not-taken-read-holds.sql') ||
    // FIX-COM-005 box 4: the checks of a payout whose reports contradict each other
    name.endsWith('_commerce-payout-outcome-reviews.sql') ||
    // G-COM-005-16: what a check of the disputes showed as given back by the bank (migration 0175)
    name.endsWith('_commerce-charge-of-another-amount.sql') ||
    // G-COM-002-7: what the provider said about a company's account
    name.endsWith('_commerce-payee-status-readings.sql') ||
    // G-COM-006-3: the provider's events nobody could read
    name.endsWith('_commerce-unreadable-provider-events.sql') ||
    // OD-COM-002-06: who set up a company's account (migration 0185)
    name.endsWith('_commerce-payee-setup-people.sql') ||
    // G-COM-005-17: what two people settled about a refund (migration 0183)
    name.endsWith('_commerce-refund-confirmations.sql') ||
    // G-COM-005-37: a refund that failed after it was recorded as paid (migration 0184)
    name.endsWith('_commerce-refund-take-backs.sql') ||
    // FIX-COM-005 box 4: how two people ended an alert about money outside Fixora
    name.endsWith('_commerce-item-settlements.sql') ||
    // FIX-COM-005 box 4: a payout that the provider never reported
    name.endsWith('_commerce-payout-comparisons.sql') ||
    // G-COM-006-1: a card hold that is not charged yet, and its end
    name.endsWith('_commerce-hold-looks.sql') ||
    // FIX-COM-005 box 4: a refund that Fixora never asked for
    name.endsWith('_commerce-found-refunds.sql') ||
    // G-COM-005-42: one of them that failed after it was recorded
    name.endsWith('_commerce-found-refund-take-backs.sql') ||
    // G-COM-005-40: money given back outside the provider
    name.endsWith('_commerce-refund-outside-records.sql') ||
    // G-COM-005-41: Fixora's fee as the provider showed it
    name.endsWith('_commerce-refund-fee-readings.sql'),
);
const sql = files.map((file) => readFileSync(`${migrations}${file}`, 'utf8')).join('\n');
const tables = [...sql.matchAll(/^CREATE TABLE (commerce\.[a-z_]+) \(/gm)].map((m) => m[1] ?? '');
const commerce = RETENTION_CLASSES.filter((entry) => entry.table.startsWith('commerce.'));

describe('FIX-COM-001 D-14: one retention class per commerce table', () => {
  test('the thirty commerce migrations create the fifty-seven tables', () => {
    expect(files).toHaveLength(30);
    expect(tables).toHaveLength(57);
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

  test('every commerce class is owned by this package; all but the idempotency keys are deferred, blocked by OD-W6-14', () => {
    for (const entry of commerce) {
      expect(entry.owner, entry.id).toBe('@fixora/domain-commerce');
      expect(entry.id, entry.id).toMatch(/^commerce-/);
      if (entry.table === 'commerce.aggregate_operations') {
        expect(entry).toMatchObject({
          status: 'active',
          window: { days: 30 },
          source: 'Owner decision 2026-12-24, payment operation keys',
          operation: 'COMMERCE_AGGREGATE_OPERATION_RETENTION',
        });
        continue;
      }
      expect(entry.status, entry.id).toBe('deferred');
      if (entry.status !== 'deferred') continue;
      expect(entry.blockedBy, entry.id).toMatch(/OD-W6-14/);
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
