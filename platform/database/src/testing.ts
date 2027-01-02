/**
 * @fixora/platform-database/testing (FIX-EVT-004, decision D5).
 *
 * Test-only administration of the dedicated integration-test database, shared by every package
 * whose suite needs a real PostgreSQL (the audit and outbox suites carried copies until FIX-EVT-004
 * replaced them with this one implementation). It uses only the public API of this package, never the driver,
 * except for `applyBundledMigrations` (FIX-DEP-007 D4), which runs the package's own migration runner on the
 * handle's pool so the ledger and the structure match as `pnpm db:migrate` leaves them. The guard is
 * the same for every suite: an approved schema, and anything inside it, is touched only when the
 * schema carries exactly `TEST_MARKER` as its PostgreSQL comment, which only these suites write.
 * Nothing is inferred from the database name, `DROP SCHEMA` is never `CASCADE`, no database is
 * ever created or dropped, no schema outside the approved set is touched, and only the objects a
 * suite declares are removed. `setUp` and `tearDown` refuse before touching anything when any
 * existing approved schema lacks the marker (one snapshot of the schema comments per call).
 * Test-only by contract: the shared lint preset refuses this entry outside test files.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { type Database, type TransactionOptions, handleInternals } from './database.js';
import { runMigrations } from './migrations/runner.js';
import { APPROVED_SCHEMAS, isApprovedSchema } from './schemas.js';
import { DriverQueryError } from './driver.js';
import { normalizeStatementFailure } from './transaction/normalize.js';
import type { QueryParam } from './transaction/params.js';
import type { QueryRow, Transaction } from './transaction/transaction.js';

/** The error of a transaction that PostgreSQL ended with this SQLSTATE, as a caller gets it. */
export const endedWith = (sqlstate: string): Error =>
  normalizeStatementFailure(
    new DriverQueryError({
      kind: 'statement',
      sqlstate,
      constraint: undefined,
      schema: undefined,
      table: undefined,
      cause: undefined,
    }),
  );

/** The marker every database suite writes as the comment of a schema it created. */
export const TEST_MARKER =
  'FIX-DATA-001 integration test schema: created by the platform-database test suite; safe to drop';

const MIGRATION_FILE = /^\d{4}_[a-z0-9-]+\.sql$/;
const QUALIFIED_NAME = /^([a-z][a-z0-9_]*)\.([a-z][a-z0-9_]*)$/;
// A signature: no argument, or argument types such as `(text)`, `(text, uuid)` (FIX-ID-003) or
// `(text,uuid)`, as PostgreSQL itself writes one.
const QUALIFIED_FUNCTION =
  /^([a-z][a-z0-9_]*)\.([a-z][a-z0-9_]*)\((?:[a-z][a-z0-9_ ]*(?:, ?[a-z][a-z0-9_ ]*)*)?\)$/;

/**
 * The tables the bundled migration set creates, sorted by name, one per line, for the `tables` of a
 * suite that sets `applyBundledMigrations` (FIX-ID-001 D14). The one list every such suite shares,
 * so a migration that adds a table changes this constant, not each suite; the migration-gate suite
 * holds it equal to the catalogue after the bundled set is applied. Sorted rather than in drop
 * order since 2026-11-29 (docs/implementation/derived-count-pins-plan.md): `tearDown` derives the
 * drop order from the foreign keys, so two migrations' additions land on different lines. The
 * ledger is not listed: `tearDown` drops it.
 */
