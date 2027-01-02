import { randomUUID } from 'node:crypto';

import type { AuditEventInput } from '@fixora/platform-audit';
import type { Transaction } from '@fixora/platform-database';
import { RETENTION_CLASSES } from '@fixora/platform-retention';
import { describe, expect, test } from 'vitest';

import { COMMERCE_SYSTEM_ACTORS } from './actors.js';
import type { CommerceConsumedEvent } from './consumers.js';
import {
  ACCOUNT_ERASURE_HELD_ACTION,
  COMMERCE_HELD_REPORT_CONSUMER,
  COMMERCE_HELD_REPORT_INTENT_CLAIM,
  type CommerceClaimOnce,
  type CommerceRetentionEntry,
  commerceHeldReport,
  createCommerceHeldReportConsumer,
  heldReportRequestOf,
  intentClaimKey,
} from './erasure-held-report.js';

/**
 * G-COM-DEL-1 (reporting half; plan `docs/implementation/G-COM-DEL-1-plan.md`): the Commerce held
 * report's builder and consumer, hermetic, in the shape shared with Service Execution and Operations.
 * The worker integration suite (`apps/worker/src/commerce-held-report.integration.test.ts`) proves
 * the row it writes through the real marker, that the report equals the `commerce` schema and that
 * no `commerce` row is touched.
 */
const RECORD_BLOCKER = 'OD-W6-14 periods (counsel with a CPA; FD-14 follow-up F-3)';
/** The registry's Commerce classes, in its order (platform/retention/src/registry.ts). */
const COMMERCE_TABLES = [
  ['commerce.payments', 'commerce-payment'],
  ['commerce.payment_authorizations', 'commerce-payment-authorization'],
  ['commerce.payment_captures', 'commerce-payment-capture'],
  ['commerce.platform_fees', 'commerce-platform-fee'],
  ['commerce.payee_amounts', 'commerce-payee-amount'],
  ['commerce.processing_fees', 'commerce-processing-fee'],
  ['commerce.refunds', 'commerce-refund'],
  ['commerce.disputes', 'commerce-dispute'],
  ['commerce.payouts', 'commerce-payout'],
  ['commerce.payout_adjustments', 'commerce-payout-adjustment'],
  ['commerce.reconciliation_items', 'commerce-reconciliation-item'],
  ['commerce.provider_events', 'commerce-provider-event'],
  ['commerce.customer_payment_profile_references', 'commerce-customer-payment-profile-reference'],
  ['commerce.provider_call_intents', 'commerce-provider-call-intent'],
  ['commerce.payout_claim_holds', 'commerce-payout-claim-hold'],
  ['commerce.work_order_service_facts', 'commerce-work-order-service-fact'],
  ['commerce.provider_event_facts', 'commerce-provider-event-fact'],
  ['commerce.provider_event_fact_amounts', 'commerce-provider-event-fact-amount'],
  ['commerce.reconciliation_item_operations', 'commerce-reconciliation-item-operation'],
  ['commerce.provider_event_fact_sweeps', 'commerce-provider-event-fact-sweep'],
  ['commerce.provider_call_read_attempts', 'commerce-provider-call-read-attempt'],
  // G-COM-005-2 (migration 0149)
  ['commerce.provider_event_fact_sweep_failures', 'commerce-provider-event-fact-sweep-failure'],
  // G-COM-005-5 (migration 0161)
  ['commerce.dispute_checks', 'commerce-dispute-check'],
  // G-COM-005-16 (migration 0175)
  ['commerce.dispute_check_returns', 'commerce-dispute-check-return'],
  // FIX-COM-002 Part 3 (P3-D15; migration 0117)
  ['commerce.payee_provider_references', 'commerce-payee-provider-reference'],
  ['commerce.payout_release_intents', 'commerce-payout-release-intent'],
  // G-COM-005-9 (migration 0153)
  ['commerce.payout_release_repeats', 'commerce-payout-release-repeat'],
  // G-COM-002-1 (migration 0134)
  ['commerce.customer_reference_intents', 'commerce-customer-reference-intent'],
  // FIX-COM-002 Part 11 (migration 0146)
  ['commerce.payee_onboarding_intents', 'commerce-payee-onboarding-intent'],
  // OD-COM-002-06 (migration 0185)
  ['commerce.payee_setup_people', 'commerce-payee-setup-person'],
  // G-COM-002-31 (migration 0162)
  ['commerce.check_failures', 'commerce-check-failure'],
  ['commerce.kept_hold_charges', 'commerce-kept-hold-charge'],
  ['commerce.kept_hold_decisions', 'commerce-kept-hold-decision'],
  ['commerce.false_charge_reviews', 'commerce-false-charge-review'],
  ['commerce.item_settlements', 'commerce-item-settlement'],
  ['commerce.payout_list_checks', 'commerce-payout-list-check'],
  ['commerce.found_payouts', 'commerce-found-payout'],
  ['commerce.hold_looks', 'commerce-hold-look'],
  ['commerce.request_confirmers', 'commerce-request-confirmer'],
  ['commerce.refund_checks', 'commerce-refund-check'],
  ['commerce.not_taken_reads', 'commerce-not-taken-read'],
  ['commerce.not_taken_read_holds', 'commerce-not-taken-read-hold'],
  ['commerce.not_taken_confirmations', 'commerce-not-taken-confirmation'],
  ['commerce.payout_outcome_reviews', 'commerce-payout-outcome-review'],
  ['commerce.payee_status_readings', 'commerce-payee-status-reading'],
  ['commerce.payee_status_items', 'commerce-payee-status-item'],
  ['commerce.unreadable_provider_events', 'commerce-unreadable-provider-event'],
  ['commerce.refund_confirmations', 'commerce-refund-confirmation'],
  ['commerce.refund_take_backs', 'commerce-refund-take-back'],
  ['commerce.found_refunds', 'commerce-found-refund'],
  ['commerce.found_refund_records', 'commerce-found-refund-record'],
  ['commerce.found_refund_looks', 'commerce-found-refund-look'],
  ['commerce.found_refund_take_backs', 'commerce-found-refund-take-back'],
  ['commerce.refund_outside_records', 'commerce-refund-outside-record'],
  ['commerce.refund_outside_decisions', 'commerce-refund-outside-decision'],
  ['commerce.refund_fee_readings', 'commerce-refund-fee-reading'],
  ['commerce.aggregate_operations', 'commerce-aggregate-operation'],
] as const;

