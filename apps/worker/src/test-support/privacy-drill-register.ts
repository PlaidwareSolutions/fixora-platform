import type { PlantOverride } from './privacy-drill-planter.js';
import type { NeedleKind } from './privacy-drill-search.js';

/**
 * The register of the privacy drill (FIX-PROD-005 Part 1, plan section 4): every table once, with what
 * is left of an erased person in it and who decided that. The drill compares it with what the search
 * finds, both ways, and with the tables the database holds.
 *
 * A deferred retention class is not a decision that allows keeping: it says nobody has decided, so
 * the table is `open` under the question that waits. No period and no legal rule is set here.
 */

export type Leftover =
  /** A decision allows keeping it. */
  | { readonly kind: NeedleKind; readonly kept: string }
  /** A decision keeps it for a short time; the retention run, or the clean-up of finished jobs, removes it. */
  | { readonly kind: NeedleKind; readonly expires: string }
  /** Nobody has decided: this blocks real customers. */
  | { readonly kind: NeedleKind; readonly open: string };

export interface PersonTable extends PlantOverride {
  readonly person: true;
  /** What the search must find after the erasure; empty when the erasure leaves nothing. */
  readonly left: readonly Leftover[];
  /** Columns that hold another person's id or no person's words, and whose they are. */
  readonly exempt?: Readonly<Record<string, string>>;
  /** Further rows of the same table, each with its own `set`: the person can be in it in two ways. */
  readonly also?: readonly NonNullable<PlantOverride['set']>[];
  /** Written by the run itself, so nothing is planted. */
  readonly writtenByRun?: true;
}
/** A table that does not name the person directly: no account id, contact, street or written words. */
export interface OtherTable {
  readonly person: false;
  readonly why: string;
  /**
   * The open question when a row still leads to the person through another record's id (a technician,
   * a payment, a work order). The drill does not search such rows: it looks for the person's own
   * values. They are named here so that nobody reads "no person" as "nothing about the person".
   */
  readonly open?: string;
  readonly exempt?: Readonly<Record<string, string>>;
}
export type RegisterLine = PersonTable | OtherTable;

export const DRILL_BUCKET = 'privacy-drill';
/** The id of whoever pressed the button on a staff screen; plan section 11 names the writer of each. */
const STAFF = 'a staff member';
const STAFF_OR_SYSTEM = 'a staff member, or the program that recorded the row';
const SYSTEM = 'the program that recorded the row';
const SETTING = 'a setting, written by staff or a release';

const id = (rest: { kept: string } | { expires: string } | { open: string }): Leftover => ({
  kind: 'account id',
  ...rest,
});
const words = (rest: { kept: string } | { expires: string } | { open: string }): Leftover => ({
  kind: 'free text',
  ...rest,
});
type Extra = Omit<PersonTable, 'person' | 'left'>;
const erased = (extra: Extra = {}): PersonTable => ({ person: true, left: [], ...extra });
const leaves = (left: readonly Leftover[], extra: Extra = {}): PersonTable => ({
  person: true,
  left,
  ...extra,
});
const none = (why: string, exempt?: Readonly<Record<string, string>>): OtherTable => ({
  person: false,
  why,
  ...(exempt === undefined ? {} : { exempt }),
});

/** Does not name the person, but leads to them through the id of `record`; `open` is the question that waits. */
const linked = (
  record: string,
  open: string,
  exempt?: Readonly<Record<string, string>>,
): OtherTable => ({ ...none(`linked through the id of ${record}`, exempt), open });

const ACCEPTED = {
  status: 'ACCEPTED',
  sent_at: '2026-01-01T00:00:00Z',
  accepted_at: '2026-01-02T00:00:00Z',
};

// why a table does not name the person directly
const CATALOGUE = 'a list of kinds or settings';
const MESSAGE_KEYS = 'the ids of commands already done';
const TECHNICAL = 'technical state';
const ORGANIZATION = "a company's settings";
const COUNTS = 'counts and definitions';

// the records whose id still leads to the person
const PAYMENT = 'a payment, its work order or its payout';
const CASE = 'a diagnostic case, which the service request still names';
const REQUEST = 'a service request, its work order or its technician';
const THE_HOME = 'a home, which the access grant still names';
const OPS_SUBJECT = 'the request, work order, technician or payment the case is about';
const RISK_SUBJECT = 'a work order, payment, case, technician or company';
const TECHNICIAN = 'a technician, whose row still names the account';