export const BUNDLED_MIGRATION_TABLES: readonly string[] = Object.freeze([
  'commerce.aggregate_operations',
  'commerce.check_failures',
  'commerce.customer_payment_profile_references',
  'commerce.customer_reference_intents',
  'commerce.dispute_check_returns',
  'commerce.dispute_checks',
  'commerce.disputes',
  'commerce.false_charge_reviews',
  'commerce.found_payouts',
  'commerce.found_refund_looks',
  'commerce.found_refund_records',
  'commerce.found_refund_take_backs',
  'commerce.found_refunds',
  'commerce.hold_looks',
  'commerce.item_settlements',
  'commerce.kept_hold_charges',
  'commerce.kept_hold_decisions',
  'commerce.not_taken_confirmations',
  'commerce.not_taken_read_holds',
  'commerce.not_taken_reads',
  'commerce.payee_amounts',
  'commerce.payee_onboarding_intents',
  'commerce.payee_provider_references',
  'commerce.payee_setup_people',
  'commerce.payee_status_items',
  'commerce.payee_status_readings',
  'commerce.payment_authorizations',
  'commerce.payment_captures',
  'commerce.payments',
  'commerce.payout_adjustments',
  'commerce.payout_claim_holds',
  'commerce.payout_list_checks',
  'commerce.payout_outcome_reviews',
  'commerce.payout_release_intents',
  'commerce.payout_release_repeats',
  'commerce.payouts',
  'commerce.platform_fees',
  'commerce.processing_fees',
  'commerce.provider_call_intents',
  'commerce.provider_call_read_attempts',
  'commerce.provider_event_fact_amounts',
  'commerce.provider_event_fact_sweep_failures',
  'commerce.provider_event_fact_sweeps',
  'commerce.provider_event_facts',
  'commerce.provider_events',
  'commerce.reconciliation_item_operations',
  'commerce.reconciliation_items',
  'commerce.refund_checks',
  'commerce.refund_confirmations',
  'commerce.refund_fee_readings',
  'commerce.refund_outside_decisions',
  'commerce.refund_outside_records',
  'commerce.refund_take_backs',
  'commerce.refunds',
  'commerce.request_confirmers',
  'commerce.unreadable_provider_events',
  'commerce.work_order_service_facts',
  'diagnosis.ai_analyses',
  'diagnosis.ai_hypotheses',
  'diagnosis.ai_provider_calls',
  'diagnosis.ai_rollouts',
  'diagnosis.case_openings',
  'diagnosis.case_operations',
  'diagnosis.deletion_intents',
  'diagnosis.diagnostic_cases',
  'diagnosis.estimate_versions',
  'diagnosis.estimates',
  'diagnosis.human_reviews',
  'diagnosis.intake_answers',
  'diagnosis.label_read_calls',
  'diagnosis.media_assets',
  'diagnosis.media_use_blocks',
  'diagnosis.model_versions',
  'diagnosis.preliminary_scopes',
  'diagnosis.prompt_versions',
  'diagnosis.recommendations',
  'diagnosis.rule_versions',
  'diagnosis.safety_checks',
  'diagnosis.safety_findings',
  'diagnosis.transcripts',
  'ecosystem.aggregate_operations',
  'ecosystem.attention_items',
  'ecosystem.external_catalog_refs',
  'ecosystem.external_identifiers',
  'ecosystem.integration_credential_refs',
  'ecosystem.integrations',
  'ecosystem.partner_entitlements',
  'ecosystem.partner_organizations',
  'ecosystem.partners',
  'ecosystem.sync_checkpoints',
  'ecosystem.webhook_deliveries',
  'ecosystem.webhook_endpoints',
  'engagement.aggregate_operations',
  'engagement.delivery_attempts',
  'engagement.email_send_claims',
  'engagement.erasure_intents',
  'engagement.marketing_opt_out_requests',
  'engagement.message_templates',
  'engagement.notifications',
  'engagement.preference_projections',
  'engagement.promotional_sends',
  'engagement.referral_attributions',
  'engagement.referrals',
  'engagement.reviews',
  'engagement.suppressions',
  'engagement.template_versions',
  'fulfillment.aggregate_operations',
  'fulfillment.appointment_reschedules',
  'fulfillment.appointments',
  'fulfillment.assignments',
  'fulfillment.dispatch_attempts',
  'fulfillment.eta_records',
  'fulfillment.fulfillment_decisions',
  'fulfillment.job_offers',
  'fulfillment.match_candidates',
  'fulfillment.request_availability_windows',
  'fulfillment.service_requests',
  'fulfillment.technician_operational_locations',
  'growth.aggregate_operations',
  'growth.attributions',
  'growth.audience_definitions',
  'growth.campaign_recipients',
  'growth.campaign_runs',
  'growth.campaign_triggers',
  'growth.campaign_versions',
  'growth.campaigns',
  'growth.eligibility_rules',
  'growth.erasure_intents',
  'growth.lifecycle_states',
  'growth.segments',
  'growth.suppression_rules',
  'home.communities',
  'home.equipment',
  'home.equipment_categories',
  'home.equipment_identifiers',
  'home.fact_disputes',
  'home.fact_provenance',
  'home.facts',
  'home.installed_part_projections',
  'home.maintenance_records',
  'home.markets',
  'home.part_equipment_fact_records',
  'home.properties',
  'home.property_addresses',
  'home.property_systems',
  'home.service_history_entries',
  'home.service_history_findings',
  'home.service_history_outcomes',
  'home.service_region_coverage_versions',
  'home.service_region_postal_codes',
  'home.service_regions',
  'home.service_request_links',
  'home.system_categories',
  'home.waitlist_deletion_intents',
  'home.waitlist_entries',
  'home.warranties',
  'identity.auth_identity_references',
  'identity.communication_preferences',
  'identity.consent_types',
  'identity.consents',
  'identity.contact_addresses',
  'identity.deletion_intents',
  'identity.deletion_requests',
  'identity.export_requests',
  'identity.household_invitations',
  'identity.household_members',
  'identity.household_role_permissions',
  'identity.household_roles',
  'identity.households',
  'identity.organization_invitations',
  'identity.organization_memberships',
  'identity.permissions',
  'identity.property_access_grants',
  'identity.role_assignments',
  'identity.role_change_requests',
  'identity.role_permissions',
  'identity.roles',
  'identity.terms_acceptances',
  'identity.user_profiles',
  'identity.users',
  'intelligence.aggregate_operations',
  'intelligence.analytics_facts',
  'intelligence.erasure_intents',
  'intelligence.evaluation_links',
  'intelligence.event_projections',
  'intelligence.experiment_assignments',
  'intelligence.experiments',
  'intelligence.metric_definitions',
  'intelligence.metric_value_sources',
  'intelligence.metric_values',
  'intelligence.model_evaluations',
  'operations.internal_notes',
  'operations.manual_actions',
  'operations.ops_assignments',
  'operations.ops_case_signals',
  'operations.ops_cases',
  'operations.ops_escalations',
  'operations.ops_queues',
  'operations.runbook_references',
  'operations.slas',
  'operations.timeline_entries',
  'platform.audit_events',
  'platform.business_setting_changes',
  'platform.business_settings',
  'platform.event_redeliveries',
  'platform.feature_flag_rollouts',
  'platform.feature_flags',
  'platform.idempotency_records',
  'platform.job_failures',
  'platform.outbox_events',
  'platform.payment_call_answer_amounts',
  'platform.payment_call_answers',
  'platform.payment_closed_call_charges',
  'platform.payment_closed_call_fees',
  'platform.payment_closed_call_reads',
  'platform.payment_payout_reads',
  'platform.payment_provider_call_amounts',
  'platform.payment_provider_calls',
  'platform.scheduled_jobs',
  'risk.claim_evidence',
  'risk.claim_transitions',
  'risk.claims',
  'risk.complaint_transitions',
  'risk.complaints',
  'risk.deletion_decisions',
  'risk.eligibility_blocks',
  'risk.fraud_signals',
  'risk.incidents',
  'risk.manual_overrides',
  'risk.payment_facts',
  'risk.policy_conditions',
  'risk.policy_decisions',
  'risk.policy_definitions',
  'risk.policy_versions',
  'risk.retention_holds',
  'risk.risk_findings',
  'service.aggregate_operations',
  'service.completion_evidence',
  'service.customer_concerns',
  'service.customer_signoffs',
  'service.installed_parts',
  'service.needs_person_records',
  'service.refused_completions',
  'service.rejection_path_choices',
  'service.scope_changes',
  'service.scope_confirmations',
  'service.scope_version_price_lines',
  'service.scope_version_prices',
  'service.scope_versions',
  'service.service_outcomes',
  'service.technician_completions',
  'service.technician_findings',
  'service.work_orders',
  'service.work_tasks',
  'supply.aggregate_operations',
  'supply.availability',
  'supply.background_checks',
  'supply.contractor_agreement_acceptances',
  'supply.contractors',
  'supply.credentials',
  'supply.eligibility_decisions',
  'supply.eligibility_recalculation_requests',
  'supply.equipment_expertise',
  'supply.evidence_objects',
  'supply.insurance_policies',
  'supply.job_preferences',
  'supply.licenses',
  'supply.manual_confirmations',
  'supply.minimum_tickets',
  'supply.service_profiles',
  'supply.service_zones',
  'supply.skills',
  'supply.technician_skills',
  'supply.technicians',
  'supply.trades',
  'supply.training_records',
]);

