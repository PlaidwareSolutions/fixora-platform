/**
 * AC-01 (FIX-DATA-007): the real retention registry registers exactly the FD-14 statement 8 classes,
 * cites the founder decision for every active window with words that statement contains, and keeps
 * the two duplicate-check markers deferred with their reason and blocking decision. Runs under
 * `pnpm test` and `pnpm test:contract`.
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import { RETENTION_CLASSES } from './registry.js';
import { validateRetentionRegistry } from './validate.js';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const fd14 = readFileSync(
  join(repositoryRoot, 'docs', '01-business', 'founder-decisions', 'FD-14-retention-consent.md'),
  'utf8',
);
const statement8 = /^8\. \*\*Technical records\.\*\* (.+)$/m.exec(fd14)?.[1] ?? '';
const round15 = readFileSync(
  join(repositoryRoot, 'docs', '01-business', 'founder-decisions', 'founder-round-15.md'),
  'utf8',
);
/** The paragraph under the OD-ID-006-02 heading: the founder's words on the export file. */
const exportDecision = /^### OD-ID-006-02 [^\n]*DECIDED\n\n(.+)$/m.exec(round15)?.[1] ?? '';

/** G-SUP-DEL-1: the Supply classes OD-W3-09 covers (licence, insurance and background-check records). */
const SUPPLY_DOCUMENT_CLASSES: ReadonlySet<string> = new Set([
  'supply-background-check',
  'supply-credential',
  'supply-license',
  'supply-insurance-policy',
  'supply-evidence-object',
]);

