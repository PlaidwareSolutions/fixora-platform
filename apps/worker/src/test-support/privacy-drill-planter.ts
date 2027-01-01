import { createHash, randomUUID } from 'node:crypto';

import type { SyntheticPerson } from './privacy-drill-search.js';

/**
 * The planter of the privacy drill (FIX-PROD-005 Part 1, plan section 2 and D-2 to D-4): one row per
 * table for one synthetic person, generated from the database's own catalogue. A column whose name
 * says it holds a person's id gets the person's id; a text or JSON column that can hold a sentence
 * gets the marker sentence; a foreign key gets the planted row it points to. The caller says only
 * what differs. A new column is therefore planted without anyone remembering it.
 */

type Value = string | number | boolean | null;
type Rows = <Row extends Record<string, unknown>>(
  sql: string,
  params?: readonly Value[],
) => Promise<Row[]>;

export interface Column {
  readonly table: string;
  readonly name: string;
  readonly type: string;
  readonly required: boolean;
  /** The definitions of the CHECK constraints on this column alone. */
  readonly checks: readonly string[];
  /** The table a foreign key on this column alone points to. */
  readonly references: string | null;
  /** Whether those checks let a text column hold a sentence. */
  readonly admitsSentence: boolean;
  /** Whether they let it hold an e-mail address: a column can refuse a sentence and still hold one. */
  readonly admitsEmail: boolean;
}

/** A column that holds a person's id by its name, wherever it is. */
const PERSON_ID = /(^|_)(user_id|actor_id|by|by_id)$/;
/**
 * The text columns the database would let hold a sentence although only the program writes them: a
 * code, a key, a version, the name of a thing. Every other text column that admits a sentence
 * or an e-mail address is taken to hold a person's words, so a new one is planted until it is named here.
 */
const PROGRAM_TEXT: ReadonlySet<string> = new Set([
  'commerce.customer_payment_profile_references.provider_customer_reference',
  'commerce.disputes.provider_reference',
  'commerce.not_taken_read_holds.provider_reference',
  'commerce.payee_provider_references.provider_payee_reference',
  'commerce.payment_authorizations.provider_reference',
  'commerce.payment_captures.provider_reference',
  'commerce.payments.provider_payment_reference',
  'commerce.payouts.provider_payout_reference',
  'commerce.processing_fees.provider_reference',
  'commerce.provider_event_facts.disputed_reference',
  'commerce.provider_events.provider_event_id',
  'commerce.provider_events.provider_object_reference',
  'commerce.refunds.provider_reference',
  'diagnosis.human_reviews.safety_guidance_id',
  'diagnosis.media_assets.checksum',
  'diagnosis.media_assets.object_key',
  'diagnosis.media_assets.processing_failure_code',
  'ecosystem.external_catalog_refs.external_id',
  'ecosystem.external_catalog_refs.source_version',
  'ecosystem.external_identifiers.external_id',
  'ecosystem.external_identifiers.source_version',
  'ecosystem.partner_organizations.display_name',
  'ecosystem.partners.display_name',
  'ecosystem.sync_checkpoints.cursor_position',
  'engagement.delivery_attempts.provider_reference',
  'engagement.email_send_claims.idempotency_key',
  'engagement.template_versions.body_text',
  'engagement.template_versions.subject_text',
  'fulfillment.fulfillment_decisions.policy_name',
  'growth.audience_definitions.display_name',
  'growth.campaigns.display_name',
  'home.communities.display_name',
  'home.equipment.category_key',
  'home.equipment_categories.system_category_key',
  'home.markets.display_name',
  'home.property_systems.category_key',
  'home.service_regions.display_name',
  'identity.consents.consent_type',
  'identity.consents.policy_or_terms_version',
  'identity.household_members.household_role',
  'identity.household_role_permissions.household_role',
  'identity.terms_acceptances.terms_version',
  'platform.audit_events.action',
  'platform.audit_events.actor_type',
  'platform.audit_events.correlation_id',
  'platform.audit_events.request_id',
  'platform.audit_events.resource_type',
  'platform.business_setting_changes.setting',
  'platform.business_settings.setting',
  'platform.feature_flags.flag',
  'platform.idempotency_records.idempotency_key',
  'platform.idempotency_records.operation',
  'platform.idempotency_records.request_hash',
  'platform.idempotency_records.response_snapshot_or_hash',
  'platform.idempotency_records.result_reference',
  'platform.job_failures.correlation_id',
  'platform.job_failures.entity_id',
  'platform.job_failures.entity_type',
  'platform.job_failures.job_id',
  'platform.job_failures.job_type',
  'platform.job_failures.last_error_code',
  'platform.outbox_events.actor_type',
  'platform.outbox_events.aggregate_type',
  'platform.outbox_events.event_type',
  'platform.outbox_events.last_error',
  'platform.payment_call_answers.provider_reference',
  'platform.payment_provider_calls.provider_reference',
  'platform.payment_provider_calls.settled_event_id',
  'risk.complaint_transitions.from_status',
  'risk.complaint_transitions.to_status',
  'risk.fraud_signals.source_fact_kind',
  'risk.manual_overrides.permission_key',
  'risk.manual_overrides.policy_name',
  'risk.payment_facts.source_event_type',
  'risk.policy_decisions.causation_id',
  'risk.policy_decisions.correlation_id',
  'risk.policy_decisions.request_id',
  'risk.policy_decisions.service_version',
  'risk.policy_decisions.subject_id',
  'risk.policy_definitions.owner',
  'risk.policy_versions.policy_version',
  'risk.retention_holds.subject_id',
  'risk.risk_findings.subject_id',
  'service.completion_evidence.checksum',
  'service.completion_evidence.object_key',
  'supply.background_checks.provider_reference',
  'supply.eligibility_decisions.policy_name',
  'supply.evidence_objects.checksum',
  'supply.evidence_objects.object_key',
]);