const intentId = randomUUID();
const userId = randomUUID();
const TX = {
  query: () => Promise.reject(new Error('no statement may be sent')),
} as unknown as Transaction;

describe('G-COM-DEL-1: the Commerce held report builder', () => {
  test('the report is exactly the shared shape: every Commerce class in registry order, HELD with its blocker verbatim, the operation keys EXPIRES at 30 days', () => {
    expect(commerceHeldReport(RETENTION_CLASSES, { intentId, generation: 2 })).toEqual({
      report: 'account-erasure-held.v1',
      domain: 'commerce',
      intent_id: intentId,
      generation: 2,
      erased: 0,
      tables: COMMERCE_TABLES.map(([table, retention_class]) => ({
        table,
        retention_class,
        ...(retention_class === 'commerce-aggregate-operation'
          ? { disposition: 'EXPIRES', window: { days: 30 } }
          : { disposition: 'HELD', blocked_by: RECORD_BLOCKER }),
      })),
    });
  });

  test('the table list is derived from the registry: another owner is never listed, one class reports one table', () => {
    const report = commerceHeldReport(RETENTION_CLASSES, { intentId, generation: 1 });
    for (const entry of RETENTION_CLASSES.filter((e) => e.owner !== '@fixora/domain-commerce')) {
      expect(report.tables.map((t) => t.retention_class)).not.toContain(entry.id);
    }
    const [first] = RETENTION_CLASSES.filter((e) => e.owner === '@fixora/domain-commerce');
    if (first === undefined) throw new Error('no commerce class');
    expect(commerceHeldReport([first], { intentId, generation: 1 }).tables).toHaveLength(1);
  });

  test('an active class is EXPIRES with its window verbatim and no blocker', () => {
    const registry: CommerceRetentionEntry[] = [
      {
        id: 'commerce-fixture',
        owner: '@fixora/domain-commerce',
        table: 'commerce.fixture',
        status: 'active',
        window: { days: 30 },
      },
    ];
    expect(commerceHeldReport(registry, { intentId, generation: 1 }).tables).toEqual([
      {
        table: 'commerce.fixture',
        retention_class: 'commerce-fixture',
        disposition: 'EXPIRES',
        window: { days: 30 },
      },
    ]);
  });

  test('a registry with no Commerce class is a TypeError: a report never says nothing is held', () => {
    expect(() =>
      commerceHeldReport(
        RETENTION_CLASSES.filter((e) => e.owner !== '@fixora/domain-commerce'),
        { intentId, generation: 1 },
      ),
    ).toThrow(TypeError);
  });

  test('the request reader takes the intent, the generation and the user, lower-cased, or refuses', () => {
    expect(
      heldReportRequestOf({
        intent_id: intentId.toUpperCase(),
        generation: 3,
        user_id: userId.toUpperCase(),
      }),
    ).toEqual({ intentId, generation: 3, userId });
    for (const payload of [
      undefined,
      { intent_id: 'x', generation: 1, user_id: userId },
      { intent_id: intentId, generation: 1, user_id: 'x' },
      { intent_id: intentId, generation: 0, user_id: userId },
      { intent_id: intentId, generation: 1.5, user_id: userId },
    ]) {
      expect(() => heldReportRequestOf(payload)).toThrow(TypeError);
    }
  });

  test('the intent claim key is a version 5 uuid, stable for one intent and generation and different otherwise', () => {
    const key = intentClaimKey(intentId, 1);
    expect(key).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(intentClaimKey(intentId, 1)).toBe(key);
    expect(intentClaimKey(intentId, 2)).not.toBe(key);
    expect(intentClaimKey(randomUUID(), 1)).not.toBe(key);
  });
});

