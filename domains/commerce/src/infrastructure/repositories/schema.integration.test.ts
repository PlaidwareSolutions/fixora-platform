import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  DISPUTE_STATUSES,
  OPERATION_AGGREGATES,
  PAYMENT_STATES,
  PAYOUT_STATES,
  RECONCILIATION_ITEM_STATUSES,
  REFUND_STATUSES,
} from '../../domain/value-objects/vocabulary.js';
import { useTestDatabase } from './commerce.test-support.js';

/**
 * AC-1 to AC-4 and AC-6 of FIX-COM-001 against a real PostgreSQL: migration `0055` creates the
 * twelve entities and the idempotency table, every amount column follows ADR-0018 (M-4 to M-6), no
 * column could hold card, bank or tax data, no foreign key crosses a schema, every table has exactly
 * the columns the plan names, and every vocabulary equals its named CHECK.
 */
const ENTITY_TABLES = Object.freeze({
  Payment: 'payments',
  PaymentAuthorization: 'payment_authorizations',
  PaymentCapture: 'payment_captures',
  PlatformFee: 'platform_fees',
  PayeeAmount: 'payee_amounts',
  ProcessingFee: 'processing_fees',
  Refund: 'refunds',
  Dispute: 'disputes',
  Payout: 'payouts',
  PayoutAdjustment: 'payout_adjustments',
  ReconciliationItem: 'reconciliation_items',
  ProviderEvent: 'provider_events',
  CustomerPaymentProfileReference: 'customer_payment_profile_references',
} as const);

/** ADR-0018 M-6: the bound of every amount, as PostgreSQL prints it in a CHECK. */
const BOUND = '9007199254740991';

/** Every amount column of the plan, with its range: a magnitude, a non-negative or a signed amount. */
const AMOUNT_COLUMNS: Readonly<Record<string, 'positive' | 'non-negative' | 'signed'>> = {
  'payment_authorizations.amount_minor': 'positive',
  'payment_captures.amount_minor': 'positive',
  'platform_fees.basis_minor': 'positive',
  'platform_fees.amount_minor': 'non-negative',
  'payee_amounts.basis_minor': 'positive',
  'payee_amounts.platform_fee_minor': 'non-negative',
  'payee_amounts.amount_minor': 'non-negative',
  'refunds.amount_minor': 'positive',
  'refund_confirmations.amount_minor': 'positive',
  'found_refunds.amount_minor': 'positive',
  'refund_outside_records.amount_minor': 'positive',
  'refund_fee_readings.taken_minor': 'non-negative',
  'refund_fee_readings.returned_minor': 'non-negative',
  'disputes.amount_minor': 'positive',
  'dispute_check_returns.amount_minor': 'non-negative',
  'payouts.amount_minor': 'positive',
  'payouts.payee_share_minor': 'non-negative',
  'payouts.processing_fee_minor': 'non-negative',
  'processing_fees.amount_minor': 'non-negative',
  'payout_adjustments.amount_minor': 'signed',
  'reconciliation_items.difference_minor': 'signed',
  // FIX-COM-002 (migration 0071): the amount a command asked the provider for
  'provider_call_intents.amount_minor': 'positive',
  // FIX-COM-005 box 4 (migration 0169): the hold, the most of it that could be charged, and the amount
  'kept_hold_charges.hold_minor': 'positive',
  'kept_hold_charges.chargeable_minor': 'positive',
  'kept_hold_charges.amount_minor': 'positive',
  // FIX-COM-004 Part 2 (migration 0092): the amount a provider reported in a webhook fact
  'provider_event_fact_amounts.amount_minor': 'positive',
  // FIX-COM-002 Part 3 (migration 0117): the payout amount a person's release asked the provider for
  'payout_release_intents.amount_minor': 'positive',
  // FIX-COM-005 box 4: the amount of a payout found in the provider's own list
  'found_payouts.amount_minor': 'positive',
};

