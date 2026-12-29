import {
  type JsonValue,
  type Transaction,
  MAX_VERSION,
  jsonParam,
  versionedUpdate,
} from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { isRecord } from '@fixora/shared-types';

import {
  type NewPolicyVersionDraft,
  type PolicyConditions,
  type PolicyVersionAggregate,
  effectiveWindow,
  isPolicyVersionState,
  policyConditions,
} from '../../domain/aggregates/policy-version.js';
import type {
  ExpectedPolicyVersion,
  PolicyVersionChanges,
  PolicyVersionRepository,
} from '../../domain/aggregates/policy-version-repository.js';
import { POLICY_SCOPE_CONFLICT, RISK_WRITE_REJECTED } from '../../domain/errors/risk-errors.js';
import { PolicyScope } from '../../domain/value-objects/policy-scope.js';
import { createPolicyVersionReadRepository } from './policy-version-read-repository.js';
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
 * refuse it anyway. The reads (`load`, `findByLabel`, `listByPolicyAndState` and the FIX-RISK-002
 * reads) are those of `policy-version-read-repository.ts` (FIX-RISK-002 D9), which this module
 * builds on, so that a reader never needs to import this write module (ADR-0010 PE-12).
 */

/** The read statements, re-exported unchanged from the read repository (FIX-RISK-002 D9). */
export {
  SELECT_CONDITIONS_SQL,
  SELECT_VERSION_BY_LABEL_SQL,
  SELECT_VERSION_SQL,
  SELECT_VERSIONS_BY_POLICY_AND_STATE_SQL,
} from './policy-version-read-repository.js';

/** The reads every write repository builds on; they check no actor. */
const reader = createPolicyVersionReadRepository();

export const ALLOCATE_VERSION_NUMBER_SQL =
  'UPDATE risk.policy_definitions SET last_version_number = last_version_number + 1, updated_at = now() WHERE id = $1 RETURNING last_version_number';
export const INSERT_VERSION_SQL =
  'INSERT INTO risk.policy_versions (id, policy_definition_id, version_number, scope_country, scope_state, scope_market_id, scope_service_region_id, scope_trade_id, effective_from, effective_to, created_by_actor_type, created_by_actor_id) VALUES (COALESCE($1::uuid, gen_random_uuid()), $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id';
export const INSERT_CONDITIONS_SQL =
  'INSERT INTO risk.policy_conditions (policy_version_id, parameter_name, value) SELECT $1::uuid, c.key, c.value FROM jsonb_each($2::jsonb) AS c';
export const UPSERT_CONDITIONS_SQL =
  'INSERT INTO risk.policy_conditions (policy_version_id, parameter_name, value) SELECT $1::uuid, c.key, c.value FROM jsonb_each($2::jsonb) AS c WHERE true ON CONFLICT (policy_version_id, parameter_name) DO UPDATE SET value = EXCLUDED.value, updated_at = now()';
/** Only a DRAFT is touched: an edit of a version that has left DRAFT applies to no row. */
export const TOUCH_VERSION_SQL =
  "UPDATE risk.policy_versions SET updated_at = now(), version = version + 1 WHERE id = $1 AND version = $2 AND state = 'DRAFT' RETURNING version";
export const SAVE_VERSION_SQL =
  'UPDATE risk.policy_versions SET state = $3, effective_from = $4, effective_to = $5, approved_by_actor_type = $6, approved_by_actor_id = $7, approved_at = $8, state_changed_at = $9, activated_at = $10, retired_at = $11, updated_at = now(), version = version + 1 WHERE id = $1 AND version = $2 RETURNING version';
export const SELECT_VERSION_VERSION_SQL = 'SELECT version FROM risk.policy_versions WHERE id = $1';
/** FIX-RISK-003 D9: the statement shape the architecture rule `ARCH_POLICY_BACKDOOR_WRITE` spares. */
export const SERIALISE_LIFECYCLE_SQL =
  'UPDATE risk.policy_definitions SET activation_guard = activation_guard + 1 WHERE id = $1';
async function reload(tx: Transaction, id: string, operation: string) {
  const version = await reader.load(tx, id);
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
    ...reader,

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
          scope.trade ?? null,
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
