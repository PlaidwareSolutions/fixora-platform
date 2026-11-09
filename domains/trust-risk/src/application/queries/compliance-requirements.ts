import { randomUUID } from 'node:crypto';

import type { Database } from '@fixora/platform-database';
import { isAppError } from '@fixora/platform-errors';
import type { Logger, Telemetry } from '@fixora/platform-observability';
import { POLICY_UNRESOLVED, isNoActiveVersion } from '@fixora/platform-policy';
import type { SystemActorRegistry } from '@fixora/platform-events';
import { systemActorId } from '@fixora/platform-events';
import { isRecord } from '@fixora/shared-types';

import { isDeclaredPolicies } from '../../domain/value-objects/declared-policies.js';
import type { DeclaredPolicies } from '../../domain/value-objects/declared-policies.js';
import { isUuid } from '../../domain/value-objects/identifiers.js';
import { policyVersionReadRepository } from '../../infrastructure/repositories/policy-version-read-repository.js';
import { TECHNICIAN_COMPLIANCE_POLICY_NAME } from '../../policies/technician-compliance.js';
import { COMPLIANCE_REQUIREMENTS_ACTOR_KEY, errorCodeOf } from '../commands/command-support.js';
import { createEvaluatePolicy } from '../commands/evaluate-policy.js';

/**
 * `GetComplianceRequirements` (FIX-RISK-013 decisions D-4 to D-7; Trust & Risk specification
 * sections 14 and 17; ADR-0010 PE-4, PE-13, PE-22, PE-23; ADR-0011 T2, S6), the one read Marketplace
 * Supply uses to receive a requirement set AS DATA from the versioned technician compliance policy.
 *
 * 1. `EvaluatePolicy` records a decision (policy name, `v<n>`, reason codes and instant) for the
 *    technician at the global scope, as the registered system actor of the read. It runs on the
 *    `Database` this reader is built on (the decision pool) in a transaction of its own, never the
 *    caller's.
 * 2. Only an `allow` continues (a blank or padded entry is a recorded `deny`). The values of the exact decided version are then read by its label in a
 *    second short transaction; a version's content is fixed once it leaves `DRAFT` (PE-13), so the
 *    read cannot see another version's values.
 * 3. The answer is a `REQUIREMENT_SET`, or `NO_REQUIREMENT_SET` with a closed reason. The reader never
 *    throws and returns a set only when every step above succeeded: with no active version, a
 *    version that still names a governed placeholder, an empty credential list, a decision that is
 *    not `allow`, values of the wrong shape, a failing database or any other fault, the answer is
 *    `NO_REQUIREMENT_SET`, which Supply treats as "not eligible". A failed evaluation commits no
 *    decision row (PE-22); it is logged by reason, never with a subject or a value.
 *
 * Nothing here holds a credential code, a trade or a limit: they come from a policy version.
 */

/** Why no requirement set is published: a closed set, safe to log. */
export const NO_REQUIREMENT_SET_REASONS = Object.freeze([
  /** No version of the policy applies (none `ACTIVE`, or its window is not open). */
  'NO_ACTIVE_POLICY',
  /** A version holds a governed placeholder (OD-W3-02), or resolution was ambiguous. */
  'POLICY_UNRESOLVED',
  /** The decision denied: the credential list is empty. */
  'EMPTY_REQUIREMENT_SET',
  /** The decision was `deny` or `review` for any other reason. */
  'DECISION_NOT_ALLOW',
  /** The decided version's values are not two lists of upper-case codes and uuid skill ids. */
  'VALUES_INVALID',
  /** The technician id is not a uuid. */
  'INVALID_SUBJECT',
  /** Any other failure: the policy source, the database, a timeout, a programming error. */
  'POLICY_UNAVAILABLE',
] as const);

export type NoRequirementSetReason = (typeof NO_REQUIREMENT_SET_REASONS)[number];

/** A requirement set published by an `allow` decision of an `ACTIVE` policy version. */
export interface ComplianceRequirementSet {
  readonly kind: 'REQUIREMENT_SET';
  readonly policyName: string;
  /** The version number: the integer of the label `v<n>`. */
  readonly policyVersion: number;
  readonly policyVersionLabel: string;
  readonly requiredCredentialCodes: readonly string[];
  readonly requiredSkillIds: readonly string[];
  /** The recorded decision this set answers. */
  readonly decisionId: string;
}

export interface NoRequirementSet {
  readonly kind: 'NO_REQUIREMENT_SET';
  readonly reason: NoRequirementSetReason;
}

export type ComplianceRequirementsResult = ComplianceRequirementSet | NoRequirementSet;

export interface ComplianceRequirementsRequest {
  readonly technicianId: string;
}

/** True only for a published requirement set: the one answer a caller may use. */
export function isRequirementSet(value: unknown): value is ComplianceRequirementSet {
  return isRecord(value) && value.kind === 'REQUIREMENT_SET';
}

export interface ComplianceRequirementsReader {
  requirementsFor(request: ComplianceRequirementsRequest): Promise<ComplianceRequirementsResult>;
}

export interface ComplianceRequirementsReaderDeps {
  /** Trust & Risk's own connection: the decision pool, never the pool of the caller's transaction. */
  readonly database: Pick<Database, 'transaction'>;
  /** The declared policies, from `createDeclaredPolicies`; they must include the compliance policy. */
  readonly declared: DeclaredPolicies;
  readonly logger: Logger;
  readonly telemetry: Telemetry;
  /** The deployable's `service_version`, stored on every decision row. */
  readonly serviceVersion: string;
  /** The evaluation clock; the system clock by default. */
  readonly clock?: () => Date;
  /** Test-only: a registry replacing `SYSTEM_ACTORS`. Production compositions pass none. */
  readonly systemActors?: {
    readonly registry: SystemActorRegistry;
    readonly actorKey: string;
  };
}