/** The sequences of the bundled set that belong to no table; the others go with their column. */
const BUNDLED_MIGRATION_SEQUENCES: readonly string[] = Object.freeze(['platform.event_order_seq']);

/** The functions the bundled migration set creates, sorted by name, dropped after the tables (FIX-ID-001 D14). */
export const BUNDLED_MIGRATION_FUNCTIONS: readonly string[] = Object.freeze([
  'commerce.customer_reference_intents_guard()',
  'commerce.disputes_guard()',
  'commerce.false_charge_reviews_guard()',
  'commerce.item_settlements_guard()',
  'commerce.kept_hold_decisions_guard()',
  'commerce.lock_payee_people(uuid,text)',
  'commerce.number_item_closing()',
  'commerce.number_request_change()',
  'commerce.payee_onboarding_intents_guard()',
  'commerce.payee_setup_by_another_person()',
  'commerce.payments_beside_live_guard()',
  'commerce.payments_guard()',
  'commerce.payout_claim_holds_guard()',
  'commerce.payout_outcome_reviews_guard()',
  'commerce.payout_release_by_another_person()',
  'commerce.payout_release_intents_guard()',
  'commerce.payout_release_repeats_guard()',
  'commerce.payouts_guard()',
  'commerce.provider_call_intents_guard()',
  'commerce.reconciliation_items_guard()',
  'commerce.refund_outside_decisions_guard()',
  'commerce.refunds_guard()',
  'commerce.reject_append_only_change()',
  'commerce.reject_delete()',
  'diagnosis.ai_rollouts_guard()',
  'diagnosis.deletion_intents_guard()',
  'diagnosis.media_assets_guard()',
  'diagnosis.recommendations_trade_guard()',
  'diagnosis.reject_delete()',
  'diagnosis.reject_update()',
  'ecosystem.attention_items_guard()',
  'ecosystem.external_catalog_refs_guard()',
  'ecosystem.external_identifiers_guard()',
  'ecosystem.integration_credential_refs_guard()',
  'ecosystem.integrations_guard()',
  'ecosystem.partner_entitlements_guard()',
  'ecosystem.reject_append_only_change()',
  'ecosystem.reject_delete()',
  'ecosystem.sync_checkpoints_guard()',
  'ecosystem.webhook_deliveries_guard()',
  'ecosystem.webhook_endpoints_guard()',
  'engagement.delivery_attempts_guard()',
  'engagement.erasure_intents_guard()',
  'engagement.erasure_intents_insert_guard()',
  'engagement.is_erasable_user(uuid)',
  'engagement.marketing_opt_out_requests_guard()',
  'engagement.message_templates_class_guard()',
  'engagement.message_templates_guard()',
  'engagement.notifications_class_guard()',
  'engagement.notifications_final_reason_guard()',
  'engagement.notifications_guard()',
  'engagement.notifications_read_guard()',
  'engagement.notifications_stale_guard()',
  'engagement.notifications_withheld_guard()',
  'engagement.preference_projections_guard()',
  'engagement.promotional_sends_guard()',
  'engagement.referrals_guard()',
  'engagement.referrals_insert_guard()',
  'engagement.reject_append_only_change()',
  'engagement.reject_delete()',
  'engagement.reject_delete_unless_erased()',
  'engagement.reviews_answers_guard()',
  'engagement.reviews_guard()',
  'fulfillment.appointments_guard()',
  'fulfillment.assignments_guard()',
  'fulfillment.job_offers_guard()',
  'fulfillment.match_candidates_guard()',
  'fulfillment.reject_append_only_change()',
  'fulfillment.reject_delete()',
  'fulfillment.service_requests_guard()',
  'growth.campaign_recipients_guard()',
  'growth.campaign_runs_guard()',
  'growth.campaign_version_children_guard()',
  'growth.campaign_version_validated_guard()',
  'growth.campaign_versions_drafter_guard()',
  'growth.campaign_versions_guard()',
  'growth.campaigns_approval_guard()',
  'growth.campaigns_guard()',
  'growth.erasure_intents_guard()',
  'growth.erasure_intents_insert_guard()',
  'growth.is_erasable_user(uuid)',
  'growth.lifecycle_states_guard()',
  'growth.reject_append_only_change()',
  'growth.reject_delete()',
  'growth.reject_delete_unless_erased()',
  'growth.require_read_committed(text)',
  'growth.segments_guard()',
  'home.fact_disputes_status_check()',
  'home.facts_guard()',
  'home.facts_superseded_successor_check()',
  'home.properties_guard()',
  'home.reject_append_only_change()',
  'home.waitlist_deletion_intents_guard()',
  'identity.contact_addresses_guard()',
  'identity.deletion_intents_guard()',
  'identity.deletion_requests_guard()',
  'identity.export_requests_guard()',
  'identity.household_invitations_status_guard()',
  'identity.household_members_transition_guard()',
  'identity.household_owner_check()',
  'identity.is_marketing_topic(text)',
  'identity.lifecycle_end_guard()',
  'identity.marketing_consent_guard()',
  'identity.marketing_withdrawal_disable()',
  'identity.organization_invitations_reject_delete()',
  'identity.organization_invitations_status_guard()',
  'identity.organization_memberships_end_guard()',
  'identity.reject_append_only_change()',
  'identity.role_assignments_admin_last_guard()',
  'identity.role_assignments_organization_guard()',
  'identity.role_change_requests_guard()',
  'identity.users_status_guard()',
  'intelligence.erasing_by_source_event()',
  'intelligence.erasure_intents_guard()',
  'intelligence.erasure_intents_insert_guard()',
  'intelligence.event_projections_guard()',
  'intelligence.experiment_assignments_guard()',
  'intelligence.experiments_guard()',
  'intelligence.metric_definitions_guard()',
  'intelligence.metric_value_sources_delete_guard()',
  'intelligence.metric_value_sources_insert_guard()',
  'intelligence.metric_values_guard()',
  'intelligence.model_evaluations_guard()',
  'intelligence.projection_rows_delete_guard()',
  'intelligence.reject_append_only_change()',
  'intelligence.reject_delete()',
  'intelligence.reject_truncate()',
  'intelligence.require_read_committed(text)',
  'operations.manual_actions_guard()',
  'operations.ops_assignments_guard()',
  'operations.ops_cases_guard()',
  'operations.reject_append_only_change()',
  'operations.reject_delete()',
  'operations.runbook_references_guard()',
  'platform.audit_events_append_only()',
  'platform.business_setting_changes_guard()',
  'platform.business_setting_value_valid(text,jsonb)',
  'platform.business_settings_guard()',
  'platform.feature_flag_rollouts_guard()',
  'platform.feature_flag_rules_valid(jsonb)',
  'platform.feature_flags_guard()',
  'platform.outbox_events_event_immutable()',
  'platform.payment_call_answers_guard()',
  'platform.payment_closed_call_charges_append_only()',
  'platform.payment_closed_call_fees_append_only()',
  'platform.payment_closed_call_reads_append_only()',
  'platform.payment_closed_call_reads_hold_request()',
  'platform.payment_payout_reads_append_only()',
  'risk.deletion_decisions_guard()',
  'risk.guard_claim_evidence_insert()',
  'risk.guard_claim_insert()',
  'risk.guard_claim_transition_insert()',
  'risk.guard_claim_update()',
  'risk.guard_complaint_insert()',
  'risk.guard_complaint_transition_insert()',
  'risk.guard_complaint_update()',
  'risk.guard_eligibility_block_insert()',
  'risk.guard_eligibility_block_update()',
  'risk.guard_exclusive_active()',
  'risk.guard_incident_insert()',
  'risk.guard_policy_condition_write()',
  'risk.guard_policy_definition_update()',
  'risk.guard_policy_version_transition()',
  'risk.guard_policy_version_update()',
  'risk.guard_retention_hold_transition()',
  'risk.guard_retention_hold_update()',
  'risk.guard_risk_finding_update()',
  'risk.reject_append_only_change()',
  'risk.reject_delete()',
  'service.completion_evidence_guard()',
  'service.reject_append_only_change()',
  'service.reject_delete()',
  'service.rejection_path_choices_guard()',
  'service.scope_changes_guard()',
  'service.scope_version_prices_sum_check()',
  'service.scope_version_prices_version_open()',
  'service.work_orders_guard()',
  'service.work_orders_keep_work_start()',
  'supply.credentials_guard()',
  'supply.evidence_objects_guard()',
  'supply.reference_reject_delete()',
  'supply.reject_append_only_change()',
  'supply.reject_update()',
  'supply.skills_reference_guard()',
  'supply.trades_reference_guard()',
]);

