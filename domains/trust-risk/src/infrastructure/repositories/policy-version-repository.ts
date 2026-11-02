import {
  type JsonValue,
  type QueryRow,
  type Transaction,
  MAX_VERSION,
  jsonParam,
  versionedUpdate,
} from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { isRecord } from '@fixora/shared-types';

import {
  type ConditionValue,
  type NewPolicyVersionDraft,
  type PolicyConditions,
  type PolicyVersionAggregate,
  type PolicyVersionState,
  effectiveWindow,
  isConditionValue,
  isPolicyVersionState,
  parsePolicyVersionLabel,
  policyConditions,
} from '../../domain/aggregates/policy-version.js';
import type {
  ExpectedPolicyVersion,
  PolicyVersionChanges,
  PolicyVersionRepository,
} from '../../domain/aggregates/policy-version-repository.js';
import { POLICY_SCOPE_CONFLICT, RISK_WRITE_REJECTED } from '../../domain/errors/risk-errors.js';
import { isPolicyName } from '../../domain/value-objects/identifiers.js';
import { PolicyScope } from '../../domain/value-objects/policy-scope.js';
import {
  type RiskRepositoryOptions,
  actorColumns,
  assertDate,
  assertOptionalDate,
  assertTransaction,
  assertUuid,
  isExclusiveActivationConflict,
  onlyRow,
  rejectedWrite,
  storedActor,
  systemActorsOf,
  translateWriteFailure,
  write,
} from './sql.js';

/**
 * The Policy version repository (FIX-RISK-001, decisions D3 to D7 and D11) over
 * `risk.policy_versions` and its values in `risk.policy_conditions`. See `PolicyVersionRepository`.
 * The number is allocated from the definition's counter in the creating transaction (D5), so
 * concurrent creates for one policy serialise on the definition row and every scope shares one
 * sequence; a rolled-back create rolls the counter back too. Values are written with one statement
 * from a JSON object (`jsonb_each`), stored as themselves, a governed placeholder included, and
 * read back unchanged. Every written actor is checked against the system-actor registry the
 * repository was built with (ADR-0012 R3 to R5). Nothing here deletes a row; the `risk` triggers
 * refuse it anyway.
 */

interface VersionRow extends QueryRow {
  readonly id: string;
  readonly policy_definition_id: string;
  readonly policy_name: string;
  readonly version_number: number;
  readonly policy_version: string;
  readonly scope_country: string | null;
  readonly scope_state: string | null;
  readonly scope_market_id: string | null;
  readonly scope_service_region_id: string | null;
  readonly state: string;
  readonly effective_from: Date | null;
  readonly effective_to: Date | null;
  readonly created_by_actor_type: string;
  readonly created_by_actor_id: string;
  readonly approved_by_actor_type: string | null;
  readonly approved_by_actor_id: string | null;
  readonly approved_at: Date | null;
  readonly state_changed_at: Date;
  readonly activated_at: Date | null;
  readonly retired_at: Date | null;
  readonly version: number;
  readonly created_at: Date;
  readonly updated_at: Date;
}

interface ConditionRow extends QueryRow {
  readonly policy_version_id: string;
  readonly parameter_name: string;
  readonly value: unknown;
}

const VERSION_COLUMNS = [
  'id',
  'policy_definition_id',
  'version_number',
  'policy_version',
  'scope_country',
  'scope_state',
  'scope_market_id',
  'scope_service_region_id',
  'state',
  'effective_from',
  'effective_to',
  'created_by_actor_type',
  'created_by_actor_id',
  'approved_by_actor_type',
  'approved_by_actor_id',
  'approved_at',
  'state_changed_at',
  'activated_at',
  'retired_at',
  'version',
  'created_at',
  'updated_at',
]
  .map((column) => `v.${column}`)
  .join(', ');

const SELECT_VERSIONS = `SELECT ${VERSION_COLUMNS}, d.name AS policy_name FROM risk.policy_versions AS v JOIN risk.policy_definitions AS d ON d.id = v.policy_definition_id`;

