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

import { type Database, handleInternals } from './database.js';
import { runMigrations } from './migrations/runner.js';
import { APPROVED_SCHEMAS, isApprovedSchema } from './schemas.js';
import type { QueryParam } from './transaction/params.js';
import type { QueryRow, Transaction } from './transaction/transaction.js';

/** The marker every database suite writes as the comment of a schema it created. */
export const TEST_MARKER =
  'FIX-DATA-001 integration test schema: created by the platform-database test suite; safe to drop';

const MIGRATION_FILE = /^\d{4}_[a-z0-9-]+\.sql$/;
const QUALIFIED_NAME = /^([a-z][a-z0-9_]*)\.([a-z][a-z0-9_]*)$/;
// A signature: no argument, or argument types such as `(text)` or `(text, uuid)` (FIX-ID-003).
const QUALIFIED_FUNCTION =
  /^([a-z][a-z0-9_]*)\.([a-z][a-z0-9_]*)\((?:[a-z][a-z0-9_ ]*(?:, [a-z][a-z0-9_ ]*)*)?\)$/;

/**
 * The tables the bundled migration set creates, in drop order (a referencing table before the
 * table it references, the newest migration first), for the `tables` of a suite that sets
 * `applyBundledMigrations` (FIX-ID-001 D14). The one list every such suite shares, so a migration
 * that adds a table changes this constant, not each suite; the migration-gate suite holds it equal
 * to the catalogue after the bundled set is applied. The ledger is not listed: `tearDown` drops it.
 */
