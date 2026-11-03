import { type QueryRow, type Transaction, jsonParam } from '@fixora/platform-database';
import { type JsonObject, isRecord } from '@fixora/shared-types';

import {
  MAX_SERVICE_VERSION_LENGTH,
  MAX_TRACE_IDENTIFIER_LENGTH,
  type NewPolicyDecision,
  type PolicyDecisionAggregate,
  isPolicyOutcome,
  policySnapshot,
} from '../../domain/aggregates/policy-decision.js';
import type {
  PolicyDecisionAppend,
  PolicyDecisionRepository,
} from '../../domain/aggregates/policy-decision-repository.js';
import {
  isBoundedText,
  isReasonCode,
  subjectReference,
} from '../../domain/value-objects/identifiers.js';
import {
  type RiskRepositoryOptions,
  actorColumns,
  assertDate,
  assertTransaction,
  assertUuid,
  frozenJson,
  rejectedWrite,
  storedActor,
  systemActorsOf,
  write,
} from './sql.js';

/**
 * The Policy decision repository (FIX-RISK-001, decisions D8 and D11; ADR-0010 PE-22) over
 * `risk.policy_decisions`. See `PolicyDecisionRepository`. A decision is inserted once per
 * operation identifier: a repeat finds the stored decision and returns it as `already-recorded`,
 * whatever the repeat carried. The insert's `ON CONFLICT DO NOTHING` names no target, so both
 * unique indexes, the operation identifier's and the primary key, are arbiters: a concurrent repeat
 * carrying the caller's decision id waits for the first insert and then does nothing, instead of
 * failing on the primary key, which as a non-arbiter index would raise a unique violation. A
 * conflict that leaves no decision for the operation is an id already used by another operation,
 * `RISK_WRITE_REJECTED` (`policy_decisions_pkey`). Every written actor is checked against the
 * system-actor registry the repository was built with (ADR-0012 R3 to R5). The record's
 * `policyName` and `policyVersion` are read by join from the version the composite foreign key
 * names, never stored twice. No statement here updates or deletes a decision.
 */

interface DecisionRow extends QueryRow {
  readonly id: string;
  readonly operation_id: string;
  readonly policy_definition_id: string;
  readonly policy_version_id: string;
  readonly policy_name: string;
  readonly policy_version: string;
  readonly subject_type: string;
  readonly subject_id: string;
  readonly inputs_scope: unknown;
  readonly inputs_context: unknown;
  readonly outcome: string;
  readonly reason_codes: readonly string[];
  readonly evaluated_at: Date;
  readonly service_version: string;
  readonly request_id: string | null;
  readonly correlation_id: string;
  readonly causation_id: string | null;
  readonly actor_type: string;
  readonly actor_id: string;
  readonly recorded_at: Date;
}

export const INSERT_DECISION_SQL =
  'INSERT INTO risk.policy_decisions (id, operation_id, policy_definition_id, policy_version_id, subject_type, subject_id, inputs_scope, inputs_context, outcome, reason_codes, evaluated_at, service_version, request_id, correlation_id, causation_id, actor_type, actor_id) VALUES (COALESCE($1::uuid, gen_random_uuid()), $2, $3, $4, $5, $6, $7, $8, $9, $10::text[], $11, $12, $13, $14, $15, $16, $17) ON CONFLICT DO NOTHING RETURNING id';
export const SELECT_DECISION_ID_BY_OPERATION_SQL =
  'SELECT id FROM risk.policy_decisions WHERE operation_id = $1';
const SELECT_DECISIONS =
  'SELECT r.id, r.operation_id, r.policy_definition_id, r.policy_version_id, d.name AS policy_name, v.policy_version, r.subject_type, r.subject_id, r.inputs_scope, r.inputs_context, r.outcome, r.reason_codes, r.evaluated_at, r.service_version, r.request_id, r.correlation_id, r.causation_id, r.actor_type, r.actor_id, r.recorded_at FROM risk.policy_decisions AS r JOIN risk.policy_versions AS v ON v.id = r.policy_version_id JOIN risk.policy_definitions AS d ON d.id = r.policy_definition_id';
export const SELECT_DECISION_SQL = `${SELECT_DECISIONS} WHERE r.id = $1`;
/** FIX-RISK-002 D9: served by `policy_decisions_operation_id_key`. */
export const SELECT_DECISION_BY_OPERATION_SQL = `${SELECT_DECISIONS} WHERE r.operation_id = $1`;

function toDecision(row: DecisionRow): PolicyDecisionAggregate {
  if (!isPolicyOutcome(row.outcome)) {
    throw new Error('a risk.policy_decisions row holds an outcome outside allow, deny and review');
  }
  return Object.freeze({
    id: row.id,
    operationId: row.operation_id,
    policyDefinitionId: row.policy_definition_id,
    policyVersionId: row.policy_version_id,
    policyName: row.policy_name,
    policyVersion: row.policy_version,
    subject: Object.freeze({ type: row.subject_type, id: row.subject_id }),
    inputs: Object.freeze({
      scope: frozenJson(row.inputs_scope) as JsonObject,
      context: frozenJson(row.inputs_context),
    }),
    outcome: row.outcome,
    reasonCodes: Object.freeze([...row.reason_codes]),
    evaluatedAt: row.evaluated_at,
    serviceVersion: row.service_version,
    requestId: row.request_id,
    correlationId: row.correlation_id,
    causationId: row.causation_id,
    actor: storedActor(row.actor_type, row.actor_id),
    recordedAt: row.recorded_at,
  });
}