const LOG_MESSAGE = 'trust_risk.compliance_requirements';
const OPERATION = 'GetComplianceRequirements';
/** The global scope: no geography, no trade (plan D-4). */
const GLOBAL_SCOPE = Object.freeze({ geography: Object.freeze({}) });
const CONTEXT = Object.freeze({ subjectKind: 'technician' });

/** Supply's grammar, mirrored (plan m-1): the policy denies the same, this is the second line. */
const CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function isList(value: unknown, pattern: RegExp): value is readonly string[] {
  return (
    Array.isArray(value) &&
    value.every((item: unknown) => typeof item === 'string' && pattern.test(item))
  );
}

export function createComplianceRequirementsReader(
  deps: ComplianceRequirementsReaderDeps,
): ComplianceRequirementsReader {
  const owner = 'createComplianceRequirementsReader';
  if (!isRecord(deps)) throw new TypeError(`${owner}: deps must be an object`);
  const { database } = deps;
  if (!isRecord(database) || typeof database.transaction !== 'function') {
    throw new TypeError(`${owner}: deps.database must be a Database`);
  }
  if (!isDeclaredPolicies(deps.declared) || !deps.declared.has(TECHNICIAN_COMPLIANCE_POLICY_NAME)) {
    throw new TypeError(
      `${owner}: deps.declared must come from createDeclaredPolicies and declare ${TECHNICIAN_COMPLIANCE_POLICY_NAME}`,
    );
  }
  const logger = deps.logger.child({ domain: 'trust-risk' });
  const registry = deps.systemActors?.registry;
  const actorId = systemActorId(
    deps.systemActors?.actorKey ?? COMPLIANCE_REQUIREMENTS_ACTOR_KEY,
    registry,
  );
  const evaluate = createEvaluatePolicy({
    logger: deps.logger,
    telemetry: deps.telemetry,
    declared: deps.declared,
    serviceVersion: deps.serviceVersion,
    ...(deps.clock === undefined ? {} : { clock: deps.clock }),
    ...(registry === undefined
      ? {}
      : {
          systemActors: {
            registry,
            keys: [],
            evaluateKeys: [deps.systemActors?.actorKey ?? COMPLIANCE_REQUIREMENTS_ACTOR_KEY],
          },
        }),
  });
  function refused(reason: NoRequirementSetReason, code?: string): NoRequirementSet {
    try {
      logger.warn(LOG_MESSAGE, {
        operation: OPERATION,
        result: 'no_requirement_set',
        reason,
        ...(code === undefined ? {} : { error_code: code }),
      });
    } catch {
      // the log never changes an outcome
    }
    return Object.freeze({ kind: 'NO_REQUIREMENT_SET' as const, reason });
  }

  function reasonOf(error: unknown): NoRequirementSetReason {
    if (isAppError(error) && error.code === POLICY_UNRESOLVED.code) {
      return isNoActiveVersion(error) ? 'NO_ACTIVE_POLICY' : 'POLICY_UNRESOLVED';
    }
    return 'POLICY_UNAVAILABLE';
  }

  return Object.freeze({
    async requirementsFor(
      request: ComplianceRequirementsRequest,
    ): Promise<ComplianceRequirementsResult> {
      try {
        const technicianId: unknown = isRecord(request) ? request.technicianId : undefined;
        if (!isUuid(technicianId)) return refused('INVALID_SUBJECT');
        const decision = await evaluate.evaluate(database, {
          policyName: TECHNICIAN_COMPLIANCE_POLICY_NAME,
          subject: { type: 'technician', id: technicianId },
          scope: GLOBAL_SCOPE,
          context: CONTEXT,
          // a fresh id per read: a retry of one read never reuses another read's decision (ADR-0011 S3)
          operationId: randomUUID(),
          actor: { type: 'system', id: actorId },
        });
        if (decision.outcome !== 'allow') {
          if (decision.reasonCodes.includes('REQUIREMENT_SET_EMPTY')) {
            return refused('EMPTY_REQUIREMENT_SET');
          }
          return refused(
            decision.reasonCodes.includes('REQUIREMENT_SET_INVALID')
              ? 'VALUES_INVALID'
              : 'DECISION_NOT_ALLOW',
          );
        }
        const version = await database.transaction((tx) =>
          policyVersionReadRepository.findByLabel(tx, decision.policyName, decision.policyVersion),
        );
        if (version?.label !== decision.policyVersion) {
          return refused('POLICY_UNAVAILABLE');
        }
        const codes: unknown = version.conditions.requiredCredentialCodes;
        const skills: unknown = version.conditions.requiredSkillIds;
        if (!isList(codes, CODE) || codes.length === 0 || !isList(skills, UUID)) {
          return refused('VALUES_INVALID');
        }
        try {
          // the decision id lets an activation be correlated with the decision (ADR-0010 PE-22)
          logger.info(LOG_MESSAGE, {
            operation: OPERATION,
            result: 'requirement_set',
            decision_id: decision.decisionId,
            technician_id: technicianId,
          });
        } catch {
          // the log never changes an outcome
        }
        return Object.freeze({
          kind: 'REQUIREMENT_SET' as const,
          policyName: decision.policyName,
          policyVersion: version.versionNumber,
          policyVersionLabel: decision.policyVersion,
          requiredCredentialCodes: Object.freeze([...codes]),
          requiredSkillIds: Object.freeze([...skills]),
          decisionId: decision.decisionId,
        });
      } catch (error) {
        // a failed evaluation, a closed database, a timeout, a TypeError: none is a pass
        return refused(reasonOf(error), errorCodeOf(error));
      }
    },
  });
}