/** The text of one migration this package owns, by file name, for a suite that applies it itself. */
export function migrationSql(fileName: string): string {
  if (typeof fileName !== 'string' || !MIGRATION_FILE.test(fileName)) {
    throw new TypeError(
      'migrationSql: fileName must be a migration file name such as 0001_name.sql',
    );
  }
  return readFileSync(fileURLToPath(new URL(`../migrations/${fileName}`, import.meta.url)), 'utf8');
}

export interface ProbeTableSpec {
  /** Schema-qualified name in an approved schema, for example `operations.evt004_probe_effect`. */
  readonly name: string;
  /** The column list of the `CREATE TABLE`, for example `id text PRIMARY KEY, state text NOT NULL`. */
  readonly columns: string;
}

export interface DatabaseTestAdminOptions {
  /** Migration SQL applied in order by `setUp`, after the schemas are provisioned and marked. */
  readonly migrations?: readonly string[];
  /**
   * FIX-DEP-007 D4: `setUp` applies every migration bundled with this package through the package's
   * own runner, after the schemas are provisioned and marked, so the ledger `platform.schema_versions`
   * holds them and the migration gate (`Database.awaitMigrations`) passes. Needs a handle created by
   * `createDatabase`; not together with `migrations`. The suite still declares the `tables` and
   * `functions` the bundled set creates, for `tearDown`: `BUNDLED_MIGRATION_TABLES` and
   * `BUNDLED_MIGRATION_FUNCTIONS` (FIX-ID-001 D14).
   */
  readonly applyBundledMigrations?: boolean;
  /** Test-only tables created by `setUp` and dropped first by `tearDown`. */
  readonly probeTables?: readonly ProbeTableSpec[];
  /** Schema-qualified tables the migrations create, dropped by `tearDown` in this order. */
  readonly tables?: readonly string[];
  /** Schema-qualified function signatures, `platform.fn()`, dropped by `tearDown` after the tables. */
  readonly functions?: readonly string[];
}