describe('FIX-COM-001 AC-1 to AC-4, AC-6: the commerce schema', () => {
  const { inTx } = useTestDatabase(testing, { beforeAll, afterAll });
  const rows = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    inTx(
      async (tx) =>
        (await tx.query<T & Record<string, never>>(sql, params as never[])).rows as unknown as T[],
    );
  const definitionOf = async (constraint: string): Promise<string> => {
    const [row] = await rows<{ def: string }>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
       WHERE conname = $1 AND connamespace = 'commerce'::regnamespace`,
      [constraint],
    );
    expect(row, constraint).toBeDefined();
    return row?.def ?? '';
  };
  const literalsOf = async (constraint: string): Promise<string[]> =>
    [...(await definitionOf(constraint)).matchAll(/'([^']+)'::text/g)]
      .map((m) => m[1] ?? '')
      .sort();
  const columns = () =>
    rows<{ table_name: string; column_name: string; data_type: string; is_nullable: string }>(
      `SELECT table_name, column_name, data_type, is_nullable FROM information_schema.columns
       WHERE table_schema = 'commerce'`,
    );

  test('every entity of specification section 3 in Wave 6 has its table, and the idempotency table exists; no membership table (W6-C7)', async () => {
    const tables = (
      await rows<{ table_name: string }>(
        `SELECT table_name FROM information_schema.tables WHERE table_schema = 'commerce'`,
      )
    ).map((r) => r.table_name);
    // FIX-COM-002 adds the provider-call intents (migration 0071), a record of what was asked
    expect(tables.sort()).toEqual(
      [
        ...Object.values(ENTITY_TABLES),
        'aggregate_operations',
        'provider_call_intents',
        // FIX-COM-004 Part 1 (migration 0082): the records of consumed facts
        'payout_claim_holds',
        'work_order_service_facts',
        // FIX-COM-004 Part 2 (migration 0092): the fact a webhook carried and its amount
        'provider_event_facts',
        'provider_event_fact_amounts',
        'reconciliation_item_operations',
        // FIX-COM-004 Part 3 (migration 0113): the provider sweep's records
        'provider_event_fact_sweeps',
        'provider_call_read_attempts',
        // G-COM-005-2 (migration 0149): the provider sweep's failed attempts on a kept dispute
        'provider_event_fact_sweep_failures',
        // G-COM-005-5 (migration 0161): what a staff check of a payment's disputes found
        'dispute_checks',
        // G-COM-005-16 (migration 0175): what the bank gave back, as such a check showed it
        'dispute_check_returns',
        // FIX-COM-002 Part 3 (migration 0117): the payee references and the release intents
        'payee_provider_references',
        'payout_release_intents',
        // G-COM-005-9 (migration 0153): a second person's requests to send a release again
        'payout_release_repeats',
        // G-COM-002-1 (migration 0134): the asks of a payer's customer reference
        'customer_reference_intents',
        // FIX-COM-002 Part 11 (migration 0146): the asks of a payee's provider account
        'payee_onboarding_intents',
        // G-COM-002-31 (migration 0162): the failures in a row of a scheduled check
        'check_failures',
        // FIX-COM-005 box 4 (migration 0169): decisions about a kept hold, and a false report set aside
        'kept_hold_charges',
        'kept_hold_decisions',
        'false_charge_reviews',
        // FIX-COM-005 box 4: how an alert about money ended outside Fixora, by two people
        'item_settlements',
        // FIX-COM-005 box 4 (migration 0199): a payout that the provider never reported
        'payout_list_checks',
        'found_payouts',
        // G-COM-006-1 (migration 0202): what the provider showed of a hold that is not charged yet
        'hold_looks',
        'request_confirmers',
        // FIX-COM-005 box 2 (migration 0172)
        'refund_checks',
        // G-COM-002-16 (migration 0173)
        'not_taken_reads',
        // G-COM-005-15: the holds that such a read showed
        'not_taken_read_holds',
        'not_taken_confirmations',
        // FIX-COM-005 box 4: the checks of a payout whose reports contradict each other
        'payout_outcome_reviews',
        // G-COM-002-7: what the provider said about a company's account
        'payee_status_readings',
        'payee_status_items',
        // G-COM-006-3: the provider's events nobody could read
        'unreadable_provider_events',
        // G-COM-005-17 (migration 0183)
        'refund_confirmations',
        // G-COM-005-37 (migration 0184)
        'refund_take_backs',
        // FIX-COM-005 box 4 (migration 0190)
        'found_refunds',
        'found_refund_records',
        'found_refund_looks',
        // G-COM-005-42 (migration 0193)
        'found_refund_take_backs',
        // G-COM-005-40
        'refund_outside_records',
        'refund_outside_decisions',
        // G-COM-005-41
        'refund_fee_readings',
        // OD-COM-002-06 (migration 0185)
        'payee_setup_people',
      ].sort(),
    );
    expect(tables.some((name) => /subscription|membership|entitlement/.test(name))).toBe(false);
  });

  test('AC-3: every *_minor column is bigint NOT NULL with a named CHECK of exactly the M-6 range of its kind', async () => {
    const all = await columns();
    const minor = all.filter((c) => c.column_name.endsWith('_minor'));
    expect(minor.map((c) => `${c.table_name}.${c.column_name}`).sort()).toEqual(
      Object.keys(AMOUNT_COLUMNS).sort(),
    );
    for (const column of minor) {
      const name = `${column.table_name}.${column.column_name}`;
      expect(column.data_type, name).toBe('bigint');
      expect(column.is_nullable, name).toBe('NO');
      const def = await definitionOf(`${column.table_name}_${column.column_name}_check`);
      const kind = AMOUNT_COLUMNS[name];
      if (kind === 'positive')
        expect(def, name).toContain(`>= 1) AND (${column.column_name} <= '${BOUND}'`);
      if (kind === 'non-negative')
        expect(def, name).toContain(`>= 0) AND (${column.column_name} <= '${BOUND}'`);
      if (kind === 'signed')
        expect(def, name).toContain(
          `>= '-${BOUND}'::bigint) AND (${column.column_name} <= '${BOUND}'`,
        );
    }
    // the two signed columns, and only they, allow a negative; only the adjustment refuses zero
    expect(await definitionOf('payout_adjustments_amount_minor_check')).toContain('<> 0');
  });

  test('AC-3: no column of a money name is a float, numeric, integer or money type, and no money-typed column exists at all', async () => {
    const all = await columns();
    const moneyName = /(^|_)(amount|price|fee|minor)(_|$)/;
    const forbidden = ['real', 'double precision', 'numeric', 'integer', 'smallint', 'money'];
    for (const column of all.filter((c) => moneyName.test(c.column_name))) {
      expect(forbidden, `${column.table_name}.${column.column_name}`).not.toContain(
        column.data_type,
      );
    }
    expect(all.filter((c) => c.data_type === 'money')).toEqual([]);
    // the one integer near money is a rate in basis points (M-10), never an amount
    expect(
      all
        .filter((c) => c.data_type === 'integer')
        .map((c) => `${c.table_name}.${c.column_name}`)
        .sort(),
    ).toEqual(
      [
        // G-COM-005-5: how many reports a staff check had seen, never an amount
        'dispute_checks.known_reports',
        'payment_authorizations.sequence_number',
        'payments.version',
        'payouts.version',
        'platform_fees.policy_version',
        'platform_fees.rate_bps',
        // FIX-COM-002: the fee policy version and rate a capture took (migration 0071)
        'provider_call_intents.split_policy_version',
        'provider_call_intents.split_rate_bps',
        // FIX-COM-004 Part 3 (migration 0113): an examination's number, never an amount
        'provider_call_read_attempts.attempt',
        // G-COM-005-2 (migration 0149): a failed attempt's number, never an amount
        'provider_event_fact_sweep_failures.attempt',
        // FIX-COM-002 Part 3 (migration 0117): the release rule version a release used
        'payout_release_intents.rule_policy_version',
        // G-COM-005-9 (migration 0153): a repeat's number, never an amount
        'payout_release_repeats.sequence_number',
        // the call's attempts when a repeat was asked, never an amount
        'payout_release_repeats.after_attempt',
        // G-COM-002-31 (migration 0162): failures in a row, never an amount
        'check_failures.failures',
        'reconciliation_items.version',
      ].sort(),
    );
  });

  test('AC-3: every table holding an amount has one currency column with the format CHECK and the separately named supported CHECK (M-5)', async () => {
    const all = await columns();
    const withAmounts = [
      ...new Set(all.filter((c) => c.column_name.endsWith('_minor')).map((c) => c.table_name)),
    ];
    for (const table of [...withAmounts, 'payments']) {
      const currency = all.filter(
        (c) => c.table_name === table && c.column_name.includes('currency'),
      );
      expect(
        currency.map((c) => [c.column_name, c.data_type, c.is_nullable]),
        table,
      ).toEqual([['currency', 'text', 'NO']]);
      expect(await definitionOf(`${table}_currency_check`), table).toContain("'^[A-Z]{3}$'");
      expect(await literalsOf(`${table}_currency_supported`), table).toEqual(['USD']);
    }
  });

  test('AC-3: every child of a payment references (payment_id, currency) and every adjustment (payout_id, currency): a mixed-currency pair is refused (M-5)', async () => {
    const keys = await rows<{ conname: string; def: string }>(
      `SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
       WHERE contype = 'f' AND connamespace = 'commerce'::regnamespace`,
    );
    const def = (name: string) => keys.find((k) => k.conname === name)?.def;
    for (const table of [
      'payment_authorizations',
      'payment_captures',
      'platform_fees',
      'processing_fees',
      'refunds',
      'disputes',
    ]) {
      expect(def(`${table}_payment_fkey`), table).toBe(
        'FOREIGN KEY (payment_id, currency) REFERENCES commerce.payments(id, currency)',
      );
    }
    expect(def('payee_amounts_payment_fkey')).toBe(
      'FOREIGN KEY (payment_id, currency, payee_organization_id) REFERENCES commerce.payments(id, currency, payee_organization_id)',
    );
    expect(def('payout_adjustments_payout_fkey')).toBe(
      'FOREIGN KEY (payout_id, currency) REFERENCES commerce.payouts(id, currency)',
    );
    expect(def('platform_fees_capture_fkey')).toBe(
      'FOREIGN KEY (payment_capture_id, payment_id, currency, basis_minor) REFERENCES commerce.payment_captures(id, payment_id, currency, amount_minor)',
    );
    // M-12: the basis is the approved price the authorization of the named scope version holds
    expect(def('platform_fees_approved_price_fkey')).toBe(
      'FOREIGN KEY (approved_price_authorization_id, payment_id, currency, scope_version_id, basis_minor) REFERENCES commerce.payment_authorizations(id, payment_id, currency, scope_version_id, amount_minor)',
    );
    // FIX-COM-005 box 4: but for a decided charge, whose basis is exactly the decided amount
    expect(def('platform_fees_kept_hold_charge_fkey')).toBe(
      'FOREIGN KEY (kept_hold_charge_id, payment_id, currency, payment_authorization_id, scope_version_id, basis_minor) REFERENCES commerce.kept_hold_charges(id, payment_id, currency, payment_authorization_id, scope_version_id, amount_minor)',
    );
    // D-29: a payout is held to the share and to the processing fee of the same capture
    expect(def('payouts_payee_amount_fkey')).toBe(
      'FOREIGN KEY (payee_amount_id, payment_id, currency, payment_capture_id, payee_organization_id, payee_share_minor) REFERENCES commerce.payee_amounts(id, payment_id, currency, payment_capture_id, payee_organization_id, amount_minor)',
    );
    expect(def('payouts_processing_fee_fkey')).toBe(
      'FOREIGN KEY (processing_fee_id, payment_id, currency, payment_capture_id, processing_fee_minor) REFERENCES commerce.processing_fees(id, payment_id, currency, payment_capture_id, amount_minor)',
    );
    expect(def('processing_fees_capture_fkey')).toBe(
      'FOREIGN KEY (payment_capture_id, payment_id, currency) REFERENCES commerce.payment_captures(id, payment_id, currency)',
    );
    expect(def('disputes_payment_provider_fkey')).toBe(
      'FOREIGN KEY (payment_id, provider) REFERENCES commerce.payments(id, provider)',
    );
  });

  test('M-12: the fee is held to round down and the payee share to exactly the rest', async () => {
    expect(await definitionOf('platform_fees_round_down_check')).toBe(
      'CHECK (((amount_minor)::numeric = div(((basis_minor)::numeric * (rate_bps)::numeric), (10000)::numeric)))',
    );
    expect(await definitionOf('payee_amounts_rest_check')).toBe(
      'CHECK ((amount_minor = (basis_minor - platform_fee_minor)))',
    );
    expect(await definitionOf('payouts_net_check')).toBe(
      'CHECK ((amount_minor = (payee_share_minor - processing_fee_minor)))',
    );
    expect(await definitionOf('platform_fees_rate_bps_check')).toBe(
      'CHECK (((rate_bps >= 0) AND (rate_bps <= 10000)))',
    );
  });

  test('AC-4: no column is named for a card number, security code, card expiry, bank account, routing number or tax identifier; no tax, payload or free-text column (D-13, D-17)', async () => {
    const names = (await columns()).map((c) => c.column_name);
    const forbidden =
      /(^|_)(card|pan|cvv|cvc|csc|security|expiry|exp|bank|account|iban|routing|aba|swift|bic|ssn|ein|tin|itin|tax|vat|payload|body|raw|note|notes|reason|description|comment|text|method)(_|$)/;
    expect(names.filter((name) => forbidden.test(name))).toEqual([]);
  });

  test('no column stores a rate default, a minimum, a cap, a threshold, a window, a schedule, a role or a membership (D-17)', async () => {
    const names = (await columns()).map((c) => c.column_name);
    const forbidden =
      /(^|_)(minimum|min|maximum|max|cap|limit|threshold|window|deadline|schedule|frequency|ttl|duration|expires|eligible_at|review|role|permission|membership|subscription|entitlement|technician)(_|$)/;
    expect(names.filter((name) => forbidden.test(name))).toEqual([]);
    for (const column of await rows<{
      table_name: string;
      column_name: string;
      column_default: string | null;
    }>(
      `SELECT table_name, column_name, column_default FROM information_schema.columns
       WHERE table_schema = 'commerce' AND column_name IN ('rate_bps', 'amount_minor', 'basis_minor')`,
    )) {
      expect(column.column_default, `${column.table_name}.${column.column_name}`).toBeNull();
    }
  });

  test('no foreign key leaves the commerce schema, and no other schema points into it (D-3)', async () => {
    const crossing = await rows<{ conname: string }>(
      `SELECT conname FROM pg_constraint
       WHERE contype = 'f'
         AND (connamespace = 'commerce'::regnamespace OR confrelid IN
              (SELECT oid FROM pg_class WHERE relnamespace = 'commerce'::regnamespace))
         AND (SELECT relnamespace FROM pg_class WHERE oid = conrelid) <>
             (SELECT relnamespace FROM pg_class WHERE oid = confrelid)`,
    );
    expect(crossing).toEqual([]);
  });

  test('a version column exists on the three aggregate roots and nowhere else (D-1)', async () => {
    const withVersion = (await columns())
      .filter((c) => c.column_name === 'version')
      .map((c) => c.table_name);
    expect(withVersion.sort()).toEqual(['payments', 'payouts', 'reconciliation_items']);
  });

  test('no row is seeded', async () => {
    const counts = await rows<{ total: string }>(
      `SELECT ((SELECT count(*) FROM commerce.payments) + (SELECT count(*) FROM commerce.payouts)
            + (SELECT count(*) FROM commerce.platform_fees)
            + (SELECT count(*) FROM commerce.aggregate_operations))::text AS total`,
    );
    expect(counts[0]?.total).toBe('0');
  });

  test('every vocabulary equals its named CHECK', async () => {
    const pairs: readonly (readonly [string, readonly string[]])[] = [
      ['payments_state_check', PAYMENT_STATES],
      ['payouts_state_check', PAYOUT_STATES],
      ['refunds_status_check', REFUND_STATUSES],
      ['disputes_status_check', DISPUTE_STATUSES],
      ['reconciliation_items_status_check', RECONCILIATION_ITEM_STATUSES],
      ['aggregate_operations_aggregate_type_check', OPERATION_AGGREGATES],
    ];
    for (const [constraint, values] of pairs) {
      expect(await literalsOf(constraint), constraint).toEqual([...values].sort());
    }
  });

  test('state, payee, reference and time fields used by operational queries are indexed (specification section 12)', async () => {
    const indexes = (
      await rows<{ indexdef: string }>(
        `SELECT indexdef FROM pg_indexes WHERE schemaname = 'commerce'`,
      )
    ).map((r) => r.indexdef);
    for (const leading of [
      'payments USING btree (work_order_id)',
      'payments USING btree (payee_organization_id, state)',
      'payments USING btree (state, state_changed_at)',
      'payments_provider_reference_key ON commerce.payments USING btree (provider, provider_payment_reference)',
      'payment_authorizations_sequence_key ON commerce.payment_authorizations USING btree (payment_id, sequence_number)',
      'payouts USING btree (payee_organization_id, state)',
      'payouts USING btree (state, state_changed_at)',
      'refunds USING btree (payment_id, status)',
      'disputes USING btree (status, opened_at)',
      'reconciliation_items USING btree (status, detected_at)',
      'provider_events_provider_event_key ON commerce.provider_events USING btree (provider, provider_event_id)',
      'aggregate_operations USING btree (recorded_at)',
      // PR #579 HIGH review, finding 4, as amended by migration 0144 (a staff member may retry a
      // failed payout): one OPEN release intent per payout, and the attempts of a payout in order
      'payout_release_intents_open_payout_key ON commerce.payout_release_intents USING btree (payout_id) WHERE (resolution IS NULL)',
      'payout_release_intents_payout_idx ON commerce.payout_release_intents USING btree (payout_id, asked_at, created_at, operation_id)',
    ]) {
      expect(
        indexes.some((i) => i.includes(leading)),
        leading,
      ).toBe(true);
    }
  });

  test('every table carries its classification comment; provider references, people and signed amounts are marked (D-18)', async () => {
    const comments = await rows<{ name: string; comment: string | null }>(
      `SELECT c.relname AS name, obj_description(c.oid) AS comment
       FROM pg_class c WHERE c.relnamespace = 'commerce'::regnamespace AND c.relkind = 'r'`,
    );
    // FIX-COM-004 Part 1: the two records of consumed facts (migration 0082); Part 2 two more (0092)
    // FIX-COM-004 Part 3: the provider sweep's two records (0113), ids, codes and instants only
    // FIX-COM-002 Part 3: the payee references and the release intents (0117), both CONFIDENTIAL
    // G-COM-002-1: the customer-reference asks (0134), CONFIDENTIAL
    // G-COM-005-2: the sweep's failed attempts on a kept dispute (0149), INTERNAL
    // G-COM-005-9: the repeats of a payout release (0153), CONFIDENTIAL
    // G-COM-005-5: the staff checks of a payment's disputes (0161), CONFIDENTIAL
    // G-COM-002-31: the failures in a row of a scheduled check (0162), INTERNAL
    // FIX-COM-005 box 4: a kept hold's charge and decision, and the check of a false report (0169), CONFIDENTIAL
    // G-COM-005-13: the staff checks of an earlier refund (0172), CONFIDENTIAL
    // G-COM-002-16: a request that never arrived (0173), CONFIDENTIAL
    // FIX-COM-005 box 4: the checks of a payout whose reports contradict each other, CONFIDENTIAL
    // G-COM-005-16: what a check of the disputes showed as given back by the bank (0175), CONFIDENTIAL
    // G-COM-002-7: the answers about a company's account, and the company of an item about one (0179), CONFIDENTIAL
    // G-COM-005-15: the holds that a read of every hold showed
    // G-COM-006-3: the provider's events nobody could read (0182), CONFIDENTIAL
    // G-COM-005-17: what two people settled about a refund (0183), CONFIDENTIAL
    // G-COM-005-37: a refund's record that two people took back (0184), CONFIDENTIAL
    // OD-COM-002-06: who set up a company's account (0185), CONFIDENTIAL
    // FIX-COM-005 box 4: a refund that Fixora never asked for, its record, and a later look that did not show it as
    // paid (0190), CONFIDENTIAL
    // G-COM-005-42: who took such a record back (0193), CONFIDENTIAL
    // G-COM-005-40: money given back outside the provider, and who confirmed it, CONFIDENTIAL
    // G-COM-005-41: the fee as the provider showed it beside a check (0192), CONFIDENTIAL
    // FIX-COM-005 box 4: what two people settled about an alert outside Fixora, and who confirmed a request (0198), CONFIDENTIAL
    // FIX-COM-005 box 4: the looks at the provider's list of payouts, and what they found (0199), CONFIDENTIAL
    // G-COM-006-1: the looks at the card holds that are not charged yet (0202), CONFIDENTIAL
    expect(comments).toHaveLength(57);
    for (const row of comments) {
      expect(row.comment, row.name).toMatch(
        row.name === 'aggregate_operations' ||
          row.name === 'work_order_service_facts' ||
          row.name === 'reconciliation_item_operations' ||
          row.name === 'provider_event_fact_sweeps' ||
          row.name === 'provider_call_read_attempts' ||
          row.name === 'provider_event_fact_sweep_failures' ||
          row.name === 'check_failures'
          ? /^INTERNAL:/
          : /^CONFIDENTIAL:/,
      );
    }
    const columnComments = await rows<{ name: string; comment: string | null }>(
      `SELECT c.relname || '.' || a.attname AS name, col_description(c.oid, a.attnum) AS comment
       FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
       WHERE c.relnamespace = 'commerce'::regnamespace AND c.relkind = 'r' AND a.attnum > 0
         AND col_description(c.oid, a.attnum) IS NOT NULL`,
    );
    expect(columnComments.map((r) => r.name).sort()).toEqual(
      [
        'payments.payer_user_id',
        'payments.provider_payment_reference',
        'payment_authorizations.provider_reference',
        'payment_captures.provider_reference',
        'refunds.provider_reference',
        'disputes.provider_reference',
        'payment_authorizations.scope_version_id',
        'platform_fees.scope_version_id',
        'processing_fees.provider_reference',
        'payouts.provider_payout_reference',
        'payout_adjustments.amount_minor',
        'provider_events.provider_event_id',
        'provider_events.provider_object_reference',
        'reconciliation_items.difference_minor',
        'reconciliation_items.resolved_by_user_id',
        'customer_payment_profile_references.payer_user_id',
        'customer_payment_profile_references.provider_customer_reference',
        // G-COM-002-1 (0134)
        'customer_payment_profile_references.payee_organization_id',
        'customer_reference_intents.payer_user_id',
        'customer_reference_intents.payee_organization_id',
        'customer_reference_intents.payee_provider_reference_id',
        'provider_call_intents.asked_by_user_id',
        'payee_provider_references.provider_payee_reference',
        // G-COM-005-2 (migration 0149)
        'provider_event_facts.disputed_reference',
        // G-COM-002-20 (0160): what the payout's own data names
        'provider_event_facts.named_request',
        // G-COM-002-20 part 3 (0188): the company whose provider account sent a payout report
        'provider_event_facts.payee_provider_reference_id',
        'payout_release_intents.asked_by_user_id',
        // G-COM-005-9 (migration 0153)
        'payout_release_repeats.released_by_user_id',
        'payout_release_repeats.asked_by_user_id',
        // FIX-COM-002 Part 11 (0146)
        'payee_onboarding_intents.payee_organization_id',
        'payee_onboarding_intents.asked_by_user_id',
        'payee_setup_people.payee_organization_id',
        'payee_setup_people.user_id',
        // FIX-COM-005 box 4 (0169)
        'kept_hold_decisions.proposed_by_user_id',
        'kept_hold_decisions.decided_by_user_id',
        'false_charge_reviews.read_by_user_id',
        'false_charge_reviews.confirmed_by_user_id',
        'item_settlements.stated_by_user_id',
        'item_settlements.confirmed_by_user_id',
        'found_payouts.provider_reference',
        'request_confirmers.confirmed_by_user_id',
        'refund_checks.read_by_user_id',
        'not_taken_reads.read_by_user_id',
        'not_taken_read_holds.provider_reference',
        'not_taken_confirmations.read_by_user_id',
        'not_taken_confirmations.confirmed_by_user_id',
        'payout_outcome_reviews.paid_reference',
        'payout_outcome_reviews.read_by_user_id',
        'payout_outcome_reviews.confirmed_by_user_id',
        'refund_confirmations.read_by_user_id',
        'refund_confirmations.confirmed_by_user_id',
        'refund_take_backs.read_by_user_id',
        'refund_take_backs.confirmed_by_user_id',
        'found_refunds.read_by_user_id',
        'found_refunds.provider_reference',
        'found_refund_records.provider_reference',
        'found_refund_records.read_by_user_id',
        'found_refund_records.confirmed_by_user_id',
        'found_refund_looks.read_by_user_id',
        'found_refund_take_backs.read_by_user_id',
        'found_refund_take_backs.recorded_by_user_id',
        'found_refund_take_backs.confirmed_by_user_id',
        'refund_outside_records.reference',
        'refund_outside_records.proposed_by_user_id',
        'refund_outside_decisions.proposed_by_user_id',
        'refund_outside_decisions.decided_by_user_id',
      ].sort(),
    );
    for (const row of columnComments) {
      // M-6: each signed column states its meaning of positive; every other marked column is never logged
      expect(row.comment, row.name).toMatch(
        row.name.endsWith('_minor')
          ? /^CONFIDENTIAL: signed .*positive/
          : /^CONFIDENTIAL: .*never logged/,
      );
    }
  });

  test('every table has EXACTLY the columns the plan names: nothing for a rule, a card or an open decision slips in', async () => {
    const expected: Readonly<Record<string, readonly string[]>> = {
      payments: [
        'id',
        'work_order_id',
        'payer_user_id',
        'payee_organization_id',
        'provider',
        'provider_payment_reference',
        'currency',
        'state',
        'state_changed_at',
        'version',
        'created_at',
        'updated_at',
        // migration 0175: charged after it had ended, beside the job's one live payment
        'beside_live',
      ],
      payment_authorizations: [
        'id',
        'payment_id',
        'currency',
        'sequence_number',
        'scope_version_id',
        'amount_minor',
        'provider_reference',
        'authorized_at',
        'created_at',
      ],
      payment_captures: [
        'id',
        'payment_id',
        'currency',
        'amount_minor',
        'provider_reference',
        'captured_at',
        'created_at',
      ],
      platform_fees: [
        'id',
        'payment_id',
        'currency',
        'payment_capture_id',
        'payment_authorization_id',
        'scope_version_id',
        'basis_minor',
        'rate_bps',
        'amount_minor',
        'policy_name',
        'policy_version',
        'computed_at',
        // FIX-COM-005 box 4 (migration 0169): the decided charge it was taken from; else the price's own hold
        'kept_hold_charge_id',
        'approved_price_authorization_id',
        'created_at',
      ],
      payee_amounts: [
        'id',
        'payment_id',
        'currency',
        'payee_organization_id',
        'payment_capture_id',
        'platform_fee_id',
        'basis_minor',
        'platform_fee_minor',
        'amount_minor',
        'created_at',
      ],
      refunds: [
        'id',
        'payment_id',
        'currency',
        'amount_minor',
        'status',
        'provider_reference',
        'requested_at',
        'completed_at',
        'failed_at',
        'replaces_refund_id',
        'created_at',
        'updated_at',
        'requested_no',
        'ended_no',
      ],
      processing_fees: [
        'id',
        'payment_id',
        'currency',
        'payment_capture_id',
        'amount_minor',
        'provider_reference',
        'recorded_at',
        'created_at',
      ],
      disputes: [
        'id',
        'payment_id',
        'currency',
        'amount_minor',
        'provider',
        'provider_reference',
        'status',
        'opened_at',
        'resolved_at',
        'outcome',
        'created_at',
        'updated_at',
      ],
      payouts: [
        'id',
        'payee_amount_id',
        'processing_fee_id',
        'payment_id',
        'payment_capture_id',
        'currency',
        'payee_organization_id',
        'payee_share_minor',
        'processing_fee_minor',
        'amount_minor',
        'provider',
        'provider_payout_reference',
        'state',
        'state_changed_at',
        'version',
        'created_at',
        'updated_at',
      ],
      payout_adjustments: [
        'id',
        'payout_id',
        'currency',
        'amount_minor',
        'recorded_at',
        'created_at',
      ],
      reconciliation_items: [
        'id',
        'kind',
        'payment_id',
        'payout_id',
        'provider_event_id',
        'currency',
        'difference_minor',
        'status',
        'detected_at',
        'resolved_by_user_id',
        'resolved_at',
        'version',
        'created_at',
        'updated_at',
        // G-COM-005-23 (migration 0188): the moment a person closed it
        'closed_at',
        // migration 0195: the order (G-COM-005-39)
        'opened_no',
        'closed_no',
      ],
      provider_events: [
        'id',
        'provider',
        'provider_event_id',
        'event_kind',
        'provider_object_reference',
        'payment_id',
        'payout_id',
        'occurred_at',
        'received_at',
        'created_at',
      ],
      customer_payment_profile_references: [
        'id',
        'payer_user_id',
        'provider',
        // G-COM-002-1 (0134; ADR-0021 SC-2 option A): the payee whose account holds the customer
        'payee_organization_id',
        'provider_customer_reference',
        'created_at',
      ],
      // G-COM-002-1 (0134): what a payer's card entry asked the provider for; no reference
      customer_reference_intents: [
        'operation_id',
        'payer_user_id',
        'provider',
        'payee_organization_id',
        'payee_provider_reference_id',
        'payment_id',
        'asked_at',
        'resolution',
        'resolved_at',
        'created_at',
        'updated_at',
      ],
      // FIX-COM-002 Part 11 (0146): what a staff member's onboarding start asked; no reference
      payee_setup_people: ['payee_organization_id', 'provider', 'user_id', 'first_at'],
      payee_onboarding_intents: [
        'operation_id',
        'payee_organization_id',
        'provider',
        'asked_by_user_id',
        'asked_at',
        'resolution',
        'resolved_at',
        'created_at',
        'updated_at',
      ],
      aggregate_operations: [
        'aggregate_type',
        'aggregate_id',
        'operation_id',
        'command',
        'recorded_at',
      ],
      // FIX-COM-002 (migration 0071): no payment method is kept (D-15)
      provider_call_intents: [
        'operation_id',
        'payment_id',
        'currency',
        'command',
        'provider_operation',
        'amount_minor',
        'scope_version_id',
        'payment_authorization_id',
        'refund_id',
        'split_policy_name',
        'split_policy_version',
        'split_rate_bps',
        // FIX-COM-005 box 4 (migration 0169): the staff decision it carries out, and that it was taken back
        'kept_hold_decision_id',
        'withdrawn_at',
        // G-HO-013-H5-1: only that another method was entered, never which one
        'entered_anew',
        'asked_by_user_id',
        'asked_at',
        'resolution',
        'resolved_at',
        'reconciliation_item_id',
        'created_at',
        'updated_at',
        // migration 0195: the order (G-COM-005-39)
        'asked_no',
        'changed_no',
      ],
      // FIX-COM-004 Part 1 (migration 0082): references and instants only
      payout_claim_holds: [
        'claim_id',
        'work_order_id',
        'service_request_id',
        'placed_event_id',
        'placed_at',
        'released_event_id',
        'released_at',
        'created_at',
        'updated_at',
      ],
      work_order_service_facts: [
        'kind',
        'subject_id',
        'work_order_id',
        'event_id',
        'occurred_at',
        'created_at',
      ],
      provider_event_facts: [
        'provider_event_id',
        'subject',
        'outcome',
        'echoed_operation_id',
        'ask_kind',
        'ask_operation_id',
        // FIX-COM-004 Part 3 (migration 0113, P3-D3): whether the provider echoed it
        'ask_operation_echoed',
        // G-COM-005-2 (migration 0149): what a dispute's webhook stated
        'dispute_stage',
        'disputed_reference',
        // G-COM-002-20 (migration 0160): the request a payout report's own data names
        'named_request',
        // G-COM-002-20 part 3 (migration 0188): the company whose account sent a payout report
        'payee_provider_reference_id',
        'needs_confirmation',
        'disposition',
        'reconciliation_item_id',
        'recorded_at',
        'created_at',
        // migration 0195: the order (G-COM-005-39)
        'stored_no',
      ],
      provider_event_fact_amounts: ['provider_event_id', 'currency', 'amount_minor', 'created_at'],
      reconciliation_item_operations: ['reconciliation_item_id', 'operation_id', 'created_at'],
      provider_event_fact_sweeps: [
        'provider_event_id',
        'restored_ask_kind',
        'restored_operation_id',
        'needs_confirmation',
        'settlement',
        'outcome',
        'awaiting_code',
        'reconciliation_item_id',
        'swept_at',
        'created_at',
      ],
      dispute_checks: [
        'id',
        'payment_id',
        'asked_by_user_id',
        'finding',
        'started_at',
        'known_reports',
        'created_at',
        // migration 0195: the order (G-COM-005-39)
        'started_no',
        'kept_no',
      ],
      dispute_check_returns: ['check_id', 'currency', 'amount_minor'],
      provider_event_fact_sweep_failures: [
        'provider_event_id',
        'attempt',
        'error_code',
        'failed_at',
        'created_at',
      ],
      provider_call_read_attempts: [
        'operation_id',
        'attempt',
        'phase',
        'outcome',
        'attempted_at',
        'created_at',
      ],
      // FIX-COM-002 Part 3 (plan P3-D4, P3-D7; migration 0117)
      payee_provider_references: [
        'id',
        'payee_organization_id',
        'provider',
        'provider_payee_reference',
        'recorded_at',
        'created_at',
      ],
      // G-COM-002-31 (migration 0162)
      check_failures: [
        'id',
        'check_name',
        'payout_id',
        'failures',
        'last_error_code',
        'counted_at',
        'created_at',
        'updated_at',
      ],
      // G-COM-005-9 (migration 0153)
      payout_release_repeats: [
        'id',
        'operation_id',
        'sequence_number',
        'released_by_user_id',
        'asked_by_user_id',
        'asked_at',
        'after_attempt',
        'resolution',
        'resolved_at',
        'reconciliation_item_id',
        'created_at',
        'updated_at',
      ],
      payout_release_intents: [
        'operation_id',
        'payout_id',
        'currency',
        'amount_minor',
        'payee_organization_id',
        'provider',
        'payee_provider_reference_id',
        'rule_policy_name',
        'rule_policy_version',
        'asked_by_user_id',
        'asked_at',
        'resolution',
        'resolved_at',
        'reconciliation_item_id',
        'created_at',
        'updated_at',
      ],
      // FIX-COM-005 box 4 (migration 0169): references, codes, instants and the three amounts; the reason is
      // in the audit record (D-17)
      kept_hold_charges: [
        'id',
        'payment_id',
        'currency',
        'payment_authorization_id',
        'scope_version_id',
        'hold_minor',
        'chargeable_minor',
        'amount_minor',
        'evidence_kind',
        'evidence_id',
        'charged_for',
        'proposed_audit_id',
        'created_at',
      ],
      payout_list_checks: [
        'id',
        'payee_provider_reference_id',
        'whole',
        'started_at',
        'created_at',
      ],
      found_payouts: [
        'id',
        'payee_provider_reference_id',
        'provider',
        'provider_reference',
        'operation_id',
        'shown',
        'currency',
        'amount_minor',
        'provider_occurred_at',
        'reconciliation_item_id',
        'created_at',
      ],
      hold_looks: [
        'id',
        'payment_authorization_id',
        'looked_no',
        'shown',
        'ends_at',
        'looked_at',
        'told',
        'reconciliation_item_id',
        'created_at',
      ],
      request_confirmers: [
        'id',
        'operation_id',
        'confirmed_by_user_id',
        'confirmed_at',
        'created_at',
      ],
      item_settlements: [
        'id',
        'reconciliation_item_id',
        'finding',
        'evidence',
        'status',
        'stated_by_user_id',
        'stated_at',
        'confirmed_by_user_id',
        'ended_at',
        'created_at',
      ],
      kept_hold_decisions: [
        'id',
        'payment_id',
        'outcome',
        'status',
        'kept_hold_charge_id',
        'proposed_by_user_id',
        'proposed_at',
        'decided_by_user_id',
        'decided_at',
        'one_person_allowed',
        'ended_at',
        'created_at',
        'updated_at',
      ],
      refund_checks: [
        'id',
        'provider_read_id',
        'payment_id',
        'operation_id',
        'read_by_user_id',
        'clear',
        'refunds_shown',
        'started_at',
        'created_at',
        // migration 0195: the order (G-COM-005-39)
        'started_no',
        'kept_no',
      ],
      not_taken_reads: [
        'id',
        'payment_id',
        'operation_id',
        'read_by_user_id',
        'nothing_taken',
        'hold_gone',
        'started_at',
        'created_at',
        // migration 0195: the order (G-COM-005-39)
        'started_no',
        'kept_no',
      ],
      not_taken_read_holds: ['read_id', 'provider_reference', 'created_at'],
      not_taken_confirmations: [
        'operation_id',
        'read_id',
        'read_by_user_id',
        'nothing_taken',
        'confirmed_by_user_id',
        'confirmed_at',
        // migration 0195: the order (G-COM-005-39)
        'confirmed_no',
      ],
      payee_status_readings: [
        'id',
        'payee_provider_reference_id',
        'status',
        'asked_at',
        'created_at',
      ],
      payee_status_items: [
        'reconciliation_item_id',
        'payee_organization_id',
        'provider',
        'created_at',
      ],
      unreadable_provider_events: [
        'provider',
        'provider_event_id',
        'event_type',
        'provider_payee_reference',
        'reconciliation_item_id',
        'created_at',
      ],
      payout_outcome_reviews: [
        'provider_read_id',
        'payout_id',
        'operation_id',
        'finding',
        'paid_reference',
        'read_at',
        'read_by_user_id',
        'confirmed_by_user_id',
        'confirmed_at',
        'created_at',
        // migration 0195: the order (G-COM-005-39)
        'started_no',
        'kept_no',
      ],
      refund_confirmations: [
        'refund_id',
        'payment_id',
        'provider_read_id',
        'read_by_user_id',
        'confirmed_by_user_id',
        'currency',
        'amount_minor',
        'confirmed_at',
      ],
      found_refunds: [
        'id',
        'refund_check_id',
        'payment_id',
        'read_by_user_id',
        'provider_reference',
        'currency',
        'amount_minor',
        'created_at',
      ],
      found_refund_records: [
        'found_refund_id',
        'payment_id',
        'read_by_user_id',
        'refund_id',
        'provider',
        'provider_reference',
        'confirmed_by_user_id',
        'recorded_at',
        // migration 0195: the order (G-COM-005-39)
        'recorded_no',
      ],
      found_refund_looks: [
        'refund_check_id',
        'payment_id',
        'read_by_user_id',
        'refund_id',
        'shown',
        'created_at',
        'id',
      ],
      found_refund_take_backs: [
        'refund_id',
        'found_refund_look_id',
        'payment_id',
        'read_by_user_id',
        'recorded_by_user_id',
        'confirmed_by_user_id',
        'shown',
        'completed_at',
        'taken_back_at',
        'confirmed_at',
      ],
      refund_fee_readings: [
        'refund_check_id',
        'currency',
        'taken_minor',
        'returned_minor',
        'created_at',
      ],
      refund_outside_records: [
        'id',
        'refund_id',
        'payment_id',
        'currency',
        'amount_minor',
        'given_back_on',
        'reference',
        'proposed_by_user_id',
        'proposed_at',
        'created_at',
      ],
      refund_outside_decisions: [
        'record_id',
        'refund_id',
        'proposed_by_user_id',
        'outcome',
        'decided_by_user_id',
        'decided_at',
        'created_at',
        'decided_no',
      ],
      refund_take_backs: [
        'provider_read_id',
        'refund_id',
        'payment_id',
        'operation_id',
        'read_by_user_id',
        'confirmed_by_user_id',
        'completed_at',
        'taken_back_at',
        'read_at',
        'confirmed_at',
        // migration 0195: the order (G-COM-005-39)
        'read_no',
        'confirmed_no',
      ],
      false_charge_reviews: [
        'provider_read_id',
        'payment_id',
        'operation_id',
        'read_at',
        'read_by_user_id',
        'confirmed_by_user_id',
        'confirmed_at',
        'created_at',
        // migration 0171: whether the provider showed a charge
        'result',
        // migration 0175: what the charge is for
        'job',
        // migration 0195: the order (G-COM-005-39)
        'read_no',
      ],
    };
    const byTable = new Map<string, string[]>();
    for (const { table_name, column_name } of await columns()) {
      byTable.set(table_name, [...(byTable.get(table_name) ?? []), column_name]);
    }
    expect([...byTable.keys()].sort()).toEqual(Object.keys(expected).sort());
    for (const [table, names] of Object.entries(expected)) {
      expect((byTable.get(table) ?? []).sort(), table).toEqual([...names].sort());
    }
  });

  test('every entity table refuses DELETE and TRUNCATE by a trigger of its own (D-12); the key table does not', async () => {
    const triggers = await rows<{ table_name: string; events: string }>(
      `SELECT c.relname AS table_name,
              coalesce(string_agg(CASE WHEN t.tgtype & 8 <> 0 THEN 'DELETE' END, ','), '') ||
              ',' || coalesce(string_agg(CASE WHEN t.tgtype & 32 <> 0 THEN 'TRUNCATE' END, ','), '')
                AS events
       FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
       WHERE c.relnamespace = 'commerce'::regnamespace AND NOT t.tgisinternal
       GROUP BY c.relname`,
    );
    const guarded = new Set(
      triggers
        .filter((t) => t.events.includes('DELETE') && t.events.includes('TRUNCATE'))
        .map((t) => t.table_name),
    );
    for (const table of Object.values(ENTITY_TABLES)) expect(guarded.has(table), table).toBe(true);
    expect(guarded.has('aggregate_operations')).toBe(false);
  });
});