export const ALLOCATE_VERSION_NUMBER_SQL =
  'UPDATE risk.policy_definitions SET last_version_number = last_version_number + 1, updated_at = now() WHERE id = $1 RETURNING last_version_number';
export const INSERT_VERSION_SQL =
  'INSERT INTO risk.policy_versions (id, policy_definition_id, version_number, scope_country, scope_state, scope_market_id, scope_service_region_id, effective_from, effective_to, created_by_actor_type, created_by_actor_id) VALUES (COALESCE($1::uuid, gen_random_uuid()), $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id';
export const INSERT_CONDITIONS_SQL =
  'INSERT INTO risk.policy_conditions (policy_version_id, parameter_name, value) SELECT $1::uuid, c.key, c.value FROM jsonb_each($2::jsonb) AS c';
export const UPSERT_CONDITIONS_SQL =
  'INSERT INTO risk.policy_conditions (policy_version_id, parameter_name, value) SELECT $1::uuid, c.key, c.value FROM jsonb_each($2::jsonb) AS c WHERE true ON CONFLICT (policy_version_id, parameter_name) DO UPDATE SET value = EXCLUDED.value, updated_at = now()';
/** Only a DRAFT is touched: an edit of a version that has left DRAFT applies to no row. */
export const TOUCH_VERSION_SQL =
  "UPDATE risk.policy_versions SET updated_at = now(), version = version + 1 WHERE id = $1 AND version = $2 AND state = 'DRAFT' RETURNING version";
export const SAVE_VERSION_SQL =
  'UPDATE risk.policy_versions SET state = $3, effective_from = $4, effective_to = $5, approved_by_actor_type = $6, approved_by_actor_id = $7, approved_at = $8, state_changed_at = $9, activated_at = $10, retired_at = $11, updated_at = now(), version = version + 1 WHERE id = $1 AND version = $2 RETURNING version';
export const SELECT_VERSION_SQL = `${SELECT_VERSIONS} WHERE v.id = $1`;
export const SELECT_VERSION_BY_LABEL_SQL = `${SELECT_VERSIONS} WHERE d.name = $1 AND v.version_number = $2`;
export const SELECT_VERSIONS_BY_POLICY_AND_STATE_SQL = `${SELECT_VERSIONS} WHERE v.policy_definition_id = $1 AND v.state = ANY($2::text[]) ORDER BY v.version_number`;
export const SELECT_VERSION_VERSION_SQL = 'SELECT version FROM risk.policy_versions WHERE id = $1';
/** FIX-RISK-003 D9: the statement shape the architecture rule `ARCH_POLICY_BACKDOOR_WRITE` spares. */
export const SERIALISE_LIFECYCLE_SQL =
  'UPDATE risk.policy_definitions SET activation_guard = activation_guard + 1 WHERE id = $1';
export const SELECT_CONDITIONS_SQL =
  'SELECT policy_version_id, parameter_name, value FROM risk.policy_conditions WHERE policy_version_id = ANY($1::uuid[]) ORDER BY policy_version_id, parameter_name';

/** A stored value, unchanged: the placeholder stays itself and is never replaced (13.6). */
function storedCondition(value: unknown): ConditionValue {
  if (!isConditionValue(value)) {
    throw new Error('a risk.policy_conditions row holds a value outside the condition kinds');
  }
  if (Array.isArray(value)) return Object.freeze([...(value as readonly string[])]);
  return typeof value === 'object' ? Object.freeze(value) : value;
}

function conditionsByVersion(rows: readonly ConditionRow[]): Map<string, PolicyConditions> {
  const grouped = new Map<string, Record<string, ConditionValue>>();
  for (const row of rows) {
    const values = grouped.get(row.policy_version_id) ?? {};
    values[row.parameter_name] = storedCondition(row.value);
    grouped.set(row.policy_version_id, values);
  }
  return new Map([...grouped].map(([id, values]) => [id, Object.freeze(values)]));
}