export interface DatabaseTestAdmin {
  /** Name to comment of every approved schema that exists. */
  approvedSchemaState(): Promise<ReadonlyMap<string, string | null>>;
  /** Refuses unless every existing approved schema carries the marker: the database is dedicated. */
  assertDedicated(): Promise<void>;
  /** Provisions the fourteen schemas, marks them, applies the migrations (or the bundled set through the runner), creates the probe tables. */
  setUp(): Promise<void>;
  /** Removes the probe tables, the declared tables and functions, a leftover ledger, then the schemas. */
  tearDown(): Promise<void>;
  /** One read or write in its own transaction, for assertions and fixtures. */
  rows<Row extends QueryRow>(sql: string, params?: readonly QueryParam[]): Promise<Row[]>;
}

const SCHEMA_STATE_SQL = `
  SELECT n.nspname AS name, obj_description(n.oid, 'pg_namespace') AS comment
  FROM pg_catalog.pg_namespace n WHERE n.nspname = ANY($1::text[]) ORDER BY n.nspname`;

const EXISTING_TABLES_SQL =
  'SELECT name FROM unnest($1::text[]) AS t (name) WHERE to_regclass(name) IS NOT NULL';
const EXISTING_FUNCTIONS_SQL =
  'SELECT name FROM unnest($1::text[]) AS f (name) WHERE to_regprocedure(name) IS NOT NULL';