// the decisions that allow keeping, and the questions still open
const FD14_2 = 'FD-14 statement 2';
const FD14_2_RECORDS = 'FD-14 statement 2; how long is open (F-3)';
const FD14_3 = 'FD-14 statement 3 (internal ids only); how long is open (F-3)';
const AUDIT_WORDS = 'G-PROD-005-2';
const FD14_8 = 'FD-14 statement 8 (30 days)';
const FD14_8_YEAR = 'FD-14 statement 8 (one year after it is resolved)';
const USER_ROW = 'ADR-0011 "Account deletion" (the anonymous id stays, stamped erased)';
const IDENTITY = 'G-ID-RET-1';
const HOME = 'G-HOME-RET-1';
const DIAGNOSIS = 'G-DIAG-RET-1';
const RISK = 'G-RISK-RET-1';
const HOME_HISTORY = 'OD-W7-14';
const HOME_ENTRIES = 'G-HOME-009-3';
const ENGAGEMENT = 'OD-W7-14';
const MARKETING = 'OD-W9-21';
const SERVICE = 'OD-W5-11 (G-SVC-DEL-1)';
const FULFILLMENT = 'OD-FUL-RET-01 (G-FUL-DEL-1)';
const OPERATIONS = 'OD-W8-12 (G-OPS-001-1)';
const SUPPLY = 'OD-SUP-RET-01 (G-SUP-DEL-1)';
const SUPPLY_DOCUMENTS = 'OD-W3-09 (G-SUP-DEL-1)';
const COMMERCE = 'OD-W6-14 (G-COM-DEL-1)';
const QUEUE_JOBS = 'G-PROD-005-1 (owner decision 2026-12-24, 30 days)';