const SENTENCE = 'Planted by the privacy drill';

export const holdsPersonId = (column: Column): boolean =>
  PERSON_ID.test(column.name) && (column.type === 'uuid' || column.name.endsWith('_id'));
/** Whether a person's words can be in the column: it is JSON, or it is text that admits a sentence or an e-mail address. */
export const holdsWords = (column: Column): boolean =>
  !holdsPersonId(column) &&
  (column.type === 'jsonb' ||
    (column.type === 'text' &&
      (column.admitsSentence || column.admitsEmail) &&
      !PROGRAM_TEXT.has(`${column.table}.${column.name}`)));

async function passes(
  rows: Rows,
  column: Pick<Column, 'name' | 'type' | 'checks'>,
  value: string,
): Promise<boolean> {
  for (const check of column.checks) {
    const expression = check.replace(/^CHECK /, '').replace(/ NOT VALID$/, '');
    const [row] = await rows<{ ok: boolean | null }>(
      `SELECT ${expression} AS ok FROM (SELECT $1::text::${column.type} AS "${column.name}") t`,
      [value],
    );
    if (row?.ok === false) return false;
  }
  return true;
}

export async function readColumns(rows: Rows): Promise<ReadonlyMap<string, readonly Column[]>> {
  const found = await rows<{
    table: string;
    name: string;
    type: string;
    required: boolean;
    checks: string[] | null;
    references: string | null;
  }>(`
    SELECT n.nspname || '.' || c.relname AS "table", a.attname AS name,
           format_type(a.atttypid, a.atttypmod) AS type,
           a.attnotnull AND NOT a.atthasdef AND a.attidentity = '' AS required,
           (SELECT array_agg(pg_get_constraintdef(k.oid) ORDER BY k.conname) FROM pg_constraint k
             WHERE k.conrelid = c.oid AND k.contype = 'c' AND k.conkey = ARRAY[a.attnum]) AS checks,
           (SELECT f.confrelid::regclass::text FROM pg_constraint f
             WHERE f.conrelid = c.oid AND f.contype = 'f' AND f.conkey = ARRAY[a.attnum]
             ORDER BY f.conname LIMIT 1) AS "references"
      FROM pg_attribute a
      JOIN pg_class c ON c.oid = a.attrelid AND c.relkind IN ('r', 'p')
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = ''
       AND n.nspname <> 'information_schema' AND n.nspname NOT LIKE 'pg\\_%'
     ORDER BY 1, a.attnum`);
  const tables = new Map<string, Column[]>();
  for (const row of found) {
    const columns = tables.get(row.table) ?? [];
    const column = { ...row, checks: row.checks ?? [] };
    columns.push({
      ...column,
      admitsSentence: row.type === 'text' && (await passes(rows, column, SENTENCE)),
      admitsEmail: row.type === 'text' && (await passes(rows, column, 'drill@example.test')),
    });
    tables.set(row.table, columns);
  }
  return tables;
}