describe('the real retention registry (FD-14 statement 8)', () => {
  test('is valid and lists the five classes in run order with their owner, status and classification', () => {
    expect(validateRetentionRegistry(RETENTION_CLASSES)).toEqual([]);
    expect(
      RETENTION_CLASSES.map((entry) => [
        entry.id,
        entry.status,
        entry.owner,
        entry.table,
        entry.classification,
      ]),
    ).toEqual([
      [
        'http-idempotency-key',
        'active',
        '@fixora/platform-idempotency',
        'platform.idempotency_records',
        'CONFIDENTIAL',
      ],
      [
        'delivered-outbox-event',
        'active',
        '@fixora/platform-outbox',
        'platform.outbox_events',
        'CONFIDENTIAL',
      ],
      [
        'resolved-job-failure',
        'active',
        '@fixora/platform-outbox',
        'platform.job_failures',
        'INTERNAL',
      ],
      [
        'consumer-dedupe-marker',
        'active',
        '@fixora/platform-idempotency',
        'platform.idempotency_records',
        'INTERNAL',
      ],
      [
        'supply-aggregate-operation',
        'active',
        '@fixora/domain-marketplace-supply',
        'supply.aggregate_operations',
        'INTERNAL',
      ],
      [
        'fulfillment-aggregate-operation',
        'active',
        '@fixora/domain-marketplace-fulfillment',
        'fulfillment.aggregate_operations',
        'INTERNAL',
      ],
      [
        'webhook-receipt-marker',
        'active',
        '@fixora/platform-idempotency',
        'platform.idempotency_records',
        'INTERNAL',
      ],
      [
        'other-webhook-receipt-marker',
        'deferred',
        '@fixora/platform-idempotency',
        'platform.idempotency_records',
        'INTERNAL',
      ],
      [
        'identity-privacy-export',
        'active',
        '@fixora/domain-customer-identity',
        'identity.export_requests',
        'RESTRICTED',
      ],
      [
        'diagnosis-raw-media',
        'deferred',
        '@fixora/domain-diagnosis-ai',
        'diagnosis.media_assets',
        'RESTRICTED',
      ],
      // FIX-SVC-001 D-14: every service table, deferred (OD-W5-11; the key class active since FIX-SVC-004)
      [
        'service-work-order',
        'deferred',
        '@fixora/domain-service-execution',
        'service.work_orders',
        'CONFIDENTIAL',
      ],
      [
        'service-technician-finding',
        'deferred',
        '@fixora/domain-service-execution',
        'service.technician_findings',
        'CONFIDENTIAL',
      ],
      [
        'service-scope-version',
        'deferred',
        '@fixora/domain-service-execution',
        'service.scope_versions',
        'CONFIDENTIAL',
      ],
      [
        'service-scope-confirmation',
        'deferred',
        '@fixora/domain-service-execution',
        'service.scope_confirmations',
        'INTERNAL',
      ],
      [
        'service-scope-change',
        'deferred',
        '@fixora/domain-service-execution',
        'service.scope_changes',
        'CONFIDENTIAL',
      ],
      [
        'service-work-task',
        'deferred',
        '@fixora/domain-service-execution',
        'service.work_tasks',
        'CONFIDENTIAL',
      ],
      [
        'service-installed-part',
        'deferred',
        '@fixora/domain-service-execution',
        'service.installed_parts',
        'CONFIDENTIAL',
      ],
      [
        'service-completion-evidence',
        'deferred',
        '@fixora/domain-service-execution',
        'service.completion_evidence',
        'RESTRICTED',
      ],
      [
        'service-technician-completion',
        'deferred',
        '@fixora/domain-service-execution',
        'service.technician_completions',
        'INTERNAL',
      ],
      [
        'service-customer-signoff',
        'deferred',
        '@fixora/domain-service-execution',
        'service.customer_signoffs',
        'CONFIDENTIAL',
      ],
      [
        'service-outcome',
        'deferred',
        '@fixora/domain-service-execution',
        'service.service_outcomes',
        'CONFIDENTIAL',
      ],
      [
        'service-rejection-path-choice',
        'deferred',
        '@fixora/domain-service-execution',
        'service.rejection_path_choices',
        'INTERNAL',
      ],
      // FIX-SVC-006 D-13: the scope version price and its lines (OD-W6-04 option A)
      [
        'service-scope-version-price',
        'deferred',
        '@fixora/domain-service-execution',
        'service.scope_version_prices',
        'CONFIDENTIAL',
      ],
      [
        'service-scope-version-price-line',
        'deferred',
        '@fixora/domain-service-execution',
        'service.scope_version_price_lines',
        'CONFIDENTIAL',
      ],
      // FIX-HO-014 Part 3: the homeowner's statement of a problem (OD-W7-07 option A)
      [
        'service-customer-concern',
        'deferred',
        '@fixora/domain-service-execution',
        'service.customer_concerns',
        'CONFIDENTIAL',
      ],
      // FIX-SVC-007 D-10: the records a person must look at, deferred (OD-W8-12)
      [
        'service-needs-person-record',
        'deferred',
        '@fixora/domain-service-execution',
        'service.needs_person_records',
        'INTERNAL',
      ],
      [
        'service-refused-completion',
        'deferred',
        '@fixora/domain-service-execution',
        'service.refused_completions',
        'INTERNAL',
      ],
      [
        'service-aggregate-operation',
        'active', // FIX-SVC-004 D-12
        '@fixora/domain-service-execution',
        'service.aggregate_operations',
        'INTERNAL',
      ],
      // FIX-COM-001 D-14: every commerce table, deferred (OD-W6-14; the key class until FIX-COM-004)
      [
        'commerce-payment',
        'deferred',
        '@fixora/domain-commerce',
        'commerce.payments',
        'CONFIDENTIAL',
      ],
      [
        'commerce-payment-authorization',
        'deferred',
        '@fixora/domain-commerce',
        'commerce.payment_authorizations',
        'CONFIDENTIAL',
      ],
      [
        'commerce-payment-capture',
        'deferred',
        '@fixora/domain-commerce',
        'commerce.payment_captures',
        'CONFIDENTIAL',
      ],
      [
        'commerce-platform-fee',
        'deferred',
        '@fixora/domain-commerce',
        'commerce.platform_fees',
        'CONFIDENTIAL',
      ],
      [
        'commerce-payee-amount',
        'deferred',
        '@fixora/domain-commerce',
        'commerce.payee_amounts',
        'CONFIDENTIAL',
      ],
      [
        'commerce-processing-fee',
        'deferred',
        '@fixora/domain-commerce',
        'commerce.processing_fees',
        'CONFIDENTIAL',
      ],
      [
        'commerce-refund',
        'deferred',
        '@fixora/domain-commerce',
        'commerce.refunds',
        'CONFIDENTIAL',
      ],
      [
        'commerce-dispute',
        'deferred',
        '@fixora/domain-commerce',
        'commerce.disputes',
        'CONFIDENTIAL',
      ],
      [
        'commerce-payout',
        'deferred',
        '@fixora/domain-commerce',
        'commerce.payouts',
        'CONFIDENTIAL',
      ],
      [
        'commerce-payout-adjustment',
        'deferred',
        '@fixora/domain-commerce',
        'commerce.payout_adjustments',
        'CONFIDENTIAL',
      ],
      [
        'commerce-reconciliation-item',
        'deferred',
        '@fixora/domain-commerce',
        'commerce.reconciliation_items',
        'CONFIDENTIAL',
      ],
      [
        'commerce-provider-event',
        'deferred',
        '@fixora/domain-commerce',
        'commerce.provider_events',
        'CONFIDENTIAL',
      ],
      [
        'commerce-customer-payment-profile-reference',
        'deferred',
        '@fixora/domain-commerce',
        'commerce.customer_payment_profile_references',
        'CONFIDENTIAL',
      ],
      // FIX-COM-002 (migration 0071)
      [
        'commerce-provider-call-intent',
        'deferred',
        '@fixora/domain-commerce',
        'commerce.provider_call_intents',
        'CONFIDENTIAL',
      ],
      // FIX-COM-004 Part 1 (migration 0082)
      [
        'commerce-payout-claim-hold',
        'deferred',
        '@fixora/domain-commerce',
        'commerce.payout_claim_holds',
        'CONFIDENTIAL',
      ],
      [
        'commerce-work-order-service-fact',
        'deferred',
        '@fixora/domain-commerce',
        'commerce.work_order_service_facts',
        'INTERNAL',
      ],
      // FIX-COM-004 Part 2 (migration 0092)
      [
        'commerce-provider-event-fact',
        'deferred',
        '@fixora/domain-commerce',
        'commerce.provider_event_facts',
        'CONFIDENTIAL',
      ],
      [
        'commerce-provider-event-fact-amount',
        'deferred',
        '@fixora/domain-commerce',
        'commerce.provider_event_fact_amounts',
        'CONFIDENTIAL',
      ],
      [
        'commerce-reconciliation-item-operation',
        'deferred',
        '@fixora/domain-commerce',
        'commerce.reconciliation_item_operations',
        'INTERNAL',
      ],
      [
        'commerce-provider-event-fact-sweep',
        'deferred',
        '@fixora/domain-commerce',
        'commerce.provider_event_fact_sweeps',
        'INTERNAL',
      ],
      [
        'commerce-provider-call-read-attempt',
        'deferred',
        '@fixora/domain-commerce',
        'commerce.provider_call_read_attempts',
        'INTERNAL',
      ],
      [
        'commerce-provider-event-fact-sweep-failure',
        'deferred',
        '@fixora/domain-commerce',
        'commerce.provider_event_fact_sweep_failures',
        'INTERNAL',
      ],
      // G-COM-005-5 (migration 0161)
      [
        'commerce-dispute-check',
        'deferred',
        '@fixora/domain-commerce',
        'commerce.dispute_checks',
        'CONFIDENTIAL',
      ],
      // G-COM-005-16 (migration 0175)
      [
        'commerce-dispute-check-return',
        'deferred',
        '@fixora/domain-commerce',
        'commerce.dispute_check_returns',
        'CONFIDENTIAL',
      ],
      [
        'commerce-payee-provider-reference',
        'deferred',
        '@fixora/domain-commerce',
        'commerce.payee_provider_references',
        'CONFIDENTIAL',
      ],
      [
        'commerce-payout-release-intent',
        'deferred',
        '@fixora/domain-commerce',
        'commerce.payout_release_intents',
        'CONFIDENTIAL',
      ],
      [
        'commerce-payout-release-repeat',
        'deferred',
        '@fixora/domain-commerce',
        'commerce.payout_release_repeats',
        'CONFIDENTIAL',
      ],
      [
        'commerce-customer-reference-intent',
        'deferred',
        '@fixora/domain-commerce',
        'commerce.customer_reference_intents',
        'CONFIDENTIAL',
      ],
      [
        'commerce-payee-onboarding-intent',
        'deferred',
        '@fixora/domain-commerce',
        'commerce.payee_onboarding_intents',
        'CONFIDENTIAL',
      ],
      [
        'commerce-payee-setup-person',
        'deferred',
        '@fixora/domain-commerce',
        'commerce.payee_setup_people',
        'CONFIDENTIAL',
      ],
      [
        'commerce-check-failure',
        'deferred',
        '@fixora/domain-commerce',
        'commerce.check_failures',
        'INTERNAL',
      ],
      // FIX-COM-005 box 4 (migration 0169)
      [
        'commerce-kept-hold-charge',
        'deferred',
        '@fixora/domain-commerce',
        'commerce.kept_hold_charges',
        'CONFIDENTIAL',
      ],
      [
        'commerce-kept-hold-decision',
        'deferred',
        '@fixora/domain-commerce',
        'commerce.kept_hold_decisions',
        'CONFIDENTIAL',
      ],
      [
        'commerce-false-charge-review',
        'deferred',
        '@fixora/domain-commerce',
        'commerce.false_charge_reviews',
        'CONFIDENTIAL',
      ],
      [
        'commerce-item-settlement',
        'deferred',
        '@fixora/domain-commerce',
        'commerce.item_settlements',
        'CONFIDENTIAL',
      ],
      [
        'commerce-payout-list-check',
        'deferred',
        '@fixora/domain-commerce',
        'commerce.payout_list_checks',
        'CONFIDENTIAL',
      ],
      [
        'commerce-found-payout',
        'deferred',
        '@fixora/domain-commerce',
        'commerce.found_payouts',
        'CONFIDENTIAL',
      ],
      [
        'commerce-hold-look',
        'deferred',
        '@fixora/domain-commerce',
        'commerce.hold_looks',
        'CONFIDENTIAL',
      ],
      [
        'commerce-request-confirmer',
        'deferred',
        '@fixora/domain-commerce',
        'commerce.request_confirmers',
        'CONFIDENTIAL',
      ],
      [
        'commerce-refund-check',
        'deferred',
        '@fixora/domain-commerce',
        'commerce.refund_checks',
        'CONFIDENTIAL',
      ],
      [
        'commerce-not-taken-read',
        'deferred',
        '@fixora/domain-commerce',
        'commerce.not_taken_reads',
        'CONFIDENTIAL',
      ],
      [
        'commerce-not-taken-read-hold',
        'deferred',
        '@fixora/domain-commerce',
        'commerce.not_taken_read_holds',
        'CONFIDENTIAL',
      ],
      [
        'commerce-not-taken-confirmation',
        'deferred',
        '@fixora/domain-commerce',
        'commerce.not_taken_confirmations',
        'CONFIDENTIAL',
      ],
      [
        'commerce-payout-outcome-review',
        'deferred',
        '@fixora/domain-commerce',
        'commerce.payout_outcome_reviews',
        'CONFIDENTIAL',
      ],
      [
        'commerce-payee-status-reading',
        'deferred',
        '@fixora/domain-commerce',
        'commerce.payee_status_readings',
        'CONFIDENTIAL',
      ],
      [
        'commerce-payee-status-item',
        'deferred',
        '@fixora/domain-commerce',
        'commerce.payee_status_items',
        'CONFIDENTIAL',
      ],
      [
        'commerce-unreadable-provider-event',
        'deferred',
        '@fixora/domain-commerce',
        'commerce.unreadable_provider_events',
        'CONFIDENTIAL',
      ],
      [
        'commerce-refund-confirmation',
        'deferred',
        '@fixora/domain-commerce',
        'commerce.refund_confirmations',
        'CONFIDENTIAL',
      ],
      [
        'commerce-refund-take-back',
        'deferred',
        '@fixora/domain-commerce',
        'commerce.refund_take_backs',
        'CONFIDENTIAL',
      ],
      [
        'commerce-found-refund',
        'deferred',
        '@fixora/domain-commerce',
        'commerce.found_refunds',
        'CONFIDENTIAL',
      ],
      [
        'commerce-found-refund-record',
        'deferred',
        '@fixora/domain-commerce',
        'commerce.found_refund_records',
        'CONFIDENTIAL',
      ],
      [
        'commerce-found-refund-look',
        'deferred',
        '@fixora/domain-commerce',
        'commerce.found_refund_looks',
        'CONFIDENTIAL',
      ],
      [
        'commerce-found-refund-take-back',
        'deferred',
        '@fixora/domain-commerce',
        'commerce.found_refund_take_backs',
        'CONFIDENTIAL',
      ],
      [
        'commerce-refund-outside-record',
        'deferred',
        '@fixora/domain-commerce',
        'commerce.refund_outside_records',
        'CONFIDENTIAL',
      ],
      [
        'commerce-refund-outside-decision',
        'deferred',
        '@fixora/domain-commerce',
        'commerce.refund_outside_decisions',
        'CONFIDENTIAL',
      ],
      [
        'commerce-refund-fee-reading',
        'deferred',
        '@fixora/domain-commerce',
        'commerce.refund_fee_readings',
        'CONFIDENTIAL',
      ],
      [
        'commerce-aggregate-operation',
        'active', // FIX-COM-004 Part 4
        '@fixora/domain-commerce',
        'commerce.aggregate_operations',
        'INTERNAL',
      ],
      // FIX-ENG-001 D-13: every engagement table, deferred (OD-W7-14; the key class until FIX-ENG-004)
      [
        'engagement-message-template',
        'deferred',
        '@fixora/domain-engagement',
        'engagement.message_templates',
        'INTERNAL',
      ],
      [
        'engagement-template-version',
        'deferred',
        '@fixora/domain-engagement',
        'engagement.template_versions',
        'INTERNAL',
      ],
      [
        'engagement-notification',
        'deferred',
        '@fixora/domain-engagement',
        'engagement.notifications',
        'CONFIDENTIAL',
      ],
      [
        'engagement-delivery-attempt',
        'deferred',
        '@fixora/domain-engagement',
        'engagement.delivery_attempts',
        'CONFIDENTIAL',
      ],
      [
        'engagement-preference-projection',
        'deferred',
        '@fixora/domain-engagement',
        'engagement.preference_projections',
        'CONFIDENTIAL',
      ],
      [
        'engagement-suppression',
        'deferred',
        '@fixora/domain-engagement',
        'engagement.suppressions',
        'CONFIDENTIAL',
      ],
      [
        'engagement-review',
        'deferred',
        '@fixora/domain-engagement',
        'engagement.reviews',
        'CONFIDENTIAL',
      ],
      // FIX-ENG-004 D-12, D-13: the erasure tombstones, deferred; the key class active
      [
        'engagement-erasure-intent',
        'deferred',
        '@fixora/domain-engagement',
        'engagement.erasure_intents',
        'CONFIDENTIAL',
      ],
      // FIX-ENG-006 D-9: the email spend guard's claims, deferred
      [
        'engagement-email-send-claim',
        'deferred',
        '@fixora/domain-engagement',
        'engagement.email_send_claims',
        'INTERNAL',
      ],
      [
        'engagement-promotional-send',
        'deferred',
        '@fixora/domain-engagement',
        'engagement.promotional_sends',
        'CONFIDENTIAL',
      ],
      [
        'engagement-marketing-opt-out-request',
        'deferred',
        '@fixora/domain-engagement',
        'engagement.marketing_opt_out_requests',
        'CONFIDENTIAL',
      ],
      // FIX-ENG-008 D-10: the referral records
      [
        'engagement-referral',
        'deferred',
        '@fixora/domain-engagement',
        'engagement.referrals',
        'CONFIDENTIAL',
      ],
      [
        'engagement-referral-attribution',
        'deferred',
        '@fixora/domain-engagement',
        'engagement.referral_attributions',
        'CONFIDENTIAL',
      ],
      [
        'engagement-aggregate-operation',
        'active',
        '@fixora/domain-engagement',
        'engagement.aggregate_operations',
        'INTERNAL',
      ],
      // FIX-RISK-007 D-12: the incident record, deferred to OD-RISK-007-01
      ['risk-incident', 'deferred', '@fixora/domain-trust-risk', 'risk.incidents', 'CONFIDENTIAL'],
      // FIX-RISK-008 D-15: the complaint records, deferred to OD-RISK-008-03
      [
        'risk-complaint',
        'deferred',
        '@fixora/domain-trust-risk',
        'risk.complaints',
        'CONFIDENTIAL',
      ],
      [
        'risk-complaint-transition',
        'deferred',
        '@fixora/domain-trust-risk',
        'risk.complaint_transitions',
        'CONFIDENTIAL',
      ],
      // FIX-RISK-009 D-14: the claim records, deferred to OD-W6-14
      ['risk-claim', 'deferred', '@fixora/domain-trust-risk', 'risk.claims', 'CONFIDENTIAL'],
      [
        'risk-claim-evidence',
        'deferred',
        '@fixora/domain-trust-risk',
        'risk.claim_evidence',
        'CONFIDENTIAL',
      ],
      [
        'risk-claim-transition',
        'deferred',
        '@fixora/domain-trust-risk',
        'risk.claim_transitions',
        'CONFIDENTIAL',
      ],
      // FIX-RISK-011 D-10: the payment facts and fraud signals, deferred to OD-W6-14
      [
        'risk-payment-fact',
        'deferred',
        '@fixora/domain-trust-risk',
        'risk.payment_facts',
        'CONFIDENTIAL',
      ],
      [
        'risk-fraud-signal',
        'deferred',
        '@fixora/domain-trust-risk',
        'risk.fraud_signals',
        'RESTRICTED',
      ],
      // FIX-COM-006 D-12: the provider-call record of ADR-0019, deferred to OD-W6-14
      [
        'payment-provider-call',
        'deferred',
        '@fixora/platform-payments',
        'platform.payment_provider_calls',
        'CONFIDENTIAL',
      ],
      [
        'payment-provider-call-amount',
        'deferred',
        '@fixora/platform-payments',
        'platform.payment_provider_call_amounts',
        'CONFIDENTIAL',
      ],
      // G-COM-002-10: a person's reads of a payout never reported on, with the call record
      [
        'payment-payout-read',
        'deferred',
        '@fixora/platform-payments',
        'platform.payment_payout_reads',
        'CONFIDENTIAL',
      ],
      // G-COM-002-13: the provider's own answers, with the call record
      [
        'payment-call-answer',
        'deferred',
        '@fixora/platform-payments',
        'platform.payment_call_answers',
        'CONFIDENTIAL',
      ],
      [
        'payment-call-answer-amount',
        'deferred',
        '@fixora/platform-payments',
        'platform.payment_call_answer_amounts',
        'CONFIDENTIAL',
      ],
      [
        'payment-closed-call-charge',
        'deferred',
        '@fixora/platform-payments',
        'platform.payment_closed_call_charges',
        'CONFIDENTIAL',
      ],
      [
        'payment-closed-call-fee',
        'deferred',
        '@fixora/platform-payments',
        'platform.payment_closed_call_fees',
        'CONFIDENTIAL',
      ],
      [
        'payment-closed-call-read',
        'deferred',
        '@fixora/platform-payments',
        'platform.payment_closed_call_reads',
        'CONFIDENTIAL',
      ],
      // G-PLAT-EVT-REDELIVER-1 (plan D-2): the operator's redelivery requests, deferred (no period)
      [
        'event-redelivery-request',
        'deferred',
        '@fixora/platform-outbox',
        'platform.event_redeliveries',
        'INTERNAL',
      ],
      // FIX-HOME-008 D-12: the service-history projections, deferred to the OD-W7-14 period
      [
        'home-service-request-link',
        'deferred',
        '@fixora/domain-home-intelligence',
        'home.service_request_links',
        'CONFIDENTIAL',
      ],
      [
        'home-service-history-entry',
        'deferred',
        '@fixora/domain-home-intelligence',
        'home.service_history_entries',
        'CONFIDENTIAL',
      ],
      [
        'home-service-history-finding',
        'deferred',
        '@fixora/domain-home-intelligence',
        'home.service_history_findings',
        'CONFIDENTIAL',
      ],
      [
        'home-installed-part-projection',
        'deferred',
        '@fixora/domain-home-intelligence',
        'home.installed_part_projections',
        'CONFIDENTIAL',
      ],
      [
        'home-service-history-outcome',
        'deferred',
        '@fixora/domain-home-intelligence',
        'home.service_history_outcomes',
        'CONFIDENTIAL',
      ],
      // FIX-SVC-008 D-15: the equipment-fact consumer's ledger, deferred with the history
      [
        'home-part-equipment-fact-record',
        'deferred',
        '@fixora/domain-home-intelligence',
        'home.part_equipment_fact_records',
        'CONFIDENTIAL',
      ],
      // FIX-HOME-009 D-16: the homeowner's records, deferred to the OD-W7-14 period
      [
        'home-warranty',
        'deferred',
        '@fixora/domain-home-intelligence',
        'home.warranties',
        'CONFIDENTIAL',
      ],
      [
        'home-maintenance-record',
        'deferred',
        '@fixora/domain-home-intelligence',
        'home.maintenance_records',
        'CONFIDENTIAL',
      ],
      // FIX-ID-008 D-10: the contact address, deferred to OD-W7-14
      [
        'identity-contact-address',
        'deferred',
        '@fixora/domain-customer-identity',
        'identity.contact_addresses',
        'CONFIDENTIAL',
      ],
      // FIX-ID-009: the staff role-change proposals, deferred (G-ID-RET-1)
      [
        'identity-role-change-request',
        'deferred',
        '@fixora/domain-customer-identity',
        'identity.role_change_requests',
        'CONFIDENTIAL',
      ],
      // FIX-DIAG-011 D-18: the AI rollout record, deferred (G-DIAG-RET-1)
      [
        'diagnosis-ai-rollout',
        'deferred',
        '@fixora/domain-diagnosis-ai',
        'diagnosis.ai_rollouts',
        'INTERNAL',
      ],
      // FIX-DIAG-012 D-7: the AI provider cost record, deferred (G-DIAG-RET-1)
      [
        'diagnosis-ai-provider-call',
        'deferred',
        '@fixora/domain-diagnosis-ai',
        'diagnosis.ai_provider_calls',
        'INTERNAL',
      ],
      // FIX-DIAG-013 D-21: the label reads about to be sent, deferred (G-DIAG-RET-1)
      [
        'diagnosis-label-read-call',
        'deferred',
        '@fixora/domain-diagnosis-ai',
        'diagnosis.label_read_calls',
        'INTERNAL',
      ],
      // FIX-ECO-001 D-17: every ecosystem table, deferred (OD-W10-07; the key class until FIX-ECO-002)
      [
        'ecosystem-partner',
        'deferred',
        '@fixora/domain-ecosystem',
        'ecosystem.partners',
        'CONFIDENTIAL',
      ],
      [
        'ecosystem-partner-organization',
        'deferred',
        '@fixora/domain-ecosystem',
        'ecosystem.partner_organizations',
        'CONFIDENTIAL',
      ],
      [
        'ecosystem-integration',
        'deferred',
        '@fixora/domain-ecosystem',
        'ecosystem.integrations',
        'CONFIDENTIAL',
      ],
      [
        'ecosystem-integration-credential-ref',
        'deferred',
        '@fixora/domain-ecosystem',
        'ecosystem.integration_credential_refs',
        'CONFIDENTIAL',
      ],
      [
        'ecosystem-webhook-endpoint',
        'deferred',
        '@fixora/domain-ecosystem',
        'ecosystem.webhook_endpoints',
        'CONFIDENTIAL',
      ],
      [
        'ecosystem-webhook-delivery',
        'deferred',
        '@fixora/domain-ecosystem',
        'ecosystem.webhook_deliveries',
        'CONFIDENTIAL',
      ],
      [
        'ecosystem-partner-entitlement',
        'deferred',
        '@fixora/domain-ecosystem',
        'ecosystem.partner_entitlements',
        'CONFIDENTIAL',
      ],
      [
        'ecosystem-external-identifier',
        'deferred',
        '@fixora/domain-ecosystem',
        'ecosystem.external_identifiers',
        'CONFIDENTIAL',
      ],
      [
        'ecosystem-external-catalog-ref',
        'deferred',
        '@fixora/domain-ecosystem',
        'ecosystem.external_catalog_refs',
        'CONFIDENTIAL',
      ],
      [
        'ecosystem-sync-checkpoint',
        'deferred',
        '@fixora/domain-ecosystem',
        'ecosystem.sync_checkpoints',
        'INTERNAL',
      ],
      // FIX-ECO-004 D-14: the attention items, deferred with the other ecosystem records
      [
        'ecosystem-attention-item',
        'deferred',
        '@fixora/domain-ecosystem',
        'ecosystem.attention_items',
        'INTERNAL',
      ],
      // FIX-ECO-002 D-16: activated with its expiry operation
      [
        'ecosystem-aggregate-operation',
        'active',
        '@fixora/domain-ecosystem',
        'ecosystem.aggregate_operations',
        'INTERNAL',
      ],
      // FIX-OPS-001 D-13: every operations table, deferred to OD-W8-12
      [
        'operations-queue',
        'deferred',
        '@fixora/domain-operations',
        'operations.ops_queues',
        'INTERNAL',
      ],
      [
        'operations-case',
        'deferred',
        '@fixora/domain-operations',
        'operations.ops_cases',
        'CONFIDENTIAL',
      ],
      [
        'operations-assignment',
        'deferred',
        '@fixora/domain-operations',
        'operations.ops_assignments',
        'CONFIDENTIAL',
      ],
      [
        'operations-escalation',
        'deferred',
        '@fixora/domain-operations',
        'operations.ops_escalations',
        'CONFIDENTIAL',
      ],
      [
        'operations-internal-note',
        'deferred',
        '@fixora/domain-operations',
        'operations.internal_notes',
        'RESTRICTED',
      ],
      [
        'operations-manual-action',
        'deferred',
        '@fixora/domain-operations',
        'operations.manual_actions',
        'CONFIDENTIAL',
      ],
      ['operations-sla', 'deferred', '@fixora/domain-operations', 'operations.slas', 'INTERNAL'],
      [
        'operations-runbook-reference',
        'deferred',
        '@fixora/domain-operations',
        'operations.runbook_references',
        'INTERNAL',
      ],
      // FIX-OPS-004 Part A1 (migration 0104): the signals a case received, deferred (OD-W8-12)
      [
        'operations-case-signal',
        'deferred',
        '@fixora/domain-operations',
        'operations.ops_case_signals',
        'INTERNAL',
      ],
      // FIX-OPS-004 Part A2 (migration 0135): the unified timeline, deferred (OD-W8-12)
      [
        'operations-timeline-entry',
        'deferred',
        '@fixora/domain-operations',
        'operations.timeline_entries',
        'INTERNAL',
      ],
      // FIX-GROW-001 D-17: every growth table, deferred (OD-W9-21); the key class active since FIX-GROW-004 D-14
      [
        'growth-audience-definition',
        'deferred',
        '@fixora/domain-growth',
        'growth.audience_definitions',
        'INTERNAL',
      ],
      ['growth-segment', 'deferred', '@fixora/domain-growth', 'growth.segments', 'INTERNAL'],
      ['growth-campaign', 'deferred', '@fixora/domain-growth', 'growth.campaigns', 'INTERNAL'],
      [
        'growth-campaign-version',
        'deferred',
        '@fixora/domain-growth',
        'growth.campaign_versions',
        'INTERNAL',
      ],
      [
        'growth-campaign-trigger',
        'deferred',
        '@fixora/domain-growth',
        'growth.campaign_triggers',
        'INTERNAL',
      ],
      [
        'growth-eligibility-rule',
        'deferred',
        '@fixora/domain-growth',
        'growth.eligibility_rules',
        'INTERNAL',
      ],
      [
        'growth-suppression-rule',
        'deferred',
        '@fixora/domain-growth',
        'growth.suppression_rules',
        'INTERNAL',
      ],
      [
        'growth-campaign-run',
        'deferred',
        '@fixora/domain-growth',
        'growth.campaign_runs',
        'INTERNAL',
      ],
      [
        'growth-campaign-recipient',
        'deferred',
        '@fixora/domain-growth',
        'growth.campaign_recipients',
        'CONFIDENTIAL',
      ],
      [
        'growth-attribution',
        'deferred',
        '@fixora/domain-growth',
        'growth.attributions',
        'CONFIDENTIAL',
      ],
      [
        'growth-lifecycle-state',
        'deferred',
        '@fixora/domain-growth',
        'growth.lifecycle_states',
        'CONFIDENTIAL',
      ],
      [
        'growth-aggregate-operation',
        'active',
        '@fixora/domain-growth',
        'growth.aggregate_operations',
        'INTERNAL',
      ],
      // FIX-GROW-004 D-14: the erasure tombstones, deferred; the key class active
      [
        'growth-erasure-intent',
        'deferred',
        '@fixora/domain-growth',
        'growth.erasure_intents',
        'CONFIDENTIAL',
      ],
      // FIX-INT-001 D-15: every intelligence table, deferred (OD-W9-21; the key class until FIX-INT-002)
      [
        'intelligence-event-projection',
        'deferred',
        '@fixora/domain-intelligence',
        'intelligence.event_projections',
        'INTERNAL',
      ],
      [
        'intelligence-analytics-fact',
        'deferred',
        '@fixora/domain-intelligence',
        'intelligence.analytics_facts',
        'CONFIDENTIAL',
      ],
      [
        'intelligence-metric-definition',
        'deferred',
        '@fixora/domain-intelligence',
        'intelligence.metric_definitions',
        'INTERNAL',
      ],
      [
        'intelligence-metric-value',
        'deferred',
        '@fixora/domain-intelligence',
        'intelligence.metric_values',
        'INTERNAL',
      ],
      [
        'intelligence-metric-value-source',
        'deferred',
        '@fixora/domain-intelligence',
        'intelligence.metric_value_sources',
        'CONFIDENTIAL',
      ],
      [
        'intelligence-experiment',
        'deferred',
        '@fixora/domain-intelligence',
        'intelligence.experiments',
        'INTERNAL',
      ],
      [
        'intelligence-experiment-assignment',
        'deferred',
        '@fixora/domain-intelligence',
        'intelligence.experiment_assignments',
        'CONFIDENTIAL',
      ],
      [
        'intelligence-model-evaluation',
        'deferred',
        '@fixora/domain-intelligence',
        'intelligence.model_evaluations',
        'CONFIDENTIAL',
      ],
      [
        'intelligence-aggregate-operation',
        'deferred',
        '@fixora/domain-intelligence',
        'intelligence.aggregate_operations',
        'INTERNAL',
      ],
      // FIX-INT-004 D-14: the evaluation links and the erasure tombstones, deferred
      [
        'intelligence-evaluation-link',
        'deferred',
        '@fixora/domain-intelligence',
        'intelligence.evaluation_links',
        'CONFIDENTIAL',
      ],
      [
        'intelligence-erasure-intent',
        'deferred',
        '@fixora/domain-intelligence',
        'intelligence.erasure_intents',
        'CONFIDENTIAL',
      ], // G-SUP-DEL-1 (found 2026-11-29): every other supply table, deferred (OD-W3-09, OD-SUP-RET-01)
      [
        'supply-trade',
        'deferred',
        '@fixora/domain-marketplace-supply',
        'supply.trades',
        'INTERNAL',
      ],
      [
        'supply-skill',
        'deferred',
        '@fixora/domain-marketplace-supply',
        'supply.skills',
        'INTERNAL',
      ],
      [
        'supply-contractor',
        'deferred',
        '@fixora/domain-marketplace-supply',
        'supply.contractors',
        'CONFIDENTIAL',
      ],
      [
        'supply-technician',
        'deferred',
        '@fixora/domain-marketplace-supply',
        'supply.technicians',
        'CONFIDENTIAL',
      ],
      [
        'supply-service-profile',
        'deferred',
        '@fixora/domain-marketplace-supply',
        'supply.service_profiles',
        'CONFIDENTIAL',
      ],
      [
        'supply-technician-skill',
        'deferred',
        '@fixora/domain-marketplace-supply',
        'supply.technician_skills',
        'CONFIDENTIAL',
      ],
      [
        'supply-equipment-expertise',
        'deferred',
        '@fixora/domain-marketplace-supply',
        'supply.equipment_expertise',
        'CONFIDENTIAL',
      ],
      [
        'supply-job-preference',
        'deferred',
        '@fixora/domain-marketplace-supply',
        'supply.job_preferences',
        'CONFIDENTIAL',
      ],
      [
        'supply-minimum-ticket',
        'deferred',
        '@fixora/domain-marketplace-supply',
        'supply.minimum_tickets',
        'CONFIDENTIAL',
      ],
      [
        'supply-availability',
        'deferred',
        '@fixora/domain-marketplace-supply',
        'supply.availability',
        'CONFIDENTIAL',
      ],
      [
        'supply-background-check',
        'deferred',
        '@fixora/domain-marketplace-supply',
        'supply.background_checks',
        'RESTRICTED',
      ],
      [
        'supply-training-record',
        'deferred',
        '@fixora/domain-marketplace-supply',
        'supply.training_records',
        'RESTRICTED',
      ],
      [
        'supply-service-zone',
        'deferred',
        '@fixora/domain-marketplace-supply',
        'supply.service_zones',
        'CONFIDENTIAL',
      ],
      [
        'supply-credential',
        'deferred',
        '@fixora/domain-marketplace-supply',
        'supply.credentials',
        'RESTRICTED',
      ],
      [
        'supply-license',
        'deferred',
        '@fixora/domain-marketplace-supply',
        'supply.licenses',
        'RESTRICTED',
      ],
      [
        'supply-insurance-policy',
        'deferred',
        '@fixora/domain-marketplace-supply',
        'supply.insurance_policies',
        'RESTRICTED',
      ],
      [
        'supply-evidence-object',
        'deferred',
        '@fixora/domain-marketplace-supply',
        'supply.evidence_objects',
        'RESTRICTED',
      ],
      [
        'supply-manual-confirmation',
        'deferred',
        '@fixora/domain-marketplace-supply',
        'supply.manual_confirmations',
        'CONFIDENTIAL',
      ],
      [
        'supply-eligibility-recalculation-request',
        'deferred',
        '@fixora/domain-marketplace-supply',
        'supply.eligibility_recalculation_requests',
        'INTERNAL',
      ],
      [
        'supply-eligibility-decision',
        'deferred',
        '@fixora/domain-marketplace-supply',
        'supply.eligibility_decisions',
        'CONFIDENTIAL',
      ],
      [
        'supply-contractor-agreement-acceptance',
        'deferred',
        '@fixora/domain-marketplace-supply',
        'supply.contractor_agreement_acceptances',
        'CONFIDENTIAL',
      ],
      // G-FUL-DEL-1 (registered 2026-11-29): every other fulfillment table, deferred (OD-FUL-RET-01)
      [
        'fulfillment-service-request',
        'deferred',
        '@fixora/domain-marketplace-fulfillment',
        'fulfillment.service_requests',
        'CONFIDENTIAL',
      ],
      [
        'fulfillment-request-availability-window',
        'deferred',
        '@fixora/domain-marketplace-fulfillment',
        'fulfillment.request_availability_windows',
        'CONFIDENTIAL',
      ],
      [
        'fulfillment-match-candidate',
        'deferred',
        '@fixora/domain-marketplace-fulfillment',
        'fulfillment.match_candidates',
        'INTERNAL',
      ],
      [
        'fulfillment-job-offer',
        'deferred',
        '@fixora/domain-marketplace-fulfillment',
        'fulfillment.job_offers',
        'INTERNAL',
      ],
      [
        'fulfillment-decision',
        'deferred',
        '@fixora/domain-marketplace-fulfillment',
        'fulfillment.fulfillment_decisions',
        'CONFIDENTIAL',
      ],
      [
        'fulfillment-assignment',
        'deferred',
        '@fixora/domain-marketplace-fulfillment',
        'fulfillment.assignments',
        'INTERNAL',
      ],
      [
        'fulfillment-dispatch-attempt',
        'deferred',
        '@fixora/domain-marketplace-fulfillment',
        'fulfillment.dispatch_attempts',
        'INTERNAL',
      ],
      [
        'fulfillment-appointment',
        'deferred',
        '@fixora/domain-marketplace-fulfillment',
        'fulfillment.appointments',
        'CONFIDENTIAL',
      ],
      [
        'fulfillment-appointment-reschedule',
        'deferred',
        '@fixora/domain-marketplace-fulfillment',
        'fulfillment.appointment_reschedules',
        'CONFIDENTIAL',
      ],
      [
        'fulfillment-eta-record',
        'deferred',
        '@fixora/domain-marketplace-fulfillment',
        'fulfillment.eta_records',
        'CONFIDENTIAL',
      ],
      [
        'fulfillment-technician-operational-location',
        'deferred',
        '@fixora/domain-marketplace-fulfillment',
        'fulfillment.technician_operational_locations',
        'RESTRICTED',
      ],
    ]);
  });

  test('every active window is the one statement 8 sets, quoted from it, with the operation the owner exports', () => {
    expect(statement8).not.toBe('');
    const active = RETENTION_CLASSES.filter((entry) => entry.status === 'active');
    expect(active.map((entry) => [entry.id, entry.window, entry.source, entry.operation])).toEqual([
      ['http-idempotency-key', { days: 30 }, 'FD-14 statement 8', 'HTTP_IDEMPOTENCY_RETENTION'],
      ['delivered-outbox-event', { days: 30 }, 'FD-14 statement 8', 'DELIVERED_OUTBOX_RETENTION'],
      ['resolved-job-failure', { years: 1 }, 'FD-14 statement 8', 'RESOLVED_JOB_FAILURE_RETENTION'],
      ['consumer-dedupe-marker', { days: 30 }, 'FD-14 statement 8', 'CONSUMER_MARKER_RETENTION'],
      [
        'supply-aggregate-operation',
        { days: 30 },
        'FD-14 statement 8',
        'SUPPLY_AGGREGATE_OPERATION_RETENTION',
      ],
      [
        'fulfillment-aggregate-operation',
        { days: 30 },
        'FD-14 statement 8',
        'FULFILLMENT_AGGREGATE_OPERATION_RETENTION',
      ],
      // G-COM-006-2: payment receipts only
      ['webhook-receipt-marker', { days: 30 }, 'FD-14 statement 8', 'WEBHOOK_RECEIPT_RETENTION'],
      // FIX-ID-006 Part C: the one window statement 8 does not set; founder round 15 does
      [
        'identity-privacy-export',
        { days: 7 },
        'Founder round 15, OD-ID-006-02',
        'PRIVACY_EXPORT_RETENTION',
      ],
      // FIX-SVC-004 D-12 (FIX-SVC-001 section 7): activated with its expiry operation
      [
        'service-aggregate-operation',
        { days: 30 },
        'FD-14 statement 8',
        'SERVICE_AGGREGATE_OPERATION_RETENTION',
      ],
      // FIX-COM-004 Part 4: statement 8 does not name these keys; the owner decision of 2026-12-24 does
      [
        'commerce-aggregate-operation',
        { days: 30 },
        'Owner decision 2026-12-24, payment operation keys',
        'COMMERCE_AGGREGATE_OPERATION_RETENTION',
      ],
      // FIX-ENG-004 D-13 (FIX-ENG-001 section 7): activated with its expiry operation
      [
        'engagement-aggregate-operation',
        { days: 30 },
        'FD-14 statement 8',
        'ENGAGEMENT_AGGREGATE_OPERATION_RETENTION',
      ],
      // FIX-ECO-002 D-16 (FIX-ECO-001 section 7): activated with its expiry operation
      [
        'ecosystem-aggregate-operation',
        { days: 30 },
        'FD-14 statement 8',
        'ECOSYSTEM_AGGREGATE_OPERATION_RETENTION',
      ],
      // FIX-GROW-004 D-14 (FIX-GROW-001 section 6): activated with its expiry operation
      [
        'growth-aggregate-operation',
        { days: 30 },
        'FD-14 statement 8',
        'GROWTH_AGGREGATE_OPERATION_RETENTION',
      ],
    ]);
    expect(exportDecision).not.toBe('');
    const OTHER_SOURCES: Readonly<Record<string, string>> = {
      'identity-privacy-export': exportDecision,
      'commerce-aggregate-operation': readFileSync(
        join(
          repositoryRoot,
          'docs',
          '01-business',
          'founder-decisions',
          'owner-decision-2026-12-24-payment-operation-keys-30-days.md',
        ),
        'utf8',
      ),
    };
    for (const entry of active) {
      expect(OTHER_SOURCES[entry.id] ?? statement8, entry.id).toContain(entry.sourceText);
    }
    expect(statement8).toContain('**supersedes**');
  });

  test('the email and partner webhook markers stay deferred with a reason and what blocks them (payment markers active since G-COM-006-2)', () => {
    const deferred = RETENTION_CLASSES.filter((entry) => entry.status === 'deferred');
    expect(deferred.map((entry) => [entry.id, entry.blockedBy])).toEqual([
      ['other-webhook-receipt-marker', expect.stringContaining('stated redelivery horizon')],
      // FIX-DIAG-008 Q-8: decided (FD-14 statement 5) but dark until OD-0011-2 is answered
      ['diagnosis-raw-media', expect.stringContaining('OD-0011-2')],
      // FIX-SVC-001 D-14: the work-order records wait for OD-W5-11's period (the key class is active since FIX-SVC-004)
      ...[
        'service-work-order',
        'service-technician-finding',
        'service-scope-version',
        'service-scope-confirmation',
        'service-scope-change',
        'service-work-task',
        'service-installed-part',
        'service-completion-evidence',
        'service-technician-completion',
        'service-customer-signoff',
        'service-outcome',
        'service-rejection-path-choice',
        'service-scope-version-price',
        'service-scope-version-price-line',
        // FIX-HO-014 Part 3: the homeowner's statement of a problem
        'service-customer-concern',
      ].map((id): [string, unknown] => [id, expect.stringContaining('OD-W5-11') as unknown]),
      // FIX-SVC-007 D-10: the records a person must look at wait for OD-W8-12's period
      ['service-needs-person-record', expect.stringContaining('OD-W8-12')],
      ['service-refused-completion', expect.stringContaining('OD-W8-12')],
      // FIX-COM-001 D-14: the financial records wait for OD-W6-14; the key for FIX-COM-004
      ...[
        'commerce-payment',
        'commerce-payment-authorization',
        'commerce-payment-capture',
        'commerce-platform-fee',
        'commerce-payee-amount',
        'commerce-processing-fee',
        'commerce-refund',
        'commerce-dispute',
        'commerce-payout',
        'commerce-payout-adjustment',
        'commerce-reconciliation-item',
        'commerce-provider-event',
        'commerce-customer-payment-profile-reference',
        'commerce-provider-call-intent',
        'commerce-payout-claim-hold',
        'commerce-work-order-service-fact',
        'commerce-provider-event-fact',
        'commerce-provider-event-fact-amount',
        'commerce-reconciliation-item-operation',
        'commerce-provider-event-fact-sweep',
        'commerce-provider-call-read-attempt',
        'commerce-provider-event-fact-sweep-failure',
        // G-COM-005-5: the staff checks of a payment's disputes
        'commerce-dispute-check',
        'commerce-dispute-check-return',
        'commerce-payee-provider-reference',
        'commerce-payout-release-intent',
        'commerce-payout-release-repeat',
        'commerce-customer-reference-intent',
        'commerce-payee-onboarding-intent',
        'commerce-payee-setup-person',
        'commerce-check-failure',
        'commerce-kept-hold-charge',
        'commerce-kept-hold-decision',
        'commerce-false-charge-review',
        'commerce-item-settlement',
        'commerce-payout-list-check',
        'commerce-found-payout',
        'commerce-hold-look',
        'commerce-request-confirmer',
        'commerce-refund-check',
        'commerce-not-taken-read',
        'commerce-not-taken-read-hold',
        'commerce-not-taken-confirmation',
        'commerce-payout-outcome-review',
        'commerce-payee-status-reading',
        'commerce-payee-status-item',
        'commerce-unreadable-provider-event',
        'commerce-refund-confirmation',
        'commerce-refund-take-back',
        'commerce-found-refund',
        'commerce-found-refund-record',
        'commerce-found-refund-look',
        'commerce-found-refund-take-back',
        'commerce-refund-outside-record',
        'commerce-refund-outside-decision',
        'commerce-refund-fee-reading',
      ].map((id): [string, unknown] => [id, expect.stringContaining('OD-W6-14') as unknown]),
      // FIX-ENG-001 D-13: the engagement records wait for OD-W7-14's period (the key class is active since FIX-ENG-004)
      ...[
        'engagement-message-template',
        'engagement-template-version',
        'engagement-notification',
        'engagement-delivery-attempt',
        'engagement-preference-projection',
        'engagement-suppression',
        'engagement-review',
        // FIX-ENG-004 D-12: the erasure tombstones
        'engagement-erasure-intent',
        // FIX-ENG-006 D-9: the email spend guard's claims
        'engagement-email-send-claim',
        // FIX-ENG-007 D-17: the promotional send records
        'engagement-promotional-send',
        // FIX-ENG-007 D-11: the opt-out requests of the unsubscribe link
        'engagement-marketing-opt-out-request',
        // FIX-ENG-008 D-10: the referral records
        'engagement-referral',
        'engagement-referral-attribution',
      ].map((id): [string, unknown] => [id, expect.stringContaining('OD-W7-14') as unknown]),
      // FIX-RISK-007 D-12: the incident record waits for OD-RISK-007-01
      ['risk-incident', expect.stringContaining('OD-RISK-007-01')],
      // FIX-RISK-008 D-15: the complaint records wait for OD-RISK-008-03
      ['risk-complaint', expect.stringContaining('OD-RISK-008-03')],
      ['risk-complaint-transition', expect.stringContaining('OD-RISK-008-03')],
      // FIX-RISK-009 D-14: the claim records wait for OD-W6-14
      ...['risk-claim', 'risk-claim-evidence', 'risk-claim-transition'].map(
        (id): [string, unknown] => [id, expect.stringContaining('OD-W6-14') as unknown],
      ),
      // FIX-RISK-011 D-10: the payment facts and fraud signals wait for OD-W6-14
      ['risk-payment-fact', expect.stringContaining('OD-W6-14')],
      ['risk-fraud-signal', expect.stringContaining('OD-W6-14')],
      // FIX-COM-006 D-12: the provider-call record waits for OD-W6-14 with the records it backs
      ['payment-provider-call', expect.stringContaining('OD-W6-14')],
      ['payment-provider-call-amount', expect.stringContaining('OD-W6-14')],
      ['payment-payout-read', expect.stringContaining('OD-W6-14')],
      ['payment-call-answer', expect.stringContaining('OD-W6-14')],
      ['payment-call-answer-amount', expect.stringContaining('OD-W6-14')],
      ['payment-closed-call-charge', expect.stringContaining('OD-W6-14')],
      ['payment-closed-call-fee', expect.stringContaining('OD-W6-14')],
      ['payment-closed-call-read', expect.stringContaining('OD-W6-14')],
      // G-PLAT-EVT-REDELIVER-1 (plan D-2): no period is decided for the redelivery requests
      ['event-redelivery-request', expect.stringContaining('G-PLAT-EVT-REDELIVER-1')],
      // FIX-HOME-008 D-12: the service history stays with the house until a period is named
      ...[
        'home-service-request-link',
        'home-service-history-entry',
        'home-service-history-finding',
        'home-installed-part-projection',
        'home-service-history-outcome',
        // FIX-SVC-008 D-15
        'home-part-equipment-fact-record',
      ].map((id): [string, unknown] => [id, expect.stringContaining('OD-W7-14') as unknown]),
      // FIX-HOME-009 D-16: the homeowner's records stay with the house until a period is named
      ...['home-warranty', 'home-maintenance-record'].map((id): [string, unknown] => [
        id,
        expect.stringContaining('OD-W7-14') as unknown,
      ]),
      // FIX-ID-008 D-10: the contact address waits for OD-W7-14's period
      ['identity-contact-address', expect.stringContaining('OD-W7-14')],
      // FIX-ID-009: the staff role-change proposals wait for the Customer & Identity pass
      ['identity-role-change-request', expect.stringContaining('G-ID-RET-1')],
      // FIX-DIAG-011: the AI rollout record waits for the Diagnosis & AI pass
      ['diagnosis-ai-rollout', expect.stringContaining('G-DIAG-RET-1')],
      // FIX-DIAG-012: the AI provider cost record waits for the same pass
      ['diagnosis-ai-provider-call', expect.stringContaining('G-DIAG-RET-1')],
      // FIX-DIAG-013: so do the label reads about to be sent
      ['diagnosis-label-read-call', expect.stringContaining('G-DIAG-RET-1')],
      // FIX-ECO-001 D-17: every ecosystem record waits for OD-W10-07 (the key is active since FIX-ECO-002)
      ...[
        'ecosystem-partner',
        'ecosystem-partner-organization',
        'ecosystem-integration',
        'ecosystem-integration-credential-ref',
        'ecosystem-webhook-endpoint',
        'ecosystem-webhook-delivery',
        'ecosystem-partner-entitlement',
        'ecosystem-external-identifier',
        'ecosystem-external-catalog-ref',
        'ecosystem-sync-checkpoint',
        'ecosystem-attention-item', // FIX-ECO-004 D-14
      ].map((id): [string, unknown] => [id, expect.stringContaining('OD-W10-07') as unknown]),
      // FIX-OPS-001 D-13: every operations table waits for OD-W8-12's period
      ...[
        'operations-queue',
        'operations-case',
        'operations-assignment',
        'operations-escalation',
        'operations-internal-note',
        'operations-manual-action',
        'operations-sla',
        'operations-runbook-reference',
        'operations-case-signal',
        'operations-timeline-entry',
      ].map((id): [string, unknown] => [id, expect.stringContaining('OD-W8-12') as unknown]), // G-SUP-DEL-1: the documents wait for OD-W3-09, every other supply record for OD-SUP-RET-01
      // FIX-GROW-001 D-17: every growth record waits for OD-W9-21 (the key class active since
      // FIX-GROW-004 D-14, which added the tombstones)
      ...[
        'growth-audience-definition',
        'growth-segment',
        'growth-campaign',
        'growth-campaign-version',
        'growth-campaign-trigger',
        'growth-eligibility-rule',
        'growth-suppression-rule',
        'growth-campaign-run',
        'growth-campaign-recipient',
        'growth-attribution',
        'growth-lifecycle-state',
        'growth-erasure-intent',
      ].map((id): [string, unknown] => [id, expect.stringContaining('OD-W9-21') as unknown]),
      // FIX-INT-001 D-15: every intelligence record waits for OD-W9-21 (FIX-INT-004 D-14 added the
      // links and the tombstones); the key class for the first command that writes a key (FIX-INT-004
      // plan D-14: no command of FIX-INT-002 or FIX-INT-004 writes one)
      ...[
        'intelligence-event-projection',
        'intelligence-analytics-fact',
        'intelligence-metric-definition',
        'intelligence-metric-value',
        'intelligence-metric-value-source',
        'intelligence-experiment',
        'intelligence-experiment-assignment',
        'intelligence-model-evaluation',
      ].map((id): [string, unknown] => [id, expect.stringContaining('OD-W9-21') as unknown]),
      ['intelligence-aggregate-operation', expect.stringContaining('FIX-INT-004 plan D-14')],
      ...['intelligence-evaluation-link', 'intelligence-erasure-intent'].map(
        (id): [string, unknown] => [id, expect.stringContaining('OD-W9-21') as unknown],
      ),
      ...[
        'supply-trade',
        'supply-skill',
        'supply-contractor',
        'supply-technician',
        'supply-service-profile',
        'supply-technician-skill',
        'supply-equipment-expertise',
        'supply-job-preference',
        'supply-minimum-ticket',
        'supply-availability',
        'supply-background-check',
        'supply-training-record',
        'supply-service-zone',
        'supply-credential',
        'supply-license',
        'supply-insurance-policy',
        'supply-evidence-object',
        'supply-manual-confirmation',
        'supply-eligibility-recalculation-request',
        'supply-eligibility-decision',
        'supply-contractor-agreement-acceptance',
      ].map((id): [string, unknown] => [
        id,
        // anchored: the OD-SUP-RET-01 blocker also names OD-W3-09, so a contains check cannot tell them apart
        expect.stringMatching(
          SUPPLY_DOCUMENT_CLASSES.has(id) ? /^OD-W3-09 periods / : /^OD-SUP-RET-01 /,
        ) as unknown,
      ]),
      // G-FUL-DEL-1: the fulfillment records wait for OD-FUL-RET-01; location and ETA also for OD-W4-05 and OD-W4-06
      ...[
        'fulfillment-service-request',
        'fulfillment-request-availability-window',
        'fulfillment-match-candidate',
        'fulfillment-job-offer',
        'fulfillment-decision',
        'fulfillment-assignment',
        'fulfillment-dispatch-attempt',
        'fulfillment-appointment',
        'fulfillment-appointment-reschedule',
      ].map((id): [string, unknown] => [id, expect.stringMatching(/^OD-FUL-RET-01 /) as unknown]),
      ['fulfillment-eta-record', expect.stringMatching(/^OD-W4-06 [\s\S]* and OD-FUL-RET-01 /)],
      [
        'fulfillment-technician-operational-location',
        expect.stringMatching(/^OD-W4-05 [\s\S]* and OD-FUL-RET-01 /),
      ],
    ]);
    for (const entry of deferred) {
      expect(entry.reason, entry.id).toMatch(
        entry.id === 'diagnosis-raw-media'
          ? /FD-14 statement 5/
          : entry.id === 'growth-aggregate-operation' ||
              entry.id === 'intelligence-aggregate-operation'
            ? /FD-14 statement 8/
            : entry.id.startsWith('growth-') || entry.id.startsWith('intelligence-')
              ? /OD-W9-21[\s\S]*nothing is deleted by a job/
              : entry.id.startsWith('fulfillment-')
                ? /OD-FUL-RET-01[\s\S]*never purged automatically/
                : entry.id.startsWith('ecosystem-')
                  ? /OD-W10-07[\s\S]*never purged by a job, deleted only through the ADR-0017 erasure path/
                  : entry.id.startsWith('service-')
                    ? /OD-W5-11/
                    : entry.id.startsWith('commerce-') ||
                        entry.id.startsWith('payment-provider-call') ||
                        entry.id === 'payment-payout-read' ||
                        entry.id.startsWith('payment-call-answer') ||
                        entry.id.startsWith('payment-closed-call')
                      ? /OD-W6-14/
                      : entry.id.startsWith('home-')
                        ? /FD-14 statement 2[\s\S]*nothing is purged by a job/
                        : entry.id.startsWith('supply-')
                          ? /OD-W3-09[\s\S]*never purged by a retention job/
                          : entry.id.startsWith('operations-')
                            ? /OD-W8-12[\s\S]*never purged automatically/
                            : entry.id.startsWith('engagement-') ||
                                entry.id === 'identity-contact-address'
                              ? /OD-W7-14[\s\S]*never purged automatically/
                              : entry.id === 'identity-role-change-request'
                                ? /G-ID-RET-1[\s\S]*never purged automatically/
                                : entry.id === 'diagnosis-ai-rollout' ||
                                    entry.id === 'diagnosis-ai-provider-call' ||
                                    entry.id === 'diagnosis-label-read-call'
                                  ? /G-DIAG-RET-1[\s\S]*never purged automatically/
                                  : entry.id === 'risk-incident'
                                    ? /OD-RISK-007-01[\s\S]*never purged automatically/
                                    : entry.id.startsWith('risk-complaint')
                                      ? /OD-RISK-008-03[\s\S]*never purged automatically/
                                      : entry.id.startsWith('risk-claim') ||
                                          entry.id === 'risk-payment-fact' ||
                                          entry.id === 'risk-fraud-signal'
                                        ? /OD-W6-14[\s\S]*never purged automatically/
                                        : entry.id === 'event-redelivery-request'
                                          ? /G-PLAT-EVT-REDELIVER-1[\s\S]*never purged automatically/
                                          : /redelivery horizon/,
      );
      expect(entry, entry.id).not.toHaveProperty('window');
      expect(entry, entry.id).not.toHaveProperty('operation');
      // G-SUP-DEL-1: no Supply reason or blocker names a period (OD-W3-09 and OD-SUP-RET-01 are open)
      if (entry.id.startsWith('supply-')) {
        expect(`${entry.reason} ${entry.blockedBy}`, entry.id).not.toMatch(
          /\b\d+\s*(?:days?|weeks?|months?|years?)\b/i,
        );
      }
    }
  });

  test('feature flag states and rollouts are not registered: they are the flag history (FIX-PLAT-010 D-13)', () => {
    const tables = RETENTION_CLASSES.map((entry) => entry.table);
    expect(tables).not.toContain('platform.feature_flags');
    expect(tables).not.toContain('platform.feature_flag_rollouts');
  });

  test('business settings and their changes are not registered: they are the setting history (FIX-MGMT-008 Part 2, ADR-0024)', () => {
    const tables = RETENTION_CLASSES.map((entry) => entry.table);
    expect(tables).not.toContain('platform.business_settings');
    expect(tables).not.toContain('platform.business_setting_changes');
  });

  test('audit and policy records are not registered: they never expire here (FD-14 F-3, OD-0010-2)', () => {
    const tables = RETENTION_CLASSES.map((entry) => entry.table);
    expect(tables).not.toContain('platform.audit_events');
    // FIX-RISK-007 D-12, FIX-RISK-008 D-15 and FIX-RISK-009 D-14: the risk tables registered are the
    // incident, complaint and claim records, and each is deferred; policy and audit records stay
    // unregistered
    expect(tables.filter((table) => table.startsWith('risk.'))).toEqual([
      'risk.incidents',
      'risk.complaints',
      'risk.complaint_transitions',
      'risk.claims',
      'risk.claim_evidence',
      'risk.claim_transitions',
      // FIX-RISK-011 D-10
      'risk.payment_facts',
      'risk.fraud_signals',
    ]);
    for (const table of ['risk.complaints', 'risk.complaint_transitions']) {
      expect(
        RETENTION_CLASSES.find((entry) => entry.table === table),
        table,
      ).toMatchObject({
        status: 'deferred',
        classification: 'CONFIDENTIAL',
        blockedBy: 'OD-RISK-008-03 period (founder with counsel)',
      });
    }
    for (const table of ['risk.claims', 'risk.claim_evidence', 'risk.claim_transitions']) {
      expect(
        RETENTION_CLASSES.find((entry) => entry.table === table),
        table,
      ).toMatchObject({
        status: 'deferred',
        classification: 'CONFIDENTIAL',
        blockedBy: 'OD-W6-14 periods (counsel with a CPA; FD-14 follow-up F-3)',
      });
    }
    expect(RETENTION_CLASSES.find((entry) => entry.table === 'risk.incidents')).toMatchObject({
      id: 'risk-incident',
      status: 'deferred',
      classification: 'CONFIDENTIAL',
      blockedBy: 'OD-RISK-007-01 period (founder with counsel)',
    });
  });
});