/**
 * How many objects `tearDown` drops in one transaction. One each took most of the time of a suite's
 * reset (about 500 objects, four round trips and a commit for each); all in one would hold a lock on
 * every table and index at once, beside the other packages' suites on the same server.
 */
const DROPS_PER_TRANSACTION = 40;

function schemaOf(qualified: string, kind: string, pattern: RegExp): string {
  const schema = pattern.exec(qualified)?.[1];
  if (schema === undefined || !isApprovedSchema(schema)) {
    throw new TypeError(
      `createDatabaseTestAdmin: ${kind} "${qualified}" must be <approved schema>.<name>${kind === 'function' ? '(<argument types>)' : ''} in lower case`,
    );
  }
  return schema;
}

function uniqueOrThrow(names: readonly string[], kind: string): void {
  if (new Set(names).size !== names.length) {
    throw new TypeError(`createDatabaseTestAdmin: ${kind} names must be unique`);
  }
}

/**
 * The order to drop `tables` in: a table only after every other listed table that references it
 * (`references`: foreign keys as child and parent, schema-qualified). Ties keep the listed order.
 * A cycle cannot be ordered; its tables keep the listed order, and the drop then fails as it would
 * have, never with `CASCADE`.
 */
export function dropOrder(
  tables: readonly string[],
  references: readonly { readonly child: string; readonly parent: string }[],
): string[] {
  const remaining = [...tables];
  const order: string[] = [];
  const referenced = (table: string) =>
    references.some(
      (edge) => edge.parent === table && edge.child !== table && remaining.includes(edge.child),
    );
  while (remaining.length > 0) {
    const next = remaining.findIndex((table) => !referenced(table));
    if (next === -1) return [...order, ...remaining];
    order.push(...remaining.splice(next, 1));
  }
  return order;
}

const FOREIGN_KEYS_SQL = `SELECT cn.nspname || '.' || cc.relname AS child, pn.nspname || '.' || pc.relname AS parent
  FROM pg_catalog.pg_constraint k
  JOIN pg_catalog.pg_class cc ON cc.oid = k.conrelid
  JOIN pg_catalog.pg_namespace cn ON cn.oid = cc.relnamespace
  JOIN pg_catalog.pg_class pc ON pc.oid = k.confrelid
  JOIN pg_catalog.pg_namespace pn ON pn.oid = pc.relnamespace
  WHERE k.contype = 'f'`;