describe('G-COM-DEL-1: the Commerce held report consumer', () => {
  const event = (payload: Record<string, unknown>): CommerceConsumedEvent => ({
    event_id: randomUUID(),
    event_type: 'fixora.customer_identity.account_erasure_requested',
    event_version: 1,
    occurred_at: '2026-11-29T12:00:00.000Z',
    payload,
  });
  const payload = { intent_id: intentId, generation: 1, user_id: userId };

  function harness(outcome: 'applied' | 'duplicate' = 'applied') {
    const claims: { consumer: string; eventId: string }[] = [];
    const audits: AuditEventInput[] = [];
    const claimOnce: CommerceClaimOnce = async (tx, claim, work) => {
      claims.push({ ...claim });
      if (outcome === 'applied') await work(tx);
      return outcome;
    };
    const consumer = createCommerceHeldReportConsumer({
      audit: (_tx, input) => {
        audits.push(input);
        return Promise.resolve();
      },
      retention: RETENTION_CLASSES,
      claimOnce,
    });
    return { consumer, claims, audits };
  }

  test('is commerce.erasure-held-report on ACCOUNT_ERASURE_REQUESTED version 1', () => {
    const { consumer } = harness();
    expect([consumer.name, consumer.eventType, consumer.versions]).toEqual([
      COMMERCE_HELD_REPORT_CONSUMER,
      'fixora.customer_identity.account_erasure_requested',
      [1],
    ]);
  });

  test('one delivery: one intent claim on the intent and generation, one audit row in the shared shape, no statement of its own', async () => {
    const { consumer, claims, audits } = harness();
    expect(await consumer.handle(TX, event(payload))).toBe('applied');
    expect(claims).toEqual([
      { consumer: COMMERCE_HELD_REPORT_INTENT_CLAIM, eventId: intentClaimKey(intentId, 1) },
    ]);
    expect(audits).toEqual([
      {
        actor: { type: 'system', id: COMMERCE_SYSTEM_ACTORS['commerce.erasure-held-report'] },
        action: ACCOUNT_ERASURE_HELD_ACTION,
        resource: { type: 'user', id: userId },
        after: commerceHeldReport(RETENTION_CLASSES, { intentId, generation: 1 }),
      },
    ]);
  });

  test('a claim already taken for the intent and generation writes nothing and is skipped', async () => {
    const { consumer, audits } = harness('duplicate');
    expect(await consumer.handle(TX, event(payload))).toBe('skipped');
    expect(audits).toEqual([]);
  });

  test('a malformed payload throws before any claim or audit', async () => {
    const { consumer, claims, audits } = harness();
    await expect(consumer.handle(TX, event({ ...payload, user_id: 'nobody' }))).rejects.toThrow(
      TypeError,
    );
    expect([claims, audits]).toEqual([[], []]);
  });
});