export const BUNDLED_MIGRATION_TABLES: readonly string[] = Object.freeze([
  // 0095_operations-foundation.sql (FIX-OPS-001), referencing tables before the tables they reference
  'operations.internal_notes',
  'operations.ops_escalations',
  'operations.ops_assignments',
  'operations.manual_actions',
  'operations.slas',
  'operations.runbook_references',
  'operations.ops_cases',
  'operations.ops_queues',
  // 0094_ecosystem-foundation.sql (FIX-ECO-001), referencing tables before the tables they reference
  'ecosystem.aggregate_operations',
  'ecosystem.sync_checkpoints',
  'ecosystem.external_catalog_refs',
  'ecosystem.external_identifiers',
  'ecosystem.webhook_deliveries',
  'ecosystem.partner_entitlements',
  'ecosystem.integration_credential_refs',
  'ecosystem.webhook_endpoints',
  'ecosystem.integrations',
  'ecosystem.partner_organizations',
  'ecosystem.partners',
  // 0093_service-exception-records.sql (FIX-SVC-007), the needs-person record before service.work_orders
  'service.needs_person_records',
  'service.refused_completions',
  // 0092_commerce-provider-event-facts.sql (FIX-COM-004 Part 2)
  'commerce.reconciliation_item_operations',
  'commerce.provider_event_fact_amounts',
  'commerce.provider_event_facts',
  // 0089_engagement-delivery-channels.sql (FIX-ENG-006)
  'engagement.email_send_claims',
  // 0088_home-equipment-fact-records.sql (FIX-SVC-008)
  'home.part_equipment_fact_records',
  // 0082_commerce-consumed-facts.sql (FIX-COM-004)
  'commerce.work_order_service_facts',
  'commerce.payout_claim_holds',
  // 0081_home-warranty-maintenance.sql (FIX-HOME-009), before the tables they reference
  'home.maintenance_records',
  'home.warranties',
  // 0078_risk-claims.sql (FIX-RISK-009); the children before the claims, which reference incidents
  'risk.claim_transitions',
  'risk.claim_evidence',
  'risk.claims',
  // 0075_risk-complaints.sql (FIX-RISK-008); the step rows before the complaints they reference,
  // the complaints before risk.policy_versions
  'risk.complaint_transitions',
  'risk.complaints',
  // 0074_home-service-history.sql (FIX-HOME-008), the link before home.properties
  'home.service_history_outcomes',
  'home.installed_part_projections',
  'home.service_history_findings',
  'home.service_history_entries',
  'home.service_request_links',
  // 0073_identity-contact-addresses.sql (FIX-ID-008)
  'identity.contact_addresses',
  // 0071_commerce-provider-call-intents.sql (FIX-COM-002), before the payments it references
  'commerce.provider_call_intents',
  // 0068_risk-incidents.sql (FIX-RISK-007); references risk.policy_versions
  'risk.incidents',
  // 0067_payment-provider-calls.sql (FIX-COM-006; ADR-0019), the amounts before the calls they reference
  'platform.payment_provider_call_amounts',
  'platform.payment_provider_calls',
  // engagement-events-and-erasure.sql (FIX-ENG-004; 0066)
  'engagement.erasure_intents',
  // service-scope-price.sql (FIX-SVC-006; number allotted at merge), the lines before the prices
  'service.scope_version_price_lines',
  'service.scope_version_prices',
  // 0059_engagement-foundation.sql (FIX-ENG-001), referencing tables before the tables they reference
  'engagement.aggregate_operations',
  'engagement.reviews',
  'engagement.suppressions',
  'engagement.preference_projections',
  'engagement.delivery_attempts',
  'engagement.notifications',
  'engagement.template_versions',
  'engagement.message_templates',
  // 0057_service-rejection-path-and-completion-decision.sql (FIX-SVC-002)
  'service.rejection_path_choices',
  // 0055_commerce-foundation.sql (FIX-COM-001), referencing tables before the tables they reference
  'commerce.aggregate_operations',
  'commerce.customer_payment_profile_references',
  'commerce.reconciliation_items',
  'commerce.provider_events',
  'commerce.payout_adjustments',
  'commerce.payouts',
  'commerce.processing_fees',
  'commerce.payee_amounts',
  'commerce.platform_fees',
  'commerce.payment_captures',
  'commerce.payment_authorizations',
  'commerce.refunds',
  'commerce.disputes',
  'commerce.payments',
  // 0053_service-foundation.sql (FIX-SVC-001), referencing tables before the tables they reference
  'service.aggregate_operations',
  'service.customer_signoffs',
  'service.technician_completions',
  'service.service_outcomes',
  'service.completion_evidence',
  'service.installed_parts',
  'service.work_tasks',
  'service.scope_changes',
  'service.scope_confirmations',
  'service.scope_versions',
  'service.technician_findings',
  'service.work_orders',
  // 0051_identity-export-requests.sql (FIX-ID-006 Part C)
  'identity.export_requests',
  // 0050_identity-deletion-intents.sql (FIX-ID-006 Part B)
  'identity.deletion_intents',
  // 0049_identity-deletion-requests.sql (FIX-ID-006 Part A)
  'identity.deletion_requests',
  // 0046_home-waitlist-deletion-intents.sql (FIX-HOME-007)
  'home.waitlist_deletion_intents',
  // 0045_risk-deletion-decisions.sql and 0044_diagnosis-deletion-intents.sql (FIX-DIAG-008); the
  // intents reference diagnosis.media_assets, the decisions risk.policy_versions
  'risk.deletion_decisions',
  'diagnosis.media_use_blocks',
  'diagnosis.deletion_intents',
  // 0047_fulfillment-calendar-and-reschedules.sql (FIX-FUL-002 Part B), before the tables it references
  'fulfillment.appointment_reschedules',
  // 0042_fulfillment-booking-inputs.sql (FIX-FUL-002), before the table it references
  'fulfillment.request_availability_windows',
  // 0041_fulfillment-foundation.sql (FIX-FUL-001), referencing tables before the tables they reference
  'fulfillment.eta_records',
  'fulfillment.aggregate_operations',
  'fulfillment.technician_operational_locations',
  'fulfillment.fulfillment_decisions',
  'fulfillment.dispatch_attempts',
  'fulfillment.appointments',
  'fulfillment.assignments',
  'fulfillment.job_offers',
  'fulfillment.match_candidates',
  'fulfillment.service_requests',
  // 0030_identity-organization-membership.sql (FIX-ID-007); both reference identity.users only
  'identity.organization_invitations',
  'identity.organization_memberships',
  // 0033_supply-events-eligibility.sql (FIX-SUP-004); eligibility_decisions references supply.technicians
  'supply.eligibility_decisions',
  'supply.eligibility_recalculation_requests',
  // 0038_supply-contractor-agreement-acceptances.sql (FIX-CON-002); references supply.contractors
  'supply.contractor_agreement_acceptances',
  // 0031_supply-manual-confirmations.sql (FIX-SUP-002); references supply.technicians
  'supply.manual_confirmations',
  // 0029_supply-foundation.sql (FIX-SUP-001), referencing tables before the tables they reference
  'supply.aggregate_operations',
  'supply.evidence_objects',
  'supply.insurance_policies',
  'supply.licenses',
  'supply.credentials',
  'supply.service_zones',
  'supply.training_records',
  'supply.background_checks',
  'supply.availability',
  'supply.minimum_tickets',
  'supply.job_preferences',
  'supply.equipment_expertise',
  'supply.technician_skills',
  'supply.service_profiles',
  'supply.technicians',
  'supply.contractors',
  'supply.skills',
  'supply.trades',
  // 0036_risk-manual-overrides.sql (FIX-RISK-012); references risk.eligibility_blocks
  'risk.manual_overrides',
  // 0034_risk-eligibility-blocks.sql (FIX-RISK-010)
  'risk.eligibility_blocks',
  // 0026_risk-findings.sql (FIX-RISK-006)
  'risk.risk_findings',
  // 0023_diagnosis-application.sql (FIX-DIAG-002)
  'diagnosis.safety_checks',
  'diagnosis.case_openings',
  // 0021_diagnosis-foundation.sql (FIX-DIAG-001), newest first, referencing tables before the tables they reference
  'diagnosis.estimate_versions',
  'diagnosis.estimates',
  'diagnosis.preliminary_scopes',
  'diagnosis.recommendations',
  'diagnosis.human_reviews',
  'diagnosis.safety_findings',
  'diagnosis.ai_hypotheses',
  'diagnosis.ai_analyses',
  'diagnosis.transcripts',
  'diagnosis.media_assets',
  'diagnosis.intake_answers',
  'diagnosis.case_operations',
  'diagnosis.diagnostic_cases',
  'diagnosis.rule_versions',
  'diagnosis.prompt_versions',
  'diagnosis.model_versions',
  // 0017_home-geography.sql (FIX-HOME-006); home.markets follows home.properties, which references it
  'home.waitlist_entries',
  'home.communities',
  'home.service_region_coverage_versions',
  'home.service_region_postal_codes',
  'home.service_regions',
  // 0014_home-fact-lifecycle.sql (FIX-HOME-003)
  'home.fact_disputes',
  // 0011_platform-retention.sql (FIX-DATA-007)
  'platform.scheduled_jobs',
  // 0010_risk-policy-foundation.sql (FIX-RISK-001)
  'risk.retention_holds',
  'risk.policy_decisions',
  'risk.policy_conditions',
  'risk.policy_versions',
  'risk.policy_definitions',
  // 0008_home-foundation.sql (FIX-HOME-001)
  'home.equipment_identifiers',
  'home.facts',
  'home.fact_provenance',
  'home.equipment',
  'home.property_systems',
  'home.equipment_categories',
  'home.system_categories',
  'home.property_addresses',
  'home.properties',
  // 0017_home-geography.sql (FIX-HOME-006), after the properties that reference it
  'home.markets',
  // 0019_identity-authorization-matrix.sql (FIX-ID-005), before the permissions and household roles it references
  'identity.household_role_permissions',
  // 0006_identity-foundation.sql (FIX-ID-001)
  'identity.role_assignments',
  'identity.role_permissions',
  'identity.permissions',
  'identity.roles',
  'identity.terms_acceptances',
  'identity.consents',
  'identity.consent_types',
  'identity.property_access_grants',
  'identity.household_invitations',
  'identity.household_members',
  'identity.household_roles',
  'identity.households',
  'identity.communication_preferences',
  'identity.auth_identity_references',
  'identity.user_profiles',
  'identity.users',
  // 0005 (FIX-EVT-003), 0004 (FIX-EVT-004), 0003 (FIX-EVT-002), 0002 (FIX-SEC-003)
  'platform.job_failures',
  'platform.idempotency_records',
  'platform.outbox_events',
  'platform.audit_events',
]);