export function createDatabaseTestAdmin(
  database: Database,
  options: DatabaseTestAdminOptions = {},
): DatabaseTestAdmin {
  const candidate: unknown = database;
  if (
    typeof candidate !== 'object' ||
    candidate === null ||
    typeof (candidate as { transaction?: unknown }).transaction !== 'function'
  ) {
    throw new TypeError('createDatabaseTestAdmin: database must be a Database');
  }
  const migrations = options.migrations ?? [];
  const applyBundled = options.applyBundledMigrations ?? false;
  if (typeof applyBundled !== 'boolean') {
    throw new TypeError('createDatabaseTestAdmin: applyBundledMigrations must be a boolean');
  }
  const internals = applyBundled ? handleInternals(database) : undefined;
  if (applyBundled && internals === undefined) {
    throw new TypeError(
      'createDatabaseTestAdmin: applyBundledMigrations needs a Database created by createDatabase',
    );
  }
  if (applyBundled && migrations.length > 0) {
    throw new TypeError(
      'createDatabaseTestAdmin: applyBundledMigrations and migrations are exclusive; the bundled set already holds every migration',
    );
  }
  const probeTables = options.probeTables ?? [];
  const tables = options.tables ?? [];
  const functions = options.functions ?? [];
  if (!migrations.every((sql) => typeof sql === 'string' && sql.trim() !== '')) {
    throw new TypeError('createDatabaseTestAdmin: migrations must be non-empty SQL strings');
  }
  for (const probe of probeTables) {
    const columns: unknown = probe.columns;
    if (typeof columns !== 'string' || columns.trim() === '') {
      throw new TypeError(`createDatabaseTestAdmin: probe table "${probe.name}" needs columns`);
    }
    schemaOf(probe.name, 'probe table', QUALIFIED_NAME);
  }
  for (const table of tables) schemaOf(table, 'table', QUALIFIED_NAME);
  for (const fn of functions) schemaOf(fn, 'function', QUALIFIED_FUNCTION);
  uniqueOrThrow([...probeTables.map((p) => p.name), ...tables], 'table');
  uniqueOrThrow(functions, 'function');

  const run = (sql: string): Promise<unknown> => database.transaction((tx) => tx.query(sql));

  const approvedSchemaState = async (): Promise<ReadonlyMap<string, string | null>> => {
    const result = await database.transaction((tx) =>
      tx.query<{ name: string; comment: string | null }>(SCHEMA_STATE_SQL, [
        APPROVED_SCHEMAS.map((schema) => schema.name),
      ]),
    );
    return new Map(result.rows.map((row) => [row.name, row.comment]));
  };

  /** The `names` that exist, in the order given: one read for all of them. */
  const existing = async (sql: string, names: readonly string[]): Promise<string[]> => {
    if (names.length === 0) return [];
    const result = await database.transaction((tx) => tx.query<{ name: string }>(sql, [names]));
    const found = new Set(result.rows.map((row) => row.name));
    return names.filter((name) => found.has(name));
  };
  const existingTables = (names: readonly string[]) => existing(EXISTING_TABLES_SQL, names);
  const existingFunctions = (names: readonly string[]) => existing(EXISTING_FUNCTIONS_SQL, names);
  /** Drops one object per statement, in order, `DROPS_PER_TRANSACTION` statements to a transaction. */
  const dropAll = async (statements: readonly string[]): Promise<void> => {
    for (let from = 0; from < statements.length; from += DROPS_PER_TRANSACTION) {
      await database.transaction(async (tx) => {
        for (const sql of statements.slice(from, from + DROPS_PER_TRANSACTION)) await tx.query(sql);
      });
    }
  };

  /** The one guard: an approved schema without the marker means this is not the test database. */
  const refuseUnlessDedicated = async (purpose: string): Promise<void> => {
    const unmarked = [...(await approvedSchemaState())]
      .filter(([, comment]) => comment !== TEST_MARKER)
      .map(([name]) => name);
    if (unmarked.length > 0) {
      throw new Error(
        `refusing to ${purpose}: approved schema(s) ${unmarked.join(', ')} exist without the test marker; DATABASE_URL must name a dedicated test database`,
      );
    }
  };

  return {
    approvedSchemaState,
    async assertDedicated() {
      await refuseUnlessDedicated('run');
    },
    async setUp() {
      await refuseUnlessDedicated('set up'); // never mark a schema that is not already ours or new
      await database.provisionSchemas();
      for (const { name } of APPROVED_SCHEMAS) {
        // A utility statement takes no bind parameter; the constant marker contains no quote.
        await run(`COMMENT ON SCHEMA "${name}" IS '${TEST_MARKER}'`);
      }
      if (internals !== undefined) {
        // the runner takes the advisory lock, bootstraps the ledger and applies 0001 onwards, each with its row
        await runMigrations({ driver: internals.driver, log: internals.log, mode: 'apply' });
      }
      for (const sql of migrations) await run(sql);
      for (const probe of probeTables) await run(`CREATE TABLE ${probe.name} (${probe.columns})`);
    },
    async tearDown() {
      await refuseUnlessDedicated('tear down'); // before any drop
      const state = await approvedSchemaState();
      const dropTable = (name: string) => `DROP TABLE ${name}`; // its triggers go with it
      const probes = await existingTables([...probeTables].reverse().map((probe) => probe.name));
      await dropAll(probes.map(dropTable));
      const references = await database.transaction((tx) =>
        tx.query<{ child: string; parent: string }>(FOREIGN_KEYS_SQL),
      );
      const declared = await existingTables(tables);
      await dropAll(dropOrder(declared, references.rows).map(dropTable));
      // after the tables whose defaults take a number from it
      await dropAll(
        (await existingTables(BUNDLED_MIGRATION_SEQUENCES)).map((name) => `DROP SEQUENCE ${name}`),
      );
      await dropAll((await existingFunctions(functions)).map((fn) => `DROP FUNCTION ${fn}`));
      await dropAll((await existingTables(['platform.schema_versions'])).map(dropTable));
      // never CASCADE; every schema was checked first
      const schemas = [...state.keys()].filter(isApprovedSchema).sort();
      await dropAll(schemas.map((name) => `DROP SCHEMA "${name}"`));
    },
    async rows<Row extends QueryRow>(sql: string, params: readonly QueryParam[] = []) {
      const result = await database.transaction((tx) => tx.query<Row>(sql, params));
      return [...result.rows];
    },
  };
}

/**
 * The `platform` tables a domain transaction may also write (ADR-0011 T1): the audit, outbox and
 * idempotency rows; processed-event markers live in `platform.idempotency_records` (FIX-EVT-004).
 * The provider-call record of ADR-0019 is not among them: it commits only in transactions of the
 * payments package's own (FIX-COM-006 review A5; ADR-0011 unchanged).
 */
export const T1_PLATFORM_TABLES: readonly string[] = Object.freeze([
  'platform.audit_events',
  'platform.idempotency_records',
  'platform.outbox_events',
]);

/** What one committed transaction wrote: every table with an inserted, updated or deleted tuple. */
export interface TransactionWrites {
  /** Schema-qualified table names in code-point order, for example `identity.users`. */
  readonly tables: readonly string[];
  /** The distinct schemas of `tables`, in code-point order. */
  readonly schemas: readonly string[];
}

/** A `Database` whose transactions record what they wrote (FIX-ID-002 D15). */
export interface RecordingDatabase extends Database {
  /** One entry per transaction that reached its end, in completion order. */
  readonly writes: readonly TransactionWrites[];
  /** Forgets the recorded transactions. */
  clearWrites(): void;
}

