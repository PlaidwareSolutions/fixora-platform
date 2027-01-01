import { type QueryRow, type Transaction, MAX_VERSION } from '@fixora/platform-database';

import {
  type ConditionValue,
  type PolicyConditions,
  type PolicyVersionAggregate,
  type PolicyVersionState,
  isConditionValue,
  isPolicyVersionState,
  parsePolicyVersionLabel,
} from '../../domain/aggregates/policy-version.js';
import type {
  PolicyVersionReadRepository,
  PolicyWindowReadRepository,
  WindowClosedVersionRef,
} from '../../domain/aggregates/policy-version-read-repository.js';
import { isPolicyName } from '../../domain/value-objects/identifiers.js';
import { PolicyScope } from '../../domain/value-objects/policy-scope.js';
import { assertDate, assertTransaction, assertUuid, storedActor } from './sql.js';

/**
 * The reads of the Policy version repository (FIX-RISK-001 decisions D3 to D7; FIX-RISK-002
 * decision D9) over `risk.policy_versions` and its values in `risk.policy_conditions`. See
 * `PolicyVersionReadRepository`. This module holds `SELECT` statements only: the queries, the
 * `PolicySource` adapter and `EvaluatePolicy` import it, and only the lifecycle command modules
 * import the write repository `policy-version-repository.ts`, which builds on this one (ADR-0010
 * PE-12). Values are read back as stored, a governed placeholder included. Every text comparison a
 * caller may hold against a JavaScript sort orders with `COLLATE "C"`.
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
  readonly scope_trade_id: string | null;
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
  'scope_trade_id',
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

const ACTIVE_WITH_PLACEHOLDER_WHERE =
  "WHERE v.state = 'ACTIVE' AND v.effective_from <= $1 AND (v.effective_to IS NULL OR v.effective_to > $1) AND EXISTS (SELECT 1 FROM risk.policy_conditions AS c WHERE c.policy_version_id = v.id AND jsonb_typeof(c.value) = 'object' AND c.value ->> 'kind' = 'unresolved')";

export const SELECT_VERSION_SQL = `${SELECT_VERSIONS} WHERE v.id = $1`;
export const SELECT_VERSION_BY_LABEL_SQL = `${SELECT_VERSIONS} WHERE d.name = $1 AND v.version_number = $2`;
export const SELECT_VERSIONS_BY_POLICY_AND_STATE_SQL = `${SELECT_VERSIONS} WHERE v.policy_definition_id = $1 AND v.state = ANY($2::text[]) ORDER BY v.version_number`;
export const SELECT_VERSIONS_BY_POLICY_SQL = `${SELECT_VERSIONS} WHERE v.policy_definition_id = $1 ORDER BY v.version_number`;
export const SELECT_ACTIVE_VERSIONS_WITH_PLACEHOLDERS_SQL = `${SELECT_VERSIONS} ${ACTIVE_WITH_PLACEHOLDER_WHERE} ORDER BY d.name COLLATE "C", v.version_number`;
export const SELECT_WINDOW_CLOSED_SQL =
  "SELECT id, version, effective_to FROM risk.policy_versions WHERE state = 'ACTIVE' AND effective_to <= $1 ORDER BY effective_to, id LIMIT $2";
export const COUNT_WINDOW_CLOSED_SQL =
  "SELECT count(*)::int AS due FROM risk.policy_versions WHERE state = 'ACTIVE' AND effective_to <= $1";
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
      trade: row.scope_trade_id,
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

/** A Policy version read repository; reads check no actor, so it takes no registry. */
export function createPolicyVersionReadRepository(): PolicyVersionReadRepository {
  return Object.freeze({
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

    async listByPolicy(
      tx: Transaction,
      policyDefinitionId: string,
    ): Promise<readonly PolicyVersionAggregate[]> {
      const operation = 'listByPolicy';
      assertTransaction(tx, operation);
      const definitionId = assertUuid(policyDefinitionId, operation, 'policyDefinitionId');
      const rows = (await tx.query<VersionRow>(SELECT_VERSIONS_BY_POLICY_SQL, [definitionId])).rows;
      return withConditions(tx, rows);
    },

    async listActiveWithPlaceholders(
      tx: Transaction,
      at: Date,
    ): Promise<readonly PolicyVersionAggregate[]> {
      const operation = 'listActiveWithPlaceholders';
      assertTransaction(tx, operation);
      const instant = assertDate(at, operation, 'at');
      const rows = (
        await tx.query<VersionRow>(SELECT_ACTIVE_VERSIONS_WITH_PLACEHOLDERS_SQL, [instant])
      ).rows;
      return withConditions(tx, rows);
    },
  });
}

/** The Policy version read repository of production. */
export const policyVersionReadRepository: PolicyVersionReadRepository =
  createPolicyVersionReadRepository();

/** The most versions one `listWindowClosed` call returns: an implementation safety bound. */
export const MAX_WINDOW_CLOSED_LIMIT = 1000;

interface WindowClosedRow extends QueryRow {
  readonly id: string;
  readonly version: number;
  readonly effective_to: Date;
}

/**
 * The reads of the PE-16 effective-date job (FIX-RISK-004 D8, D11; see `PolicyWindowReadRepository`).
 * No index serves them: versions are authored by administrators and few, so the scan is
 * negligible (D12).
 */
export function createPolicyWindowReadRepository(): PolicyWindowReadRepository {
  return Object.freeze({
    async listWindowClosed(
      tx: Transaction,
      at: Date,
      limit: number,
    ): Promise<readonly WindowClosedVersionRef[]> {
      const operation = 'listWindowClosed';
      assertTransaction(tx, operation);
      const instant = assertDate(at, operation, 'at');
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_WINDOW_CLOSED_LIMIT) {
        throw new TypeError(
          `${operation}: limit must be an integer from 1 to ${String(MAX_WINDOW_CLOSED_LIMIT)}`,
        );
      }
      const rows = (await tx.query<WindowClosedRow>(SELECT_WINDOW_CLOSED_SQL, [instant, limit]))
        .rows;
      return Object.freeze(
        rows.map((row) =>
          Object.freeze({ id: row.id, version: row.version, effectiveTo: row.effective_to }),
        ),
      );
    },

    async countWindowClosed(tx: Transaction, at: Date): Promise<number> {
      const operation = 'countWindowClosed';
      assertTransaction(tx, operation);
      const instant = assertDate(at, operation, 'at');
      const rows = (await tx.query<{ readonly due: number }>(COUNT_WINDOW_CLOSED_SQL, [instant]))
        .rows;
      return rows[0]?.due ?? 0;
    },
  });
}

/** The PE-16 job's read repository of production. */
export const policyWindowReadRepository: PolicyWindowReadRepository =
  createPolicyWindowReadRepository();