/** A uuid that is the same for one person and one name, so planted rows can point at each other. */
export function plantedId(person: SyntheticPerson, name: string): string {
  const hex = createHash('sha256').update(`${person.marker}:${name}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** `diagnostic_case_id` names a row of `diagnosis.diagnostic_cases`, foreign key or not. */
function tableNamedBy(column: string, tables: ReadonlyMap<string, readonly Column[]>) {
  if (!column.endsWith('_id')) return undefined;
  const stem = column.slice(0, -3);
  const plural = stem.endsWith('y') ? `${stem.slice(0, -1)}ies` : `${stem}s`;
  const matches = [...tables.keys()].filter((table) => table.split('.')[1] === plural);
  return matches.length === 1 ? matches[0] : undefined;
}

/** What the program would write in a column with a closed list or a fixed pattern. */
const PROGRAM_VALUES = [
  'drill_code',
  'DRILL_CODE',
  'drill.code',
  'fixora.drill.code',
  'text/plain',
  'drill-code',
  'user',
  'US',
  'TX',
  'US-TX',
  'USD',
  '77406',
  'v1',
  'DrillCommand',
  'America/Chicago',
  'a'.repeat(64),
];

export interface PlantOverride {
  /**
   * Values that differ from the generated ones; `null` leaves the column empty. In a text, `{person}`,
   * `{subject}`, `{email}`, `{street}` and `{marker}` are the person's own, `{id:<table>}` a planted
   * row's id, `{hash}` and `{code}` a text of 64 or 27 characters no other person has.
   */
  readonly set?: Readonly<Record<string, Value>>;
  /** Columns that hold somebody else's id, or no person's words. */
  readonly exempt?: Readonly<Record<string, string>>;
}

function filled(person: SyntheticPerson, value: Value): Value {
  if (typeof value !== 'string') return value;
  const hash = createHash('sha256').update(`drill code ${person.marker}`).digest('hex');
  const own: Readonly<Record<string, string>> = {
    person: person.userId,
    subject: person.subject,
    email: person.email,
    street: person.street,
    marker: person.marker,
    hash,
    code: hash.slice(0, 27),
  };
  return value.replace(
    /\{(?:id:([a-z_.]+)|([a-z]+))\}/g,
    (text: string, table: string | undefined, name: string) =>
      table !== undefined ? plantedId(person, table) : (own[name] ?? text),
  );
}

export function createPlanter(rows: Rows, tables: ReadonlyMap<string, readonly Column[]>) {
  const cache = new Map<string, string>();
  async function programValue(column: Column): Promise<string> {
    const key = `${column.table}.${column.name}`;
    const known = cache.get(key);
    if (known !== undefined) return known;
    const listed = column.checks.flatMap((check) =>
      [...check.matchAll(/'((?:[^']|'')*)'::text/g)].map((m) => m[1] ?? ''),
    );
    for (const candidate of [...listed, ...PROGRAM_VALUES]) {
      if (candidate !== '' && (await passes(rows, column, candidate))) {
        cache.set(key, candidate);
        return candidate;
      }
    }
    throw new Error(
      `${key}: the planter knows no value its CHECK admits; name one in the register`,
    );
  }

  async function generated(
    person: SyntheticPerson,
    column: Column,
    exempt: boolean,
  ): Promise<Value | undefined> {
    if (exempt) {
      if (!column.required) return undefined;
      return column.type === 'jsonb' ? '{}' : plantedId(person, 'somebody else');
    }
    const sentence = `${SENTENCE} ${person.marker}`;
    if (holdsPersonId(column)) return person.userId;
    if (holdsWords(column)) {
      if (column.type !== 'jsonb') return column.admitsSentence ? sentence : person.email;
      const object = JSON.stringify({ planted: sentence });
      return (await passes(rows, column, object))
        ? object
        : JSON.stringify([{ planted: sentence }]);
    }
    if (column.type === 'uuid') {
      const target = column.references ?? tableNamedBy(column.name, tables);
      if (column.name === 'id') return plantedId(person, column.table);
      if (target !== undefined) return column.required ? plantedId(person, target) : undefined;
      return column.required ? randomUUID() : undefined;
    }
    if (!column.required) return undefined;
    if (column.type === 'text') return programValue(column);
    if (column.type.endsWith('[]')) return '{DRILL_CODE}';
    if (column.type === 'boolean') return true;
    if (column.type === 'date') return '2026-01-01';
    if (column.type.startsWith('timestamp')) return '2026-01-01T00:00:00Z';
    return 1;
  }

  /** One row of `table` for `person`; the caller has switched triggers and foreign keys off. */
  return async function plant(
    person: SyntheticPerson,
    table: string,
    override: PlantOverride = {},
  ): Promise<void> {
    const columns = tables.get(table);
    if (columns === undefined) throw new Error(`${table}: no such table`);
    const set = override.set ?? {};
    const exempt = override.exempt ?? {};
    const unknown = [...Object.keys(set), ...Object.keys(exempt)].filter(
      (name) => !columns.some((c) => c.name === name),
    );
    if (unknown.length > 0) throw new Error(`${table}: no column ${unknown.join(', ')}`);
    const names: string[] = [];
    const values: Value[] = [];
    const places: string[] = [];
    for (const column of columns) {
      const value =
        column.name in set
          ? filled(person, set[column.name] ?? null)
          : await generated(person, column, column.name in exempt);
      if (value === undefined || value === null) continue;
      values.push(value);
      names.push(`"${column.name}"`);
      places.push(`$${String(values.length)}::text::${column.type}`);
    }
    await rows(`INSERT INTO ${table} (${names.join(', ')}) VALUES (${places.join(', ')})`, values);
  };
}
