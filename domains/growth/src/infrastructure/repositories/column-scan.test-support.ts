/**
 * The patterns behind the FIX-GROW-001 D-16 tests, shared by the static scan of the migration text
 * (`forbidden-columns.test.ts`) and the live scan of `information_schema`
 * (`schema.integration.test.ts`). Test-only.
 */

/**
 * The names a contact address, a consent or preference record (FD-14 statement 1), money
 * (OD-W9-08 A), message content (invariant 1; OD-W9-20 A), a score (OD-W9-26 A), an offer or an
 * experiment (OD-W9-08, OD-W9-11) would hide behind.
 */
export const FORBIDDEN_NAME =
  /(^|_)(email|phone|sms|address|contact|consent|consents|preference|preferences|opt_in|amount|price|discount|credit|fee|currency|minor|revenue|cost|score|rank|rating|content|body|subject|payload|message|template|text|offer|promotion|experiment|variant)(_|$)/;

/**
 * The one column allowed past `FORBIDDEN_NAME`: the instant of the live consent read (invariant 2;
 * D-11). It holds a time, never a consent record.
 */
export const ALLOWED_NAMES: ReadonlySet<string> = new Set([
  'campaign_recipients.consent_checked_at',
]);

/** Column types that could carry money, a score, a free-form document or a blob. */
export const FORBIDDEN_TYPE = /^(numeric|money|bigint|real|double precision|json|jsonb|bytea)\b/;

/**
 * The exact columns of the thirteen `growth` tables and their types as the migrations write them
 * (FIX-GROW-001 plan section 3, D-5 to D-14; the FIX-ECO-001 review D1 pin). Both tests hold the
 * schema equal to this list, so any later column (an amount, a contact address, a score, a
 * polymorphic reference) fails until it is reviewed and added here on purpose.
 */
export const EXPECTED_COLUMNS: Readonly<Record<string, readonly (readonly [string, string])[]>> = {
  audience_definitions: [
    ['id', 'uuid'],
    ['display_name', 'text'],
    ['created_at', 'timestamptz'],
    // FIX-GROW-002 D-4 (the `_growth-campaign-approval.sql` expand migration)
    ['created_by_user_id', 'uuid'],
  ],
  segments: [
    ['id', 'uuid'],
    ['audience_definition_id', 'uuid'],
    ['attribute', 'text'],
    ['attribute_value', 'text'],
    ['created_at', 'timestamptz'],
    ['created_by_user_id', 'uuid'],
  ],
  campaigns: [
    ['id', 'uuid'],
    ['campaign_type', 'text'],
    ['display_name', 'text'],
    ['state', 'text'],
    ['state_changed_at', 'timestamptz'],
    ['version', 'integer'],
    ['created_at', 'timestamptz'],
    ['updated_at', 'timestamptz'],
    // FIX-GROW-002 D-4, D-5
    ['created_by_user_id', 'uuid'],
    ['validated_version_id', 'uuid'],
    ['validated_by_user_id', 'uuid'],
    ['validated_at', 'timestamptz'],
    ['approved_version_id', 'uuid'],
    ['approved_by_user_id', 'uuid'],
    ['approved_at', 'timestamptz'],
  ],
  campaign_versions: [
    ['id', 'uuid'],
    ['campaign_id', 'uuid'],
    ['version_number', 'integer'],
    ['audience_definition_id', 'uuid'],
    ['created_at', 'timestamptz'],
    ['updated_at', 'timestamptz'],
    ['created_by_user_id', 'uuid'],
  ],
  campaign_triggers: [
    ['id', 'uuid'],
    ['campaign_version_id', 'uuid'],
    ['trigger_type', 'text'],
    ['created_at', 'timestamptz'],
  ],
  eligibility_rules: [
    ['id', 'uuid'],
    ['campaign_version_id', 'uuid'],
    ['rule_code', 'text'],
    ['created_at', 'timestamptz'],
  ],
  suppression_rules: [
    ['id', 'uuid'],
    ['campaign_version_id', 'uuid'],
    ['rule_code', 'text'],
    ['created_at', 'timestamptz'],
  ],
  campaign_runs: [
    ['id', 'uuid'],
    ['campaign_id', 'uuid'],
    ['campaign_version_id', 'uuid'],
    ['scheduled_for', 'timestamptz'],
    ['started_at', 'timestamptz'],
    ['ended_at', 'timestamptz'],
    ['version', 'integer'],
    ['created_at', 'timestamptz'],
    ['updated_at', 'timestamptz'],
  ],
  campaign_recipients: [
    ['id', 'uuid'],
    ['campaign_run_id', 'uuid'],
    ['recipient_user_id', 'uuid'],
    ['property_id', 'uuid'],
    ['state', 'text'],
    ['state_changed_at', 'timestamptz'],
    ['reason_code', 'text'],
    ['consent_checked_at', 'timestamptz'],
    ['created_at', 'timestamptz'],
    ['updated_at', 'timestamptz'],
  ],
  attributions: [
    ['id', 'uuid'],
    ['campaign_recipient_id', 'uuid'],
    ['source_event_id', 'uuid'],
    ['source_event_type', 'text'],
    ['occurred_at', 'timestamptz'],
    ['created_at', 'timestamptz'],
  ],
  lifecycle_states: [
    ['id', 'uuid'],
    ['user_id', 'uuid'],
    ['state', 'text'],
    ['state_changed_at', 'timestamptz'],
    ['created_at', 'timestamptz'],
    ['updated_at', 'timestamptz'],
  ],
  // FIX-GROW-004 D-7 (the `_growth-events-and-erasure.sql` expand migration): the erasure tombstones
  erasure_intents: [
    ['id', 'uuid'],
    ['user_id', 'uuid'],
    ['account_intent_id', 'uuid'],
    ['generation', 'integer'],
    ['phase', 'text'],
    ['requested_at', 'timestamptz'],
    ['erasable_from', 'timestamptz'],
    ['decided_at', 'timestamptz'],
    ['deleted_at', 'timestamptz'],
    ['version', 'integer'],
    ['created_at', 'timestamptz'],
    ['updated_at', 'timestamptz'],
  ],
  aggregate_operations: [
    ['aggregate_type', 'text'],
    ['aggregate_id', 'uuid'],
    ['operation_id', 'uuid'],
    ['command', 'text'],
    ['recorded_at', 'timestamptz'],
  ],
};

/** The `information_schema.columns.data_type` spelling of a migration type. */
export const INFORMATION_SCHEMA_TYPE: Readonly<Record<string, string>> = {
  uuid: 'uuid',
  text: 'text',
  integer: 'integer',
  timestamptz: 'timestamp with time zone',
};

/** `table.column type` lines, sorted, for one comparison of the whole schema. */
export function columnLines(entries: readonly (readonly [string, string, string])[]): string[] {
  return entries.map(([table, column, type]) => `${table}.${column} ${type}`).sort();
}

export const EXPECTED_COLUMN_LINES: readonly string[] = columnLines(
  Object.entries(EXPECTED_COLUMNS).flatMap(([table, columns]) =>
    columns.map(([column, type]) => [table, column, type] as const),
  ),
);