/** The functions the bundled migration set creates, dropped after the tables (FIX-ID-001 D14). */
export const BUNDLED_MIGRATION_FUNCTIONS: readonly string[] = Object.freeze([
  // 0095_operations-foundation.sql (FIX-OPS-001)
  'operations.runbook_references_guard()',
  'operations.manual_actions_guard()',
  'operations.ops_assignments_guard()',
  'operations.ops_cases_guard()',
  'operations.reject_delete()',
  'operations.reject_append_only_change()',
  // 0094_ecosystem-foundation.sql (FIX-ECO-001)
  'ecosystem.sync_checkpoints_guard()',
  'ecosystem.external_catalog_refs_guard()',
  'ecosystem.external_identifiers_guard()',
  'ecosystem.webhook_deliveries_guard()',
  'ecosystem.partner_entitlements_guard()',
  'ecosystem.integration_credential_refs_guard()',
  'ecosystem.integrations_guard()',
  'ecosystem.reject_delete()',
  'ecosystem.reject_append_only_change()',
  // 0090_supply-reference-retirement.sql (FIX-SUP-007)
  'supply.trades_reference_guard()',
  'supply.skills_reference_guard()',
  'supply.reference_reject_delete()',
  // 0082_commerce-consumed-facts.sql (FIX-COM-004)
  'commerce.payout_claim_holds_guard()',
  // 0078_risk-claims.sql (FIX-RISK-009)
  'risk.guard_claim_insert()',
  'risk.guard_claim_update()',
  'risk.guard_claim_transition_insert()',
  'risk.guard_claim_evidence_insert()',
  // 0075_risk-complaints.sql (FIX-RISK-008)
  'risk.guard_complaint_insert()',
  'risk.guard_complaint_update()',
  'risk.guard_complaint_transition_insert()',
  // 0073_identity-contact-addresses.sql (FIX-ID-008)
  'identity.contact_addresses_guard()',
  // 0071_commerce-provider-call-intents.sql (FIX-COM-002)
  'commerce.provider_call_intents_guard()',
  // 0068_risk-incidents.sql (FIX-RISK-007)
  'risk.guard_incident_insert()',
  // engagement-events-and-erasure.sql (FIX-ENG-004; 0066)
  'engagement.reject_delete_unless_erased()',
  'engagement.is_erasable_user(uuid)',
  'engagement.erasure_intents_insert_guard()',
  'engagement.erasure_intents_guard()',
  'engagement.notifications_stale_guard()',
  'engagement.notifications_withheld_guard()',
  // service-scope-price.sql (FIX-SVC-006; number allotted at merge)
  'service.scope_version_prices_sum_check()',
  'service.scope_version_prices_version_open()',
  // engagement-notification-read.sql (FIX-ENG-002; number allotted at merge)
  'engagement.notifications_read_guard()',
  // 0060 (FIX-DIAG-010)
  'diagnosis.recommendations_trade_guard()',
  // 0059 (FIX-ENG-001)
  'engagement.reviews_guard()',
  'engagement.preference_projections_guard()',
  'engagement.delivery_attempts_guard()',
  'engagement.notifications_guard()',
  'engagement.message_templates_guard()',
  'engagement.reject_delete()',
  'engagement.reject_append_only_change()',
  // 0057_service-rejection-path-and-completion-decision.sql (FIX-SVC-002)
  'service.rejection_path_choices_guard()',
  // 0055 (FIX-COM-001)
  'commerce.reconciliation_items_guard()',
  'commerce.payouts_guard()',
  'commerce.disputes_guard()',
  'commerce.refunds_guard()',
  'commerce.payments_guard()',
  'commerce.reject_delete()',
  'commerce.reject_append_only_change()',
  // 0053 (FIX-SVC-001)
  'service.completion_evidence_guard()',
  'service.scope_changes_guard()',
  'service.work_orders_guard()',
  'service.reject_delete()',
  'service.reject_append_only_change()',
  // 0051 (FIX-ID-006 Part C)
  'identity.export_requests_guard()',
  // 0050 (FIX-ID-006 Part B)
  'identity.deletion_intents_guard()',
  // 0049 (FIX-ID-006 Part A)
  'identity.deletion_requests_guard()',
  // 0046 (FIX-HOME-007)
  'home.waitlist_deletion_intents_guard()',
  // 0044 and 0045 (FIX-DIAG-008)
  'diagnosis.deletion_intents_guard()',
  'risk.deletion_decisions_guard()',
  'fulfillment.appointments_guard()',
  'fulfillment.match_candidates_guard()',
  'fulfillment.reject_delete()',
  'fulfillment.assignments_guard()',
  'fulfillment.job_offers_guard()',
  'fulfillment.service_requests_guard()',
  'fulfillment.reject_append_only_change()',
  'identity.organization_memberships_end_guard()',
  'identity.role_assignments_admin_last_guard()',
  'identity.role_assignments_organization_guard()',
  'identity.organization_invitations_reject_delete()',
  'identity.organization_invitations_status_guard()',
  'supply.evidence_objects_guard()',
  'supply.credentials_guard()',
  'supply.reject_update()',
  'supply.reject_append_only_change()', // 0038 (FIX-CON-002)
  'risk.guard_eligibility_block_insert()',
  'risk.guard_eligibility_block_update()',
  'risk.guard_risk_finding_update()',
  'diagnosis.media_assets_guard()',
  'diagnosis.reject_delete()',
  'diagnosis.reject_update()',
  'home.fact_disputes_status_check()',
  'home.facts_superseded_successor_check()',
  'home.properties_guard()',
  'risk.guard_retention_hold_transition()',
  'risk.guard_policy_version_transition()',
  'risk.guard_exclusive_active()',
  'risk.guard_retention_hold_update()',
  'risk.reject_append_only_change()',
  'risk.guard_policy_definition_update()',
  'risk.guard_policy_condition_write()',
  'risk.guard_policy_version_update()',
  'risk.reject_delete()',
  'identity.marketing_withdrawal_disable()',
  'identity.marketing_consent_guard()',
  'identity.is_marketing_topic(text)',
  'identity.household_members_transition_guard()',
  'identity.household_owner_check()',
  'identity.lifecycle_end_guard()',
  'identity.household_invitations_status_guard()',
  'identity.users_status_guard()',
  'home.facts_guard()',
  'home.reject_append_only_change()',
  'identity.reject_append_only_change()',
  'platform.outbox_events_event_immutable()',
  'platform.audit_events_append_only()',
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

  const present = async (sql: string, name: string): Promise<boolean> => {
    const result = await database.transaction((tx) => tx.query<{ present: boolean }>(sql, [name]));
    return result.rows[0]?.present === true;
  };
  const tableExists = (name: string) =>
    present('SELECT to_regclass($1) IS NOT NULL AS present', name);
  const functionExists = (signature: string) =>
    present('SELECT to_regprocedure($1) IS NOT NULL AS present', signature);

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
      for (const probe of [...probeTables].reverse()) {
        if (await tableExists(probe.name)) {
          await run(`DROP TABLE ${probe.name}`);
        }
      }
      for (const table of tables) {
        if (await tableExists(table)) {
          await run(`DROP TABLE ${table}`); // its triggers go with it
        }
      }
      for (const fn of functions) {
        if (await functionExists(fn)) {
          await run(`DROP FUNCTION ${fn}`);
        }
      }
      if (await tableExists('platform.schema_versions')) {
        await run('DROP TABLE platform.schema_versions');
      }
      for (const name of [...state.keys()].filter(isApprovedSchema).sort()) {
        await run(`DROP SCHEMA "${name}"`); // never CASCADE; every schema was checked first
      }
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
    async transaction<T>(fn: (tx: Transaction) => Promise<T>): Promise<T> {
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
      });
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