async function loadDecision(
  tx: Transaction,
  id: string,
): Promise<PolicyDecisionAggregate | undefined> {
  const row = (await tx.query<DecisionRow>(SELECT_DECISION_SQL, [id])).rows[0];
  return row === undefined ? undefined : toDecision(row);
}

function traceIdentifier(value: unknown, operation: string, field: string): string {
  if (typeof value !== 'string' || !isBoundedText(value, MAX_TRACE_IDENTIFIER_LENGTH)) {
    throw new TypeError(
      `${operation}: ${field} must be non-blank text of at most ${String(MAX_TRACE_IDENTIFIER_LENGTH)} characters`,
    );
  }
  return value;
}

function optionalTraceIdentifier(value: unknown, operation: string, field: string) {
  return value === undefined || value === null ? null : traceIdentifier(value, operation, field);
}

/** A Policy decision repository whose actors are checked against `options.systemActors`. */
export function createPolicyDecisionRepository(
  options?: RiskRepositoryOptions,
): PolicyDecisionRepository {
  const registry = systemActorsOf(options);
  return Object.freeze({
    async append(tx: Transaction, input: NewPolicyDecision): Promise<PolicyDecisionAppend> {
      const operation = 'append';
      assertTransaction(tx, operation);
      if (!isRecord(input) || !isRecord(input.inputs)) {
        throw new TypeError(
          `${operation}: input must be a decision with inputs { scope, context }`,
        );
      }
      // the same checks as newPolicyDecision, the system-actor registry included (D10)
      const id = input.id === undefined ? null : assertUuid(input.id, operation, 'input.id');
      const operationId = assertUuid(input.operationId, operation, 'input.operationId');
      const definitionId = assertUuid(
        input.policyDefinitionId,
        operation,
        'input.policyDefinitionId',
      );
      const versionId = assertUuid(input.policyVersionId, operation, 'input.policyVersionId');
      const subject = subjectReference(input.subject, `${operation}: input.subject`);
      const scope = policySnapshot(input.inputs.scope, 'scope');
      const context = policySnapshot(input.inputs.context, 'context');
      if (!isPolicyOutcome(input.outcome)) {
        throw new TypeError(`${operation}: input.outcome must be allow, deny or review`);
      }
      const reasons: unknown = input.reasonCodes;
      if (
        !Array.isArray(reasons) ||
        reasons.length === 0 ||
        !reasons.every(isReasonCode) ||
        new Set(reasons).size !== reasons.length
      ) {
        throw new TypeError(
          `${operation}: input.reasonCodes must be a non-empty list of distinct upper-snake-case codes`,
        );
      }
      if (!isBoundedText(input.serviceVersion, MAX_SERVICE_VERSION_LENGTH)) {
        throw new TypeError(
          `${operation}: input.serviceVersion must be non-blank text of at most ${String(MAX_SERVICE_VERSION_LENGTH)} characters`,
        );
      }
      const [actorType, actorId] = actorColumns(input.actor, operation, 'input.actor', registry);

      const inserted = (
        await write<{ id: string }>(tx, INSERT_DECISION_SQL, [
          id,
          operationId,
          definitionId,
          versionId,
          subject.type,
          subject.id,
          jsonParam(scope),
          jsonParam(context),
          input.outcome,
          [...reasons],
          assertDate(input.evaluatedAt, operation, 'input.evaluatedAt'),
          input.serviceVersion,
          optionalTraceIdentifier(input.requestId, operation, 'input.requestId'),
          traceIdentifier(input.correlationId, operation, 'input.correlationId'),
          optionalTraceIdentifier(input.causationId, operation, 'input.causationId'),
          actorType,
          actorId,
        ])
      ).rows[0];
      const outcome = inserted === undefined ? 'already-recorded' : 'recorded';
      // a repeat: the decision of this operation is committed (ON CONFLICT waited for it) and never
      // deleted, so it is read back whatever the repeat carried (PE-22). No decision for the
      // operation means the conflict was the caller's id, already used by another operation
      let storedId = inserted?.id;
      if (storedId === undefined) {
        const stored = (
          await tx.query<{ id: string }>(SELECT_DECISION_ID_BY_OPERATION_SQL, [operationId])
        ).rows[0];
        if (stored === undefined) throw rejectedWrite('policy_decisions_pkey');
        storedId = stored.id;
      }
      const decision = await loadDecision(tx, storedId);
      if (decision === undefined) throw new Error(`${operation}: the decision is not readable`);
      return Object.freeze({ outcome, decision });
    },

    async load(tx: Transaction, id: string): Promise<PolicyDecisionAggregate | undefined> {
      const operation = 'load';
      assertTransaction(tx, operation);
      return loadDecision(tx, assertUuid(id, operation, 'id'));
    },

    async findByOperationId(
      tx: Transaction,
      operationId: string,
    ): Promise<PolicyDecisionAggregate | undefined> {
      const operation = 'findByOperationId';
      assertTransaction(tx, operation);
      const id = assertUuid(operationId, operation, 'operationId');
      const row = (await tx.query<DecisionRow>(SELECT_DECISION_BY_OPERATION_SQL, [id])).rows[0];
      return row === undefined ? undefined : toDecision(row);
    },
  });
}

/** The Policy decision repository of production: actors checked against `SYSTEM_ACTORS`. */
export const policyDecisionRepository: PolicyDecisionRepository = createPolicyDecisionRepository();