export const REGISTER: Readonly<Record<string, RegisterLine>> = Object.freeze({
  // Commerce: payments are a record the law requires; what points at the person's provider account is not decided
  'commerce.aggregate_operations': none(MESSAGE_KEYS),
  'commerce.check_failures': linked(PAYMENT, COMMERCE),
  'commerce.customer_payment_profile_references': leaves([id({ open: COMMERCE })], {
    set: { provider_customer_reference: 'cus_{code}' },
  }),
  'commerce.customer_reference_intents': leaves([id({ open: COMMERCE })]),
  'commerce.dispute_check_returns': linked(PAYMENT, COMMERCE),
  'commerce.dispute_checks': linked(PAYMENT, COMMERCE, { asked_by_user_id: STAFF }),
  'commerce.disputes': linked(PAYMENT, COMMERCE),
  'commerce.false_charge_reviews': linked(PAYMENT, COMMERCE, {
    read_by_user_id: STAFF,
    confirmed_by_user_id: STAFF,
  }),
  'commerce.found_payouts': none(ORGANIZATION),
  'commerce.hold_looks': linked(PAYMENT, COMMERCE),
  'commerce.request_confirmers': linked(PAYMENT, COMMERCE, { confirmed_by_user_id: STAFF }),
  'commerce.item_settlements': linked(PAYMENT, COMMERCE, {
    stated_by_user_id: STAFF,
    confirmed_by_user_id: STAFF,
  }),
  'commerce.kept_hold_charges': linked(PAYMENT, COMMERCE),
  'commerce.kept_hold_decisions': linked(PAYMENT, COMMERCE, {
    proposed_by_user_id: STAFF,
    decided_by_user_id: STAFF,
  }),
  'commerce.payee_amounts': linked(PAYMENT, COMMERCE),
  'commerce.payee_onboarding_intents': none(ORGANIZATION, { asked_by_user_id: STAFF }),
  'commerce.payee_provider_references': none(ORGANIZATION),
  'commerce.payee_setup_people': none(ORGANIZATION, { user_id: STAFF }),
  'commerce.payee_status_items': none(ORGANIZATION),
  'commerce.payee_status_readings': none(ORGANIZATION),
  'commerce.payment_authorizations': linked(PAYMENT, COMMERCE),
  'commerce.payment_captures': linked(PAYMENT, COMMERCE),
  'commerce.payments': leaves([id({ kept: FD14_2_RECORDS })]),
  'commerce.payout_adjustments': linked(PAYMENT, COMMERCE),
  'commerce.payout_claim_holds': linked(PAYMENT, COMMERCE),
  'commerce.payout_list_checks': none(ORGANIZATION),
  'commerce.payout_outcome_reviews': linked(PAYMENT, COMMERCE, {
    read_by_user_id: STAFF,
    confirmed_by_user_id: STAFF,
  }),
  'commerce.payout_release_intents': linked(PAYMENT, COMMERCE, { asked_by_user_id: STAFF }),
  'commerce.payout_release_repeats': linked(PAYMENT, COMMERCE, {
    released_by_user_id: STAFF,
    asked_by_user_id: STAFF,
  }),
  'commerce.payouts': linked(PAYMENT, COMMERCE),
  'commerce.platform_fees': linked(PAYMENT, COMMERCE),
  'commerce.processing_fees': linked(PAYMENT, COMMERCE),
  // the payer's own id when a homeowner authorises a payment or a hold is raised; staff's otherwise
  'commerce.provider_call_intents': leaves([id({ open: COMMERCE })], {
    set: {
      command: 'AuthorizePayment',
      provider_operation: 'authorize',
      scope_version_id: '{id:service.scope_versions}',
    },
  }),
  'commerce.provider_call_read_attempts': linked(PAYMENT, COMMERCE),
  'commerce.provider_event_fact_amounts': linked(PAYMENT, COMMERCE),
  'commerce.provider_event_fact_sweep_failures': linked(PAYMENT, COMMERCE),
  'commerce.provider_event_fact_sweeps': linked(PAYMENT, COMMERCE),
  'commerce.provider_event_facts': linked(PAYMENT, COMMERCE),
  'commerce.provider_events': linked(PAYMENT, COMMERCE),
  'commerce.reconciliation_item_operations': linked(PAYMENT, COMMERCE),
  'commerce.reconciliation_items': linked(PAYMENT, COMMERCE, { resolved_by_user_id: STAFF }),
  'commerce.refund_checks': linked(PAYMENT, COMMERCE, { read_by_user_id: STAFF }),
  'commerce.not_taken_reads': linked(PAYMENT, COMMERCE, { read_by_user_id: STAFF }),
  'commerce.not_taken_read_holds': linked(PAYMENT, COMMERCE),
  'commerce.not_taken_confirmations': linked(PAYMENT, COMMERCE, {
    read_by_user_id: STAFF,
    confirmed_by_user_id: STAFF,
  }),
  'commerce.refund_confirmations': linked(PAYMENT, COMMERCE, {
    read_by_user_id: STAFF,
    confirmed_by_user_id: STAFF,
  }),
  'commerce.found_refunds': linked(PAYMENT, COMMERCE, { read_by_user_id: STAFF }),
  'commerce.found_refund_looks': linked(PAYMENT, COMMERCE, { read_by_user_id: STAFF }),
  'commerce.found_refund_records': linked(PAYMENT, COMMERCE, {
    read_by_user_id: STAFF,
    confirmed_by_user_id: STAFF,
  }),
  'commerce.found_refund_take_backs': linked(PAYMENT, COMMERCE, {
    read_by_user_id: STAFF,
    recorded_by_user_id: STAFF,
    confirmed_by_user_id: STAFF,
  }),
  'commerce.refund_take_backs': linked(PAYMENT, COMMERCE, {
    read_by_user_id: STAFF,
    confirmed_by_user_id: STAFF,
  }),
  'commerce.refund_fee_readings': linked('a check of a refund of a payment', COMMERCE),
  'commerce.refund_outside_decisions': linked('a refund of a payment', COMMERCE, {
    proposed_by_user_id: STAFF,
    decided_by_user_id: STAFF,
  }),
  'commerce.refund_outside_records': linked(PAYMENT, COMMERCE, {
    reference: 'what staff find a payment by, never who it went to',
    proposed_by_user_id: STAFF,
  }),
  'commerce.refunds': linked(PAYMENT, COMMERCE),
  'commerce.unreadable_provider_events': none(
    'which event of the payment provider could not be read, and at which company account',
  ),
  'commerce.work_order_service_facts': linked(PAYMENT, COMMERCE),

  // Diagnosis & AI: answers, transcripts and notes go; the case is given to an anonymous id
  'diagnosis.ai_analyses': linked(CASE, DIAGNOSIS, {
    input_references: 'kinds and ids of files and answers',
  }),
  'diagnosis.ai_hypotheses': linked(CASE, DIAGNOSIS),
  'diagnosis.ai_provider_calls': none(TECHNICAL),
  'diagnosis.ai_rollouts': none(CATALOGUE, { proposed_by: STAFF, decided_by: STAFF }),
  'diagnosis.case_openings': linked(CASE, DIAGNOSIS),
  'diagnosis.case_operations': none(MESSAGE_KEYS),
  'diagnosis.deletion_intents': erased({ writtenByRun: true }),
  'diagnosis.diagnostic_cases': erased({ set: { status: 'CLOSED' } }),
  'diagnosis.estimate_versions': leaves([words({ open: DIAGNOSIS })]),
  'diagnosis.estimates': linked(CASE, DIAGNOSIS),
  'diagnosis.human_reviews': erased({ exempt: { reviewer_user_id: STAFF } }),
  // the question set and its version are stored together or not at all; neither is personal
  'diagnosis.intake_answers': erased({
    set: {
      question_set_id: 'question-set',
      question_set_version: '1',
      earlier_answers: '{yes}',
    },
  }),
  'diagnosis.label_read_calls': none(TECHNICAL),
  'diagnosis.media_assets': erased({
    set: {
      object_key:
        'diagnostics/{id:diagnosis.diagnostic_cases}/original/{id:diagnosis.media_assets}',
      bucket: DRILL_BUCKET,
      owner_entity_id: '{id:diagnosis.diagnostic_cases}',
      retention_policy: 'DIAGNOSTIC_RAW_MEDIA',
    },
  }),
  'diagnosis.media_use_blocks': leaves([id({ open: DIAGNOSIS })]),
  'diagnosis.model_versions': none(CATALOGUE),
  'diagnosis.preliminary_scopes': leaves([words({ open: DIAGNOSIS })]),
  'diagnosis.prompt_versions': none(CATALOGUE),
  'diagnosis.recommendations': linked(CASE, DIAGNOSIS),
  'diagnosis.rule_versions': none(CATALOGUE),
  'diagnosis.safety_checks': linked(CASE, DIAGNOSIS),
  'diagnosis.safety_findings': linked(CASE, DIAGNOSIS),
  'diagnosis.transcripts': erased({ set: { source_type: 'HUMAN_REVIEWED' } }),

  // Ecosystem: partner companies and staff ids only (G-ECO-DEL-1)
  'ecosystem.aggregate_operations': none(MESSAGE_KEYS),
  'ecosystem.attention_items': none(ORGANIZATION, { resolved_by: STAFF }),
  'ecosystem.external_catalog_refs': none(ORGANIZATION),
  'ecosystem.external_identifiers': none(ORGANIZATION),
  'ecosystem.integration_credential_refs': none(ORGANIZATION),
  'ecosystem.integrations': none(ORGANIZATION),
  'ecosystem.partner_entitlements': none(ORGANIZATION, {
    granted_by_user_id: STAFF,
    revoked_by_user_id: STAFF,
  }),
  'ecosystem.partner_organizations': none(ORGANIZATION),
  'ecosystem.partners': none(ORGANIZATION),
  'ecosystem.sync_checkpoints': none(TECHNICAL),
  'ecosystem.webhook_deliveries': none(TECHNICAL),
  'ecosystem.webhook_endpoints': none(ORGANIZATION),

  // Engagement
  'engagement.aggregate_operations': none(MESSAGE_KEYS),
  'engagement.delivery_attempts': none(
    'goes with its notification; checked by the erasure test of Engagement',
  ),
  'engagement.email_send_claims': none(MESSAGE_KEYS),
  'engagement.erasure_intents': leaves([id({ open: ENGAGEMENT })], { writtenByRun: true }),
  'engagement.marketing_opt_out_requests': erased(),
  'engagement.message_templates': none(CATALOGUE),
  'engagement.notifications': erased(),
  'engagement.preference_projections': erased(),
  'engagement.promotional_sends': erased(),
  'engagement.referral_attributions': erased(),
  'engagement.referrals': erased({ set: { reference: '{code}', state: 'CREATED' } }),
  'engagement.reviews': erased(),
  'engagement.suppressions': leaves([id({ open: ENGAGEMENT })]),
  'engagement.template_versions': none(CATALOGUE),

  // Marketplace Fulfillment
  'fulfillment.aggregate_operations': none(MESSAGE_KEYS),
  'fulfillment.appointment_reschedules': leaves([id({ open: FULFILLMENT })]),
  'fulfillment.appointments': linked(REQUEST, FULFILLMENT),
  'fulfillment.assignments': linked(REQUEST, FULFILLMENT),
  // G-ID-009-4: a homeowner's answer to the question in the app names them; every other row names staff
  'fulfillment.dispatch_attempts': leaves([id({ open: FULFILLMENT })], {
    set: { mode: 'MANUAL', outcome_code: 'APP_QUESTION_KEEP_LOOKING', attempt_number: 2 },
    // the question it answers, asked by staff
    also: [
      {
        id: '{id:question}',
        actor_user_id: '{id:staff_member}',
        mode: 'MANUAL',
        outcome_code: 'APP_QUESTION_ASKED',
        attempt_number: 1,
      },
    ],
  }),
  'fulfillment.eta_records': linked(REQUEST, FULFILLMENT),
  'fulfillment.fulfillment_decisions': linked(REQUEST, FULFILLMENT),
  'fulfillment.job_offers': linked(REQUEST, FULFILLMENT),
  'fulfillment.match_candidates': linked(REQUEST, FULFILLMENT),
  'fulfillment.request_availability_windows': linked(REQUEST, FULFILLMENT),
  'fulfillment.service_requests': leaves([id({ open: FULFILLMENT })], {
    set: { postal_code: '77406' },
    exempt: { geography_scope: 'market, region and trade ids' },
  }),
  'fulfillment.technician_operational_locations': none(
    'a technician position by technician id; nothing writes it (OD-W4-05 A)',
  ),

  // Growth
  'growth.aggregate_operations': none(MESSAGE_KEYS),
  'growth.attributions': none('goes with its recipient; checked by the erasure test of Growth'),
  'growth.audience_definitions': none(CATALOGUE, { created_by_user_id: STAFF }),
  'growth.campaign_recipients': erased(),
  'growth.campaign_runs': none(CATALOGUE),
  'growth.campaign_triggers': none(CATALOGUE),
  'growth.campaign_versions': none(CATALOGUE, { created_by_user_id: STAFF }),
  'growth.campaigns': none(CATALOGUE, {
    created_by_user_id: STAFF,
    validated_by_user_id: STAFF,
    approved_by_user_id: STAFF,
  }),
  'growth.eligibility_rules': none(CATALOGUE),
  'growth.erasure_intents': leaves([id({ open: MARKETING })], { writtenByRun: true }),
  'growth.lifecycle_states': erased(),
  'growth.segments': none(CATALOGUE, { created_by_user_id: STAFF }),
  'growth.suppression_rules': none(CATALOGUE),

  // Home Intelligence: the home keeps its history (FD-14 statement 2); its address and the ids of who said it are not decided
  'home.communities': none(CATALOGUE),
  'home.equipment': linked(THE_HOME, IDENTITY),
  'home.equipment_categories': none(CATALOGUE),
  'home.equipment_identifiers': leaves([words({ kept: `${FD14_2} (serial numbers)` })]),
  'home.fact_disputes': leaves([id({ open: HOME })]),
  'home.fact_provenance': leaves([id({ open: HOME })], {
    set: {
      source_type: 'USER_PROVIDED',
      status: 'REPORTED',
      created_by_type: 'user',
      fact_id: '{id:home.facts}',
    },
  }),
  'home.facts': leaves([words({ kept: `${FD14_2} (equipment)` })], {
    set: { subject_type: 'property', attribute: 'drill.note', value: '"Planted {marker}"' },
  }),
  'home.installed_part_projections': leaves([id({ open: HOME_HISTORY })], {
    exempt: { recorded_by: SYSTEM },
  }),
  'home.maintenance_records': leaves([id({ open: HOME_ENTRIES }), words({ open: HOME_ENTRIES })], {
    set: { subject_type: 'property' },
  }),
  'home.markets': none(CATALOGUE),
  'home.part_equipment_fact_records': linked(THE_HOME, IDENTITY, { recorded_by: SYSTEM }),
  'home.properties': linked(THE_HOME, IDENTITY),
  'home.property_addresses': leaves([{ kind: 'street address', open: HOME }], {
    set: {
      line1: '{street}',
      line2: null,
      city: 'Drill City',
      region_code: 'TX',
      country_code: 'US',
      postal_code: '77406',
    },
  }),
  'home.property_systems': linked(THE_HOME, IDENTITY),
  'home.service_history_entries': leaves([id({ open: HOME_HISTORY })], {
    exempt: { recorded_by: SYSTEM },
  }),
  'home.service_history_findings': leaves([id({ open: HOME_HISTORY })], {
    exempt: { recorded_by: SYSTEM },
  }),
  'home.service_history_outcomes': leaves([id({ open: HOME_HISTORY })], {
    exempt: { recorded_by: SYSTEM },
  }),
  'home.service_region_coverage_versions': none(CATALOGUE, { recorded_by_id: STAFF }),
  'home.service_region_postal_codes': none(CATALOGUE),
  'home.service_regions': none(CATALOGUE),
  'home.service_request_links': leaves([id({ open: HOME_HISTORY })], {
    exempt: { recorded_by: SYSTEM },
  }),
  'home.system_categories': none(CATALOGUE),
  'home.waitlist_deletion_intents': erased({ writtenByRun: true }),
  'home.waitlist_entries': erased({ set: { created_at: '2026-01-01T00:00:00Z' } }),
  'home.warranties': leaves([id({ open: HOME_ENTRIES }), words({ open: HOME_ENTRIES })], {
    set: { subject_type: 'property' },
  }),

  // Customer & Identity
  'identity.auth_identity_references': erased({ set: { provider: 'drill', subject: '{subject}' } }),
  'identity.communication_preferences': erased(),
  'identity.consent_types': none(CATALOGUE),
  'identity.consents': leaves([id({ open: IDENTITY })], { set: { consent_type: 'marketing' } }),
  'identity.contact_addresses': erased({ set: { address: '{email}' } }),
  'identity.deletion_intents': leaves([id({ open: IDENTITY })], { writtenByRun: true }),
  'identity.deletion_requests': leaves([id({ open: IDENTITY })], { writtenByRun: true }),
  'identity.export_requests': leaves([id({ open: IDENTITY })], { writtenByRun: true }),
  'identity.household_invitations': leaves([id({ open: IDENTITY })], { set: ACCEPTED }),
  'identity.household_members': leaves([id({ open: IDENTITY })], {
    set: { household_role: 'owner' },
  }),
  'identity.household_role_permissions': none(CATALOGUE),
  'identity.household_roles': none(CATALOGUE),
  'identity.households': linked(THE_HOME, IDENTITY),
  'identity.organization_invitations': leaves([id({ open: IDENTITY })], {
    set: { ...ACCEPTED, secret_hash: '{hash}' },
  }),
  'identity.organization_memberships': leaves([id({ open: IDENTITY })]),
  'identity.permissions': none(CATALOGUE),
  'identity.property_access_grants': leaves([id({ open: IDENTITY })], {
    set: { grantee_type: 'user' },
  }),
  'identity.role_assignments': leaves([id({ open: IDENTITY })], {
    set: { scope_type: 'platform' },
  }),
  'identity.role_change_requests': leaves([id({ open: IDENTITY })], {
    exempt: { proposed_by: STAFF, decided_by: STAFF },
  }),
  'identity.role_permissions': none(CATALOGUE),
  'identity.roles': none(CATALOGUE),
  'identity.terms_acceptances': leaves([id({ open: IDENTITY })]),
  'identity.user_profiles': erased(),
  'identity.users': leaves([id({ kept: USER_ROW })], { set: { id: '{person}', status: 'ACTIVE' } }),

  // Intelligence
  'intelligence.aggregate_operations': none(MESSAGE_KEYS),
  'intelligence.analytics_facts': none(COUNTS),
  'intelligence.erasure_intents': leaves([id({ open: MARKETING })], { writtenByRun: true }),
  'intelligence.evaluation_links': erased({
    set: { link_kind: 'DIAGNOSTIC_CASE', reference_id: '{id:diagnosis.diagnostic_cases}' },
  }),
  'intelligence.event_projections': none(TECHNICAL),
  'intelligence.experiment_assignments': erased(),
  'intelligence.experiments': none(CATALOGUE),
  'intelligence.metric_definitions': none(CATALOGUE),
  'intelligence.metric_value_sources': none(COUNTS),
  'intelligence.metric_values': none(COUNTS),
  'intelligence.model_evaluations': erased(),

  // Operations
  'operations.internal_notes': leaves([words({ open: OPERATIONS })], {
    exempt: { author_user_id: STAFF },
  }),
  'operations.manual_actions': leaves([words({ open: OPERATIONS })], {
    exempt: { proposed_by_user_id: STAFF, authorized_by_user_id: STAFF },
  }),
  'operations.ops_assignments': linked(OPS_SUBJECT, OPERATIONS, {
    assignee_user_id: STAFF,
    assigned_by_user_id: STAFF,
  }),
  'operations.ops_case_signals': linked(OPS_SUBJECT, OPERATIONS),
  'operations.ops_cases': linked(OPS_SUBJECT, OPERATIONS),
  'operations.ops_escalations': linked(OPS_SUBJECT, OPERATIONS, { escalated_by_user_id: STAFF }),
  'operations.ops_queues': none(CATALOGUE),
  'operations.runbook_references': none(CATALOGUE),
  'operations.slas': none(CATALOGUE),
  'operations.timeline_entries': linked(OPS_SUBJECT, OPERATIONS),

  // Platform
  'platform.audit_events': leaves([id({ kept: FD14_3 }), words({ open: AUDIT_WORDS })], {
    set: { resource_type: 'user', resource_id: '{person}' },
    exempt: {
      before_summary: 'states, counts and the times a technician can work',
      after_summary: 'states, counts and the times a technician can work',
    },
  }),
  // the support contact is the company's own, never a person's
  'platform.business_setting_changes': none(CATALOGUE, {
    drafted_by: STAFF,
    validated_by: STAFF,
    approved_by: STAFF,
    closed_by: STAFF,
    value: SETTING,
  }),
  'platform.business_settings': none(CATALOGUE, { value: SETTING }),
  'platform.event_redeliveries': none(TECHNICAL, { requested_by_user_id: STAFF }),
  'platform.feature_flag_rollouts': none(CATALOGUE, {
    proposed_by: STAFF,
    decided_by: STAFF,
    rules: SETTING,
  }),
  'platform.feature_flags': none(CATALOGUE, { rules: SETTING }),
  // the person's own requests are forgotten; somebody else's saved answer can still name them, as when
  // the closing of another account made them the owner of the household
  'platform.idempotency_records': leaves([id({ expires: FD14_8 })], {
    set: { operation: 'http:drill', actor_id: 'drill:{subject}', idempotency_key: '{code}' },
    also: [
      {
        operation: 'http:drill',
        actor_id: 'drill:somebody-else',
        idempotency_key: 'other-{code}',
        response_snapshot_or_hash: '{"data":{"promotions":[{"user_id":"{person}"}]}}',
      },
    ],
  }),
  'platform.job_failures': leaves([id({ expires: FD14_8_YEAR })], {
    set: {
      entity_type: 'user',
      entity_id: '{person}',
      status: 'resolved',
      resolved_at: '2026-01-02T00:00:00Z',
      job_id: '{code}',
    },
  }),
  'platform.outbox_events': leaves([id({ expires: FD14_8 })], { writtenByRun: true }),
  'platform.payment_call_answer_amounts': linked(PAYMENT, COMMERCE),
  'platform.payment_call_answers': linked(PAYMENT, COMMERCE),
  'platform.payment_closed_call_charges': linked(PAYMENT, COMMERCE),
  'platform.payment_closed_call_fees': linked(PAYMENT, COMMERCE),
  'platform.payment_closed_call_reads': linked(PAYMENT, COMMERCE),
  'platform.payment_payout_reads': linked(PAYMENT, COMMERCE),
  'platform.payment_provider_call_amounts': linked(PAYMENT, COMMERCE),
  'platform.payment_provider_calls': linked(PAYMENT, COMMERCE),
  'platform.scheduled_jobs': none(TECHNICAL, { last_summary: 'counts of the last run' }),
  'platform.schema_versions': none(TECHNICAL, {
    name: 'the name of a migration file',
    checksum: 'the checksum of a migration file',
  }),

  // Trust & Risk
  'risk.claim_evidence': leaves([id({ kept: `${FD14_2_RECORDS} (claims)` })]),
  'risk.claim_transitions': leaves([id({ kept: `${FD14_2_RECORDS} (claims)` })]),
  'risk.claims': leaves([id({ kept: `${FD14_2_RECORDS} (claims)` })]),
  'risk.complaint_transitions': leaves([id({ open: 'OD-RISK-008-03' })], {
    set: { from_status: 'OPEN', to_status: 'TRIAGED' },
  }),
  'risk.complaints': leaves([id({ open: 'OD-RISK-008-03' })]),
  'risk.deletion_decisions': leaves([id({ open: RISK })], { writtenByRun: true }),
  'risk.eligibility_blocks': linked(RISK_SUBJECT, RISK, {
    created_by_actor_id: STAFF,
    cleared_by_actor_id: STAFF,
  }),
  'risk.fraud_signals': linked(RISK_SUBJECT, RISK, { created_by_actor_id: SYSTEM }),
  'risk.incidents': leaves([id({ open: 'OD-RISK-007-01' })]),
  'risk.manual_overrides': leaves([words({ open: RISK })], {
    set: { kind: 'TECHNICIAN_REINSTATEMENT' },
    exempt: {
      actor_id: STAFF,
      before_summary: 'states and counts',
      after_summary: 'states and counts',
    },
  }),
  'risk.payment_facts': linked(RISK_SUBJECT, RISK, { recorded_by_actor_id: SYSTEM }),
  'risk.policy_conditions': none(CATALOGUE, { value: SETTING }),
  'risk.policy_decisions': leaves([id({ open: RISK })], {
    set: { subject_type: 'user', subject_id: '{person}' },
    exempt: {
      inputs_scope: 'market and trade ids',
      inputs_context: 'the declared inputs of a rule',
    },
  }),
  'risk.policy_definitions': none(CATALOGUE),
  'risk.policy_versions': none(CATALOGUE, {
    created_by_actor_id: STAFF,
    approved_by_actor_id: STAFF,
  }),
  'risk.retention_holds': leaves([id({ open: RISK }), words({ open: RISK })], {
    writtenByRun: true,
    exempt: { placed_by_actor_id: STAFF, released_by_actor_id: STAFF },
  }),
  'risk.risk_findings': linked(RISK_SUBJECT, RISK, { created_by_actor_id: STAFF_OR_SYSTEM }),

  // Service Execution
  'service.aggregate_operations': none(MESSAGE_KEYS),
  'service.completion_evidence': leaves([id({ open: SERVICE })], {
    set: {
      evidence_kind: 'AFTER',
      object_key: 'work-orders/{id:service.work_orders}/after/{id:service.completion_evidence}',
    },
  }),
  'service.customer_concerns': leaves([id({ open: SERVICE }), words({ open: SERVICE })]),
  'service.customer_signoffs': leaves([id({ open: SERVICE })], {
    exempt: { recorded_by_user_id: STAFF },
  }),
  'service.installed_parts': leaves([words({ open: SERVICE })]),
  'service.needs_person_records': linked(REQUEST, SERVICE),
  'service.refused_completions': linked(REQUEST, SERVICE),
  'service.rejection_path_choices': leaves([id({ open: SERVICE })], {
    set: { confirmed_at: '2026-01-02T00:00:00Z' },
  }),
  'service.scope_changes': leaves([id({ open: SERVICE })], {
    set: { status: 'APPROVED', decided_at: '2026-01-02T00:00:00Z' },
  }),
  'service.scope_confirmations': linked(REQUEST, SERVICE),
  'service.scope_version_price_lines': linked(REQUEST, SERVICE),
  'service.scope_version_prices': linked(REQUEST, SERVICE),
  'service.scope_versions': leaves([words({ open: SERVICE })]),
  'service.service_outcomes': leaves([id({ open: SERVICE }), words({ open: SERVICE })]),
  'service.technician_completions': linked(REQUEST, SERVICE),
  'service.technician_findings': leaves([words({ open: SERVICE })]),
  'service.work_orders': linked(REQUEST, SERVICE),
  'service.work_tasks': leaves([words({ open: SERVICE })]),

  // Marketplace Supply: the person as a technician and as the owner of a one-person company
  'supply.aggregate_operations': none(MESSAGE_KEYS),
  'supply.availability': linked(TECHNICIAN, SUPPLY),
  'supply.background_checks': linked(TECHNICIAN, SUPPLY_DOCUMENTS),
  'supply.contractor_agreement_acceptances': leaves([id({ open: SUPPLY })]),
  'supply.contractors': leaves([words({ open: SUPPLY })]),
  'supply.credentials': linked(TECHNICIAN, SUPPLY_DOCUMENTS, { decided_by_user_id: STAFF }),
  'supply.eligibility_decisions': linked(TECHNICIAN, SUPPLY),
  'supply.eligibility_recalculation_requests': none(TECHNICAL),
  'supply.equipment_expertise': linked(TECHNICIAN, SUPPLY),
  'supply.evidence_objects': leaves([id({ open: SUPPLY_DOCUMENTS })], {
    set: { object_key: 'credentials/{id:supply.credentials}/{id:supply.evidence_objects}' },
  }),
  'supply.insurance_policies': leaves([words({ open: SUPPLY_DOCUMENTS })]),
  'supply.job_preferences': linked(TECHNICIAN, SUPPLY),
  'supply.licenses': leaves([words({ open: SUPPLY_DOCUMENTS })]),
  'supply.manual_confirmations': linked(TECHNICIAN, SUPPLY, {
    confirmed_by_user_id: STAFF,
  }),
  'supply.minimum_tickets': linked(TECHNICIAN, SUPPLY),
  'supply.service_profiles': linked(TECHNICIAN, SUPPLY, { approved_by_user_id: STAFF }),
  'supply.service_zones': linked(TECHNICIAN, SUPPLY),
  'supply.skills': none(CATALOGUE),
  'supply.technician_skills': linked(TECHNICIAN, SUPPLY),
  'supply.technicians': leaves([id({ open: SUPPLY })]),
  'supply.trades': none(CATALOGUE),
  'supply.training_records': linked(TECHNICIAN, SUPPLY, { recorded_by_user_id: STAFF }),
});

/** Rows without the person that a command of the run needs: the planted rows point at them. */
export const SUPPORTING_TABLES = [
  'growth.campaign_runs',
  'home.properties',
  'identity.households',
] as const;

/** What is left outside PostgreSQL: the stored files by their first folder, and Redis by its purpose. */
export const PLACES: Readonly<Record<string, readonly Leftover[]>> = Object.freeze({
  'files:credentials': [words({ open: SUPPLY_DOCUMENTS })],
  'files:work-orders': [words({ open: SERVICE })],
  // a finished queue job keeps its event, with the account id, until the worker's hourly clean-up
  'redis:queue': [id({ expires: QUEUE_JOBS })],
});
