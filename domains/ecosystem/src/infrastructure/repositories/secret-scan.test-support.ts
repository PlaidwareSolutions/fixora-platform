/**
 * The patterns behind the FIX-ECO-001 AC-3 tests (decision D-16), shared by the static scan of the
 * migration text (`secret-columns.test.ts`) and the live scan of `information_schema`
 * (`schema.integration.test.ts`). Test-only.
 */

/** The names a secret value would hide behind. */
export const SECRET_NAME =
  /(^|_)(secret|secrets|password|passwd|passphrase|token|tokens|credential|credentials|api_key|apikey|private_key|signing_key|hmac|signature|bearer|cipher|ciphertext|encrypted|salt|otp|pin)(_|$)/;

/** Column types that could carry a secret or a payload blob. */
export const BLOB_TYPE = /^(bytea|json|jsonb)\b/;

/**
 * The exact columns of the eleven `ecosystem` tables and their types as the migration writes them
 * (FIX-ECO-001 plan section 4, D-4 to D-14; review D1; FIX-ECO-002 D-5 and D-14 add three). Both AC-3 tests hold the schema equal to
 * this list, so any later column (a secret-like `auth_header` or `shared_key`, a polymorphic
 * `subject_id` or `internal_ref`) fails until it is reviewed and added here on purpose.
 */
export const EXPECTED_COLUMNS: Readonly<Record<string, readonly (readonly [string, string])[]>> = {
  partners: [
    ['id', 'uuid'],
    ['partner_key', 'text'],
    ['display_name', 'text'],
    ['created_at', 'timestamptz'],
  ],
  partner_organizations: [
    ['id', 'uuid'],
    ['partner_id', 'uuid'],
    ['display_name', 'text'],
    ['created_at', 'timestamptz'],
  ],
  integrations: [
    ['id', 'uuid'],
    ['partner_id', 'uuid'],
    ['adapter_key', 'text'],
    ['state', 'text'],
    ['state_changed_at', 'timestamptz'],
    ['version', 'integer'],
    ['created_at', 'timestamptz'],
    ['updated_at', 'timestamptz'],
    // FIX-ECO-002 D-5 (`_ecosystem-application-columns.sql`): the classified last test answer
    ['last_test_outcome', 'text'],
    ['last_tested_at', 'timestamptz'],
  ],
  webhook_endpoints: [
    ['id', 'uuid'],
    ['integration_id', 'uuid'],
    ['url', 'text'],
    ['created_at', 'timestamptz'],
    // FIX-ECO-002 D-14: endpoint retirement
    ['retired_at', 'timestamptz'],
  ],
  integration_credential_refs: [
    ['id', 'uuid'],
    ['integration_id', 'uuid'],
    ['purpose', 'text'],
    ['webhook_endpoint_id', 'uuid'],
    ['variable_name', 'text'],
    ['registered_at', 'timestamptz'],
    ['retired_at', 'timestamptz'],
    ['created_at', 'timestamptz'],
  ],
  partner_entitlements: [
    ['id', 'uuid'],
    ['partner_id', 'uuid'],
    ['entitlement_key', 'text'],
    ['granted_by_user_id', 'uuid'],
    ['grant_reason_code', 'text'],
    ['granted_at', 'timestamptz'],
    ['revoked_by_user_id', 'uuid'],
    ['revoke_reason_code', 'text'],
    ['revoked_at', 'timestamptz'],
    ['version', 'integer'],
    ['created_at', 'timestamptz'],
    ['updated_at', 'timestamptz'],
  ],
  webhook_deliveries: [
    ['id', 'uuid'],
    ['partner_id', 'uuid'],
    ['integration_id', 'uuid'],
    ['webhook_endpoint_id', 'uuid'],
    ['partner_entitlement_id', 'uuid'],
    ['event_type', 'text'],
    ['source_event_id', 'uuid'],
    ['state', 'text'],
    ['state_changed_at', 'timestamptz'],
    ['version', 'integer'],
    ['created_at', 'timestamptz'],
    ['updated_at', 'timestamptz'],
    // FIX-ECO-004 D-7, D-9 (`_ecosystem-deliveries-and-attention.sql`): the attempt counter and its
    // instants, and what the partner body is rebuilt from (no payload is stored)
    ['attempts_made', 'integer'],
    ['last_attempted_at', 'timestamptz'],
    ['next_attempt_at', 'timestamptz'],
    ['subject_integration_id', 'uuid'],
    ['source_occurred_at', 'timestamptz'],
  ],
  external_identifiers: [
    ['id', 'uuid'],
    ['partner_id', 'uuid'],
    ['external_source', 'text'],
    ['external_id', 'text'],
    ['source_version', 'text'],
    ['last_synced_at', 'timestamptz'],
    ['subject_type', 'text'],
    ['partner_organization_id', 'uuid'],
    ['created_at', 'timestamptz'],
    ['updated_at', 'timestamptz'],
  ],
  external_catalog_refs: [
    ['id', 'uuid'],
    ['partner_id', 'uuid'],
    ['external_source', 'text'],
    ['external_id', 'text'],
    ['source_version', 'text'],
    ['last_synced_at', 'timestamptz'],
    ['created_at', 'timestamptz'],
    ['updated_at', 'timestamptz'],
  ],
  sync_checkpoints: [
    ['id', 'uuid'],
    ['integration_id', 'uuid'],
    ['sync_key', 'text'],
    ['cursor_position', 'text'],
    ['synced_at', 'timestamptz'],
    ['created_at', 'timestamptz'],
    ['updated_at', 'timestamptz'],
  ],
  // FIX-ECO-004 D-14: the items needing a person (OD-W10-14 A); closed codes and ids only
  attention_items: [
    ['id', 'uuid'],
    ['kind', 'text'],
    ['partner_id', 'uuid'],
    ['integration_id', 'uuid'],
    ['subject_id', 'uuid'],
    ['reason_code', 'text'],
    ['raised_at', 'timestamptz'],
    ['created_at', 'timestamptz'],
    // FIX-ECO-005 plan D-3: the resolution, written once (an opaque upper-case code, a staff user id)
    ['resolved_at', 'timestamptz'],
    ['resolved_by', 'uuid'],
    ['resolution_code', 'text'],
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