function toVersion(row: VersionRow, conditions: PolicyConditions): PolicyVersionAggregate {
  if (!isPolicyVersionState(row.state)) {
    throw new Error('a risk.policy_versions row holds a state outside ADR-0010 PE-12');
  }
  const approvedBy =
    row.approved_by_actor_type === null || row.approved_by_actor_id === null
      ? null
      : storedActor(row.approved_by_actor_type, row.approved_by_actor_id);
  return Object.freeze({
    id: row.id,
    policyDefinitionId: row.policy_definition_id,
    policyName: row.policy_name,
    versionNumber: row.version_number,
    label: row.policy_version,
    scope: PolicyScope.create({
      geography: {
        country: row.scope_country,
        state: row.scope_state,
        market: row.scope_market_id,
        serviceRegion: row.scope_service_region_id,
      },
    }),
    state: row.state,
    effectiveFrom: row.effective_from,
    effectiveTo: row.effective_to,
    conditions,
    createdBy: storedActor(row.created_by_actor_type, row.created_by_actor_id),
    approvedBy,
    approvedAt: row.approved_at,
    stateChangedAt: row.state_changed_at,
    activatedAt: row.activated_at,
    retiredAt: row.retired_at,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}

async function withConditions(
  tx: Transaction,
  rows: readonly VersionRow[],
): Promise<readonly PolicyVersionAggregate[]> {
  if (rows.length === 0) return Object.freeze([]);
  const conditionRows = await tx.query<ConditionRow>(SELECT_CONDITIONS_SQL, [
    rows.map((row) => row.id),
  ]);
  const byVersion = conditionsByVersion(conditionRows.rows);
  return Object.freeze(
    rows.map((row) => toVersion(row, byVersion.get(row.id) ?? Object.freeze({}))),
  );
}

async function loadVersion(
  tx: Transaction,
  id: string,
): Promise<PolicyVersionAggregate | undefined> {
  const rows = (await tx.query<VersionRow>(SELECT_VERSION_SQL, [id])).rows;
  return (await withConditions(tx, rows))[0];
}

async function reload(tx: Transaction, id: string, operation: string) {
  const version = await loadVersion(tx, id);
  if (version === undefined) throw new Error(`${operation}: the written version is not readable`);
  return version;
}

function assertExpected(value: unknown, operation: string): ExpectedPolicyVersion {
  if (
    !isRecord(value) ||
    typeof value.version !== 'number' ||
    !Number.isInteger(value.version) ||
    value.version < 1 ||
    value.version > MAX_VERSION
  ) {
    throw new TypeError(
      `${operation}: the expected version must carry a uuid id and an integer version from 1 to ${String(MAX_VERSION)}`,
    );
  }
  return { id: assertUuid(value.id, operation, 'id'), version: value.version };
}

/**
 * Applies one versioned update of a version row and returns nothing: a stale `version` is the
 * platform `VERSION_CONFLICT`; an unknown id is `RISK_WRITE_REJECTED` (rows are never deleted, so
 * only an id that was never stored is unknown; the not-found codes are FIX-RISK-003's); a refusal
 * by a `risk` guard is `RISK_WRITE_REJECTED` with its cause. A row at the expected version that the
 * statement's own condition excluded is `notApplied`'s error, when the statement has one.
 */
async function updateVersionRow(
  tx: Transaction,
  sql: string,
  params: readonly (string | number | Date | null)[],
  id: string,
  operation: string,
  notApplied?: () => Error,
): Promise<void> {
  let outcome;
  try {
    outcome = await versionedUpdate(tx, {
      update: { sql, params },
      current: { sql: SELECT_VERSION_VERSION_SQL, params: [id] },
    });
  } catch (error) {
    throw translateWriteFailure(error);
  }
  if (outcome.outcome === 'updated') return;
  if (outcome.outcome === 'not-found') throw new AppError(RISK_WRITE_REJECTED);
  if (notApplied !== undefined) throw notApplied();
  throw new Error(
    `${operation}: the update has no condition besides the version, yet did not apply`,
  );
}

/**
 * FIX-RISK-003 D9: the exclusive-activation refusal becomes `POLICY_SCOPE_CONFLICT`, the database
 * error kept on `cause` so its constraint name stays readable; the refusal names no version, so
 * `details.versions` is absent. Anything else is returned unchanged.
 */
function scopeConflictOf(error: unknown): unknown {
  if (!isExclusiveActivationConflict(error)) return error;
  const cause =
    error instanceof AppError && error.code === RISK_WRITE_REJECTED.code ? error.cause : error;
  return new AppError(POLICY_SCOPE_CONFLICT, { details: { rule: 'exclusive-scope' }, cause });
}

function conditionsParam(conditions: PolicyConditions) {
  return jsonParam(conditions as unknown as JsonValue);
}

/** A Policy version repository whose actors are checked against `options.systemActors`. */
export function createPolicyVersionRepository(
  options?: RiskRepositoryOptions,
): PolicyVersionRepository {
  const registry = systemActorsOf(options);
  return Object.freeze({
    async createDraft(
      tx: Transaction,
      input: NewPolicyVersionDraft,
    ): Promise<PolicyVersionAggregate> {
      const operation = 'createDraft';
      assertTransaction(tx, operation);
      if (!isRecord(input)) throw new TypeError(`${operation}: input must be an object`);
      const scope = PolicyScope.create(input.scope);
      const id = input.id === undefined ? null : assertUuid(input.id, operation, 'input.id');
      const definitionId = assertUuid(
        input.policyDefinitionId,
        operation,
        'input.policyDefinitionId',
      );
      const conditions = policyConditions(input.conditions);
      const window = effectiveWindow(input.effectiveFrom, input.effectiveTo);
      const [actorType, actorId] = actorColumns(
        input.createdBy,
        operation,
        'input.createdBy',
        registry,
      );

      const allocated = (
        await write<{ last_version_number: number }>(tx, ALLOCATE_VERSION_NUMBER_SQL, [
          definitionId,
        ])
      ).rows[0];
      // no definition row: the version would name an unknown policy
      if (allocated === undefined) throw new AppError(RISK_WRITE_REJECTED);
      const { geography } = scope;
      const inserted = onlyRow(
        await write<{ id: string }>(tx, INSERT_VERSION_SQL, [
          id,
          definitionId,
          allocated.last_version_number,
          geography.country ?? null,
          geography.state ?? null,
          geography.market ?? null,
          geography.serviceRegion ?? null,
          window.effectiveFrom,
          window.effectiveTo,
          actorType,
          actorId,
        ]),
        operation,
      );
      if (Object.keys(conditions).length > 0) {
        await write(tx, INSERT_CONDITIONS_SQL, [inserted.id, conditionsParam(conditions)]);
      }
      return reload(tx, inserted.id, operation);
    },

    async replaceDraftConditions(
      tx: Transaction,
      expected: ExpectedPolicyVersion,
      conditions: PolicyConditions,
    ): Promise<PolicyVersionAggregate> {
      const operation = 'replaceDraftConditions';
      assertTransaction(tx, operation);
      const { id, version } = assertExpected(expected, operation);
      const values = policyConditions(conditions);
      // the version first: a stale caller is refused before any value is written, and the row lock
      // orders this edit against a concurrent state change. A version that has left DRAFT is refused
      // here even when no value is given, so no statement reaches the policy_conditions guard
      await updateVersionRow(tx, TOUCH_VERSION_SQL, [id, version], id, operation, () =>
        rejectedWrite('policy_conditions_immutable'),
      );
      if (Object.keys(values).length > 0) {
        await write(tx, UPSERT_CONDITIONS_SQL, [id, conditionsParam(values)]);
      }
      return reload(tx, id, operation);
    },

    async load(tx: Transaction, id: string): Promise<PolicyVersionAggregate | undefined> {
      const operation = 'load';
      assertTransaction(tx, operation);
      return loadVersion(tx, assertUuid(id, operation, 'id'));
    },

    async findByLabel(
      tx: Transaction,
      policyName: string,
      label: string,
    ): Promise<PolicyVersionAggregate | undefined> {
      assertTransaction(tx, 'findByLabel');
      const versionNumber = parsePolicyVersionLabel(label);
      // a name or label outside the grammar, or a number the column cannot hold, names nothing
      if (!isPolicyName(policyName) || versionNumber === undefined || versionNumber > MAX_VERSION) {
        return undefined;
      }
      const rows = (
        await tx.query<VersionRow>(SELECT_VERSION_BY_LABEL_SQL, [policyName, versionNumber])
      ).rows;
      return (await withConditions(tx, rows))[0];
    },

    async listByPolicyAndState(
      tx: Transaction,
      policyDefinitionId: string,
      states: readonly PolicyVersionState[],
    ): Promise<readonly PolicyVersionAggregate[]> {
      const operation = 'listByPolicyAndState';
      assertTransaction(tx, operation);
      const definitionId = assertUuid(policyDefinitionId, operation, 'policyDefinitionId');
      if (!Array.isArray(states) || !states.every(isPolicyVersionState)) {
        throw new TypeError(`${operation}: states must be a list of ADR-0010 PE-12 states`);
      }
      if (states.length === 0) return Object.freeze([]);
      const rows = (
        await tx.query<VersionRow>(SELECT_VERSIONS_BY_POLICY_AND_STATE_SQL, [
          definitionId,
          [...states],
        ])
      ).rows;
      return withConditions(tx, rows);
    },

    async save(tx: Transaction, changes: PolicyVersionChanges): Promise<PolicyVersionAggregate> {
      const operation = 'save';
      assertTransaction(tx, operation);
      const { id, version } = assertExpected(changes, operation);
      if (!isPolicyVersionState(changes.state)) {
        throw new TypeError(`${operation}: state must be an ADR-0010 PE-12 state`);
      }
      const window = effectiveWindow(changes.effectiveFrom, changes.effectiveTo);
      let approval: readonly [string | null, string | null, Date | null] = [null, null, null];
      if (changes.approval !== null) {
        if (!isRecord(changes.approval)) {
          throw new TypeError(`${operation}: approval must be { approvedBy, approvedAt } or null`);
        }
        const [type, actorId] = actorColumns(
          changes.approval.approvedBy,
          operation,
          'approval.approvedBy',
          registry,
        );
        approval = [
          type,
          actorId,
          assertDate(changes.approval.approvedAt, operation, 'approvedAt'),
        ];
      }
      const params = [
        id,
        version,
        changes.state,
        window.effectiveFrom,
        window.effectiveTo,
        ...approval,
        assertDate(changes.stateChangedAt, operation, 'stateChangedAt'),
        assertOptionalDate(changes.activatedAt, operation, 'activatedAt'),
        assertOptionalDate(changes.retiredAt, operation, 'retiredAt'),
      ];
      try {
        await updateVersionRow(tx, SAVE_VERSION_SQL, params, id, operation);
      } catch (error) {
        throw scopeConflictOf(error);
      }
      return reload(tx, id, operation);
    },

    async serialiseLifecycle(tx: Transaction, policyDefinitionId: string): Promise<void> {
      const operation = 'serialiseLifecycle';
      assertTransaction(tx, operation);
      const definitionId = assertUuid(policyDefinitionId, operation, 'policyDefinitionId');
      const result = await write(tx, SERIALISE_LIFECYCLE_SQL, [definitionId]);
      // no definition row: nothing to serialise on, and no version can name it
      if (result.rowCount !== 1) throw new AppError(RISK_WRITE_REJECTED);
    },
  });
}

/** The Policy version repository of production: actors checked against `SYSTEM_ACTORS`. */
export const policyVersionRepository: PolicyVersionRepository = createPolicyVersionRepository();
