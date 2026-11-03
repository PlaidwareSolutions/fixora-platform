import type { Database, Transaction } from '@fixora/platform-database';
import { AppError, isAppError } from '@fixora/platform-errors';
import type { Logger, Telemetry } from '@fixora/platform-observability';
import {
  POLICY_SOURCE_UNAVAILABLE,
  POLICY_UNRESOLVED,
  type PolicyScope,
  type PolicySource,
  type PolicyVersion,
} from '@fixora/platform-policy';
import { isRecord } from '@fixora/shared-types';

import type { PolicyDefinitionRepository } from '../../domain/aggregates/policy-definition-repository.js';
import type { PolicyVersionReadRepository } from '../../domain/aggregates/policy-version-read-repository.js';
import { POLICY_SOURCE_LOOKUP } from '../../domain/state-machines/lifecycle-metrics.js';
import {
  resolutionCandidate,
  resolveEffectiveVersion,
} from '../../domain/state-machines/policy-resolution.js';
import {
  type DeclaredPolicies,
  isDeclaredPolicies,
} from '../../domain/value-objects/declared-policies.js';
import { isPolicyName } from '../../domain/value-objects/identifiers.js';
import { type SubjectPath, assertSubjectPath } from '../../domain/value-objects/subject-path.js';
import { policyDefinitionRepository } from '../../infrastructure/repositories/policy-definition-repository.js';
import { policyVersionReadRepository } from '../../infrastructure/repositories/policy-version-read-repository.js';

/**
 * The Trust & Risk `PolicySource` adapter (ADR-0010 PE-3 to PE-6 and PE-23; FIX-RISK-002 decision
 * D8): the production implementation of the `@fixora/platform-policy` port over committed `risk`
 * rows. `activeVersion(policy, scope, at)` reads the scope as the subject path (PE-3), the policy's
 * definition and its `ACTIVE` versions through the read repositories only (it never imports the
 * policy-version write repository, PE-12), and returns the one applicable version from the pure
 * resolver, whole (PE-6), as `{ policy, version: 'v<n>', values }`, or `undefined`.
 *
 * - An incomplete or malformed subject path, a non-string policy name or an invalid `at` is a
 *   `TypeError`, raised before any statement and outside the error mapping (PE-3).
 * - A moved ancestor or an ambiguity is `POLICY_UNRESOLVED`, logged at `error` by the resolver
 *   (PE-4, PE-5) and passed through unchanged.
 * - Any other failure of the read, a `DATABASE_*` code included, is rethrown as
 *   `POLICY_SOURCE_UNAVAILABLE` (503, retryable) with the failure on `cause`: `evaluatePolicy`
 *   passes every `AppError` through unchanged, so a database code would otherwise reach the caller.
 * - No version is cached, between calls or within one (PE-23).
 *
 * Two forms share one lookup. `forDatabase(database)` is the platform port: each call opens one
 * read transaction, and the whole call, `BEGIN` included, is inside the mapping; it is what the
 * port-level contract suite drives (AC-08). `forTransaction(tx)` reads inside a transaction the
 * caller already holds: `EvaluatePolicy` resolves and persists on one connection (D10, ADR-0011 P1).
 *
 * Each lookup is counted on `trust_risk.policy_source.lookup` with `result` `found`, `none`,
 * `conflict` (a `POLICY_UNRESOLVED` of resolution) or `error`; a failing telemetry or logger never
 * changes the outcome. No label or log field carries a scope value, a subject or a parameter value.
 */

/** The source name the port carries (`evaluatePolicy` names it in an internal cause). */
export const TRUST_RISK_POLICY_SOURCE_NAME = 'trust-risk-policy-source';

/** Lookups of the Trust & Risk policy source, by closed result (declared with the domain's instruments). */
export { POLICY_SOURCE_LOOKUP };

/** The fixed message of a failed read, so a search finds every one. */
export const POLICY_SOURCE_FAILURE_MESSAGE = 'trust-risk policy source read failed';

/** The reads the adapter makes; the production read repositories by default. */
export interface PolicySourceReads {
  readonly definitions: Pick<PolicyDefinitionRepository, 'findByName'>;
  readonly versions: Pick<PolicyVersionReadRepository, 'listByPolicyAndState'>;
}

export interface TrustRiskPolicySourceDeps {
  readonly logger: Logger;
  readonly telemetry: Telemetry;
  /**
   * The declared policies (D7). When given, a name outside the set has no version and is answered
   * `undefined` without a read; `EvaluatePolicy` refuses such a name earlier anyway.
   */
  readonly declared?: DeclaredPolicies;
  /** Injected only by tests (fault wrappers over the real read repositories). */
  readonly read?: PolicySourceReads;
}

/** The two forms of the adapter. */
export interface TrustRiskPolicySource {
  /** The port over a database: one read transaction per call. */
  forDatabase(database: Pick<Database, 'transaction'>): PolicySource;
  /** The port inside a transaction the caller holds: no transaction is opened. */
  forTransaction(tx: Transaction): PolicySource;
}