/*
 * The backend's not yet reported tuple counts per table, triggers' writes included. Since
 * PostgreSQL 15 the view adds the current transaction's counts to those of earlier transactions on
 * the same connection that the backend has not flushed yet (it flushes only while idle outside a
 * transaction), so the wrapper reads it at the start and at the end of the transaction and keeps the
 * difference. Verified on PostgreSQL 16 and 18.
 */
const TUPLE_COUNTS_SQL = `
  SELECT schemaname AS schema, relname AS name,
    (n_tup_ins + n_tup_upd + n_tup_del)::text AS changed
  FROM pg_catalog.pg_stat_xact_user_tables`;

async function tupleCounts(tx: Transaction): Promise<Map<string, bigint>> {
  const result = await tx.query<{ schema: string; name: string; changed: string }>(
    TUPLE_COUNTS_SQL,
  );
  return new Map(result.rows.map((row) => [`${row.schema}.${row.name}`, BigInt(row.changed)]));
}

function byCodePoint(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/**
 * Wraps a database so every `transaction` records the tables it wrote (ADR-0011 Verification, T1).
 * The wrapper reads `pg_stat_xact_user_tables` on the same transaction before `fn` runs and again
 * after it resolves, before the commit: every table whose inserted, updated or deleted tuples grew,
 * rows written by triggers included. A transaction whose `fn` rejects records
 * nothing (it rolled back). Test-only: a command or consumer integration test runs its unit of work
 * through the wrapper and asserts `assertSingleDomainWrites` on what it recorded. Every other
 * method is the wrapped database's.
 */
export function recordTransactionWrites(database: Database): RecordingDatabase {
  const candidate: unknown = database;
  if (
    typeof candidate !== 'object' ||
    candidate === null ||
    typeof (candidate as { transaction?: unknown }).transaction !== 'function'
  ) {
    throw new TypeError('recordTransactionWrites: database must be a Database');
  }
  const writes: TransactionWrites[] = [];
  const recording: RecordingDatabase = {
    ping: () => database.ping(),
    provisionSchemas: () => database.provisionSchemas(),
    verifySchemas: () => database.verifySchemas(),
    assertSchemas: () => database.assertSchemas(),
    awaitMigrations: (options) => database.awaitMigrations(options),
    close: () => database.close(),
    async transaction<T>(
      fn: (tx: Transaction) => Promise<T>,
      options?: TransactionOptions,
    ): Promise<T> {
      let written: TransactionWrites | undefined;
      const value = await database.transaction(async (tx) => {
        const before = await tupleCounts(tx);
        const result = await fn(tx);
        const after = await tupleCounts(tx);
        const tables = [...after]
          .filter(([table, changed]) => changed > (before.get(table) ?? 0n))
          .map(([table]) => table)
          .sort(byCodePoint);
        const schemas = [...new Set(tables.map((table) => table.split('.')[0] ?? ''))].sort(
          byCodePoint,
        );
        written = Object.freeze({ tables: Object.freeze(tables), schemas: Object.freeze(schemas) });
        return result;
      }, options);
      if (written !== undefined) writes.push(written);
      return value;
    },
    get writes() {
      return Object.freeze([...writes]);
    },
    clearWrites() {
      writes.length = 0;
    },
  };
  return recording;
}

/**
 * Asserts ADR-0011 T1 on recorded transactions: each wrote the tables of at most one domain schema,
 * plus only the `platform` audit, outbox and idempotency tables (`T1_PLATFORM_TABLES`). With `domain`
 * given, the one domain schema written must be that schema. Throws an `Error` naming the schemas and
 * tables at fault; returns nothing.
 */
export function assertSingleDomainWrites(
  recorded: TransactionWrites | readonly TransactionWrites[],
  options: { readonly domain?: string } = {},
): void {
  const list: readonly TransactionWrites[] = Array.isArray(recorded)
    ? (recorded as readonly TransactionWrites[])
    : [recorded as TransactionWrites];
  if (options.domain !== undefined && !isApprovedSchema(options.domain)) {
    throw new TypeError('assertSingleDomainWrites: domain must be an approved schema name');
  }
  list.forEach((writes, index) => {
    const label = `transaction ${String(index + 1)}`;
    const platform = writes.tables.filter((table) => table.startsWith('platform.'));
    const foreignPlatform = platform.filter((table) => !T1_PLATFORM_TABLES.includes(table));
    if (foreignPlatform.length > 0) {
      throw new Error(
        `ADR-0011 T1: ${label} wrote platform tables outside audit, outbox and idempotency: ${foreignPlatform.join(', ')}`,
      );
    }
    const domains = writes.schemas.filter((schema) => schema !== 'platform');
    if (domains.length > 1) {
      throw new Error(
        `ADR-0011 T1: ${label} wrote ${String(domains.length)} domain schemas (${domains.join(', ')}); a transaction writes one at most`,
      );
    }
    const [only] = domains;
    if (options.domain !== undefined && only !== undefined && only !== options.domain) {
      throw new Error(`ADR-0011 T1: ${label} wrote ${only}, not ${options.domain}`);
    }
  });
}