type LookupResult = 'found' | 'none' | 'conflict' | 'error';

const OWNER = 'createTrustRiskPolicySource';

function describeFailure(error: unknown): string {
  if (isAppError(error)) return error.code;
  return error instanceof Error ? error.name : typeof error;
}

export function createTrustRiskPolicySource(
  deps: TrustRiskPolicySourceDeps,
): TrustRiskPolicySource {
  if (!isRecord(deps)) throw new TypeError(`${OWNER}: deps must be an object`);
  const { logger, telemetry } = deps;
  if (!isRecord(logger) || typeof logger.error !== 'function') {
    throw new TypeError(`${OWNER}: deps.logger must be a Logger`);
  }
  if (!isRecord(telemetry) || typeof telemetry.counter !== 'function') {
    throw new TypeError(`${OWNER}: deps.telemetry must be a Telemetry`);
  }
  if (deps.declared !== undefined && !isDeclaredPolicies(deps.declared)) {
    throw new TypeError(`${OWNER}: deps.declared must come from createDeclaredPolicies`);
  }
  const read: PolicySourceReads = deps.read ?? {
    definitions: policyDefinitionRepository,
    versions: policyVersionReadRepository,
  };
  if (
    !isRecord(read) ||
    typeof read.definitions.findByName !== 'function' ||
    typeof read.versions.listByPolicyAndState !== 'function'
  ) {
    throw new TypeError(`${OWNER}: deps.read must hold the definition and version reads`);
  }
  const declared = deps.declared;
  const lookups = telemetry.counter(POLICY_SOURCE_LOOKUP);

  function count(result: LookupResult): void {
    try {
      lookups.add(1, { result });
    } catch {
      // telemetry never changes a lookup
    }
  }

  /** The checks that run before any statement and are never mapped (PE-3). */
  function checked(policy: unknown, scope: unknown, at: unknown): SubjectPath {
    if (typeof policy !== 'string') throw new TypeError(`${OWNER}: policy must be a policy name`);
    if (!(at instanceof Date) || Number.isNaN(at.getTime())) {
      throw new TypeError(`${OWNER}: at must be a valid Date`);
    }
    return assertSubjectPath(scope, OWNER);
  }

  /** A name that can have no version here: outside the grammar, or not declared. */
  function unknownName(policy: string): boolean {
    return !isPolicyName(policy) || (declared !== undefined && !declared.has(policy));
  }

  async function lookup(
    tx: Transaction,
    policy: string,
    subject: SubjectPath,
    at: Date,
  ): Promise<PolicyVersion | undefined> {
    const definition = await read.definitions.findByName(tx, policy);
    if (definition === undefined) return undefined;
    const versions = await read.versions.listByPolicyAndState(tx, definition.id, ['ACTIVE']);
    const winner = resolveEffectiveVersion(versions.map(resolutionCandidate), subject, at, {
      policyName: policy,
      logger,
    });
    if (winner === undefined) return undefined;
    return Object.freeze({ policy, version: winner.label, values: winner.values });
  }

  /** Runs one lookup, counts it and maps a failure (D8). */
  async function observed(
    policy: string,
    run: () => Promise<PolicyVersion | undefined>,
  ): Promise<PolicyVersion | undefined> {
    try {
      const version = await run();
      count(version === undefined ? 'none' : 'found');
      return version;
    } catch (error) {
      if (isAppError(error) && error.code === POLICY_UNRESOLVED.code) {
        count('conflict');
        throw error;
      }
      count('error');
      try {
        logger.error(POLICY_SOURCE_FAILURE_MESSAGE, {
          policy_name: policy,
          error_code: describeFailure(error),
        });
      } catch {
        // a log failure never changes the outcome
      }
      throw new AppError(POLICY_SOURCE_UNAVAILABLE, { cause: error });
    }
  }

  function source(
    run: (policy: string, subject: SubjectPath, at: Date) => Promise<PolicyVersion | undefined>,
  ): PolicySource {
    return Object.freeze({
      name: TRUST_RISK_POLICY_SOURCE_NAME,
      async activeVersion(policy: string, scope: PolicyScope, at: Date) {
        const subject = checked(policy, scope, at);
        const instant = new Date(at.getTime());
        if (unknownName(policy)) {
          count('none');
          return undefined;
        }
        return observed(policy, () => run(policy, subject, instant));
      },
    });
  }

  return Object.freeze({
    forDatabase(database: Pick<Database, 'transaction'>): PolicySource {
      if (!isRecord(database) || typeof database.transaction !== 'function') {
        throw new TypeError(`${OWNER}: forDatabase needs a Database`);
      }
      return source((policy, subject, at) =>
        database.transaction((tx) => lookup(tx, policy, subject, at)),
      );
    },
    forTransaction(tx: Transaction): PolicySource {
      if (!isRecord(tx) || typeof tx.query !== 'function') {
        throw new TypeError(`${OWNER}: forTransaction needs a Transaction`);
      }
      return source((policy, subject, at) => lookup(tx, policy, subject, at));
    },
  });
}
