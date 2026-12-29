/**
 * @fixora/domain-trust-risk - public application contract (`contracts/public.ts`).
 *
 * The domain's sole public entry point ("." in the exports map; FIX-RISK-002 decisions D7, D12 and
 * D19). Other domains reach Trust & Risk only through the facade built here, which runs every
 * operation in a transaction of its own on the `Database` the composition root gives it (the
 * decision pool once FIX-HOME-006 creates one; ADR-0011 P1, P3) and never takes or joins a
 * caller's transaction (ADR-0011 T2):
 *
 * - `evaluatePolicy` (manifest operation `EvaluatePolicy`): the one persisted path for a gating
 *   policy decision (ADR-0010 PE-22, ADR-0011 S3). It commits the decision before returning; a
 *   failure of any kind throws and no outcome is returned.
 * - `previewPolicy` (FIX-RISK-002 D10, H-12; first caller FIX-FUL-007): the same evaluation WITHOUT
 *   persistence, for a read that gates nothing (ADR-0010 PE-22). A later mutation evaluates again.
 * - `getRetentionHolds` (`GetRetentionHolds`): is a subject held. A failure throws, and the caller
 *   treats it as "held" (ADR-0011 S6). The answer is a snapshot read in Trust & Risk's own
 *   transaction, which commits before the call returns and holds no lock after it, so it gives no
 *   check-then-act guarantee: a `PlaceRetentionHold` that commits after the answer, while the
 *   caller still acts on "not held", is neither blocked nor seen. A row lock here could not help
 *   either, since it ends with this transaction (ADR-0011 T2, P1). How a deleting consumer
 *   serialises its deletion against a new hold is open decision OD-RISK-002-04 (hand-off H-15),
 *   to settle before the first deleting consumer (FIX-ID-004, FIX-HOME-005) composes this query.
 *
 * Besides the facade: `createDeclaredPolicies`, the code-definition intake every composition root
 * passes its declared policies through at startup (PE-17, PE-25), `samplePolicyHealth`, the
 * business-health gauge sample (D19), and `createPolicyEffectiveDateJob`, the PE-16 housekeeping
 * job `fixora-worker` registers with its scheduler (FIX-RISK-004 D8). The lifecycle commands, the queries and the permissions are
 * not exported in Wave 1: FIX-RISK-005 exports them for its routes through a composition-root-only
 * entry (hand-off H-8).
 *
 * This module imports no `Transaction` and re-exports no module that does; the DTO types of the
 * facade are declared here. `public-facade.test.ts` proves it (AC-12).
 */
import type { Database } from '@fixora/platform-database';
import type { SystemActorRegistry } from '@fixora/platform-events';
import type { Logger, Telemetry } from '@fixora/platform-observability';
import type { Outbox } from '@fixora/platform-outbox';
import type { ScheduledJob } from '@fixora/platform-scheduler';
import { isRecord } from '@fixora/shared-types';

import { createEvaluatePolicy } from '../application/commands/evaluate-policy.js';
import {
  POLICY_EFFECTIVE_DATE_JOB_NAME,
  createPolicyEffectiveDateJob as createJob,
} from '../application/commands/policy-effective-date-activation.js';
import {
  type EligibilityBlockState,
  type EligibilityBlockStateReader,
  type EligibilityBlockStateReaderDeps,
  type EligibilityBlockStateRequest,
  type EligibilityBlockStateResult,
  createEligibilityBlockStateReader,
  isBlockClear,
} from '../application/queries/eligibility-block-state.js';
import {
  type OpenClaimState,
  type OpenClaimStateReader,
  type OpenClaimStateReaderDeps,
  createOpenClaimStateReader,
} from '../application/queries/open-claim-state.js';
import {
  type ComplianceRequirementSet,
  type ComplianceRequirementsReader,
  type ComplianceRequirementsReaderDeps,
  type ComplianceRequirementsRequest,
  type ComplianceRequirementsResult,
  NO_REQUIREMENT_SET_REASONS,
  type NoRequirementSet,
  type NoRequirementSetReason,
  createComplianceRequirementsReader,
  isRequirementSet,
} from '../application/queries/compliance-requirements.js';
import { createGetRetentionHolds } from '../application/queries/get-retention-holds.js';
import { createPreviewPolicy } from '../application/queries/preview-policy.js';
import {
  listActivePolicyValues,
  readDecidedPolicyValues,
} from '../application/queries/decided-policy-values.js';
import { createPolicyHealthSampler } from '../application/queries/policy-health.js';
import type { DeclaredPolicies } from '../domain/value-objects/declared-policies.js';

/**
 * The eligibility block read other domains use (FIX-RISK-010 D-9, D-14; Constitution section 12):
 * `createEligibilityBlockStateReader({ database, logger })` answers `CLEAR`, `BLOCKED` or `UNKNOWN` for
 * one to four subject references (a technician and its contractor), in a transaction of its own that
 * never joins the caller's, and never throws: every failure is `UNKNOWN`. A caller lets only the literal
 * `CLEAR` through (`isBlockClear`), asks before it reads any ranking input and again on every
 * evaluation, so a block outranks any ranking and an unreadable state refuses.
 */
export { createEligibilityBlockStateReader, isBlockClear };
export type {
  EligibilityBlockState,
  EligibilityBlockStateReader,
  EligibilityBlockStateReaderDeps,
  EligibilityBlockStateRequest,
  EligibilityBlockStateResult,
};

/**
 * The open-claim read Commerce asks before a payout (G-COM-004-3): `NONE`, `OPEN` or `UNKNOWN` for one
 * work order, in a transaction of its own; never throws. Only the literal `NONE` lets a payout through.
 */
export { createOpenClaimStateReader };
export type { OpenClaimState, OpenClaimStateReader, OpenClaimStateReaderDeps };

/**
 * The requirement-set read Marketplace Supply uses (FIX-RISK-013 D-5, D-6; Trust & Risk specification
 * section 14): `createComplianceRequirementsReader(...)` evaluates the versioned technician
 * compliance policy, records the decision (policy name, version, reason codes, time) and answers a
 * `REQUIREMENT_SET` or a `NO_REQUIREMENT_SET` with a closed reason, in transactions of its own on the
 * `Database` it is built with (the decision pool) and never in the caller's (ADR-0011 T2). It never
 * throws: no active policy, a pending value, an empty list or any fault is `NO_REQUIREMENT_SET`, which
 * a caller treats as "not eligible" (`isRequirementSet` is the one test for a usable answer).
 */
export { NO_REQUIREMENT_SET_REASONS, createComplianceRequirementsReader, isRequirementSet };
export type {
  ComplianceRequirementSet,
  ComplianceRequirementsReader,
  ComplianceRequirementsReaderDeps,
  ComplianceRequirementsRequest,
  ComplianceRequirementsResult,
  NoRequirementSet,
  NoRequirementSetReason,
};

/**
 * The technician compliance policy and its context schema (FIX-RISK-013 D-2), declared in code like
 * every policy (ADR-0010 PE-17): a composition root hands both to `createDeclaredPolicies`.
 */
export {
  TECHNICIAN_COMPLIANCE_POLICY_NAME,
  contextSchema as technicianComplianceContextSchema,
  technicianCompliancePolicy,
} from '../policies/technician-compliance.js';

/** The deletion veto window policy (FIX-DIAG-008; ADR-0017), declared in code like every policy. */
export {
  DELETION_VETO_WINDOW_POLICY_NAME,
  contextSchema as deletionVetoWindowContextSchema,
  deletionVetoWindowPolicy,
} from '../policies/deletion-veto-window.js';

/**
 * The incident reason list policy (FIX-RISK-007 D-2; OD-W5-14), declared in code like every policy:
 * the codes are a version's value only.
 */
export {
  INCIDENT_REASONS_POLICY_NAME,
  contextSchema as incidentReasonsContextSchema,
  incidentReasonsPolicy,
} from '../policies/incident-reasons.js';

/**
 * The complaint category list policy (FIX-RISK-008 D-3; OD-W6-15), declared in code like every
 * policy: the codes are a version's value only.
 */
export {
  COMPLAINT_CATEGORIES_POLICY_NAME,
  contextSchema as complaintCategoriesContextSchema,
  complaintCategoriesPolicy,
} from '../policies/complaint-categories.js';

/**
 * The claim outcome list policy (FIX-RISK-009 D-3; OD-W6-16), declared in code like every policy:
 * the codes are a version's value only.
 */
export {
  CLAIM_OUTCOMES_POLICY_NAME,
  contextSchema as claimOutcomesContextSchema,
  claimOutcomesPolicy,
} from '../policies/claim-outcomes.js';

export {
  createDeclaredPolicies,
  isDeclaredPolicies,
} from '../domain/value-objects/declared-policies.js';
export type {
  DeclaredPolicies,
  DeclaredPolicyEntry,
  DeclaredPolicyRecord,
} from '../domain/value-objects/declared-policies.js';

/** A reference to another domain's aggregate. */
export interface TrustRiskSubject {
  readonly type: string;
  readonly id: string;
}

/** The actor of the caller's own request: its internal `user` or registered `system` actor. */
export interface TrustRiskActor {
  readonly type: 'user' | 'system';
  readonly id: string;
}

/** An `EvaluatePolicy` request (ADR-0010 PE-3, PE-22, PE-25; ADR-0011 S3). */
export interface EvaluatePolicyFacadeRequest {
  readonly policyName: string;
  readonly subject: TrustRiskSubject;
  /** The subject path `{ geography: { country?, state?, market?, serviceRegion? }, trade? }`. */
  readonly scope: unknown;
  /** The context snapshot, matching the policy's context schema: identifiers and facts only. */
  readonly context: unknown;
  /** A fresh uuid per run of the caller's handler, reused only to retry the same call. */
  readonly operationId: string;
  readonly actor: TrustRiskActor;
}

/** A committed decision. The caller stores `decisionId` and translates the reason codes (PE-10). */
export interface PolicyDecisionFacadeResult {
  readonly decisionId: string;
  readonly policyName: string;
  readonly policyVersion: string;
  readonly outcome: 'allow' | 'deny' | 'review';
  readonly reasonCodes: readonly string[];
}

/**
 * A `previewPolicy` request (ADR-0010 PE-22; FIX-FUL-007 D-2): an evaluation request with no
 * operation id and no actor, because nothing is recorded.
 */
export type PreviewPolicyFacadeRequest = Omit<EvaluatePolicyFacadeRequest, 'operationId' | 'actor'>;

/** A preview's answer: the outcome of the active version. No decision exists, so no id is returned. */
export type PolicyPreviewFacadeResult = Omit<PolicyDecisionFacadeResult, 'decisionId'>;

export interface RetentionHoldsFacadeRequest {
  readonly subject: TrustRiskSubject;
}

export interface RetentionHoldsFacadeResult {
  readonly held: boolean;
  readonly holds: readonly {
    readonly id: string;
    readonly kind: 'legal' | 'claim';
    readonly placedAt: string;
    readonly version: number;
  }[];
}

/** A read of the values of a version a decision named (FIX-FUL-002; lead ruling 2026-11-10). */
export interface DecidedPolicyValuesFacadeRequest {
  readonly policyName: string;
  /** The `v<n>` label a recorded decision carries. */
  readonly policyVersion: string;
}

/** Parameter values by name: numbers, booleans, strings and string lists only. */
export interface DecidedPolicyValuesFacadeResult {
  readonly policyName: string;
  readonly policyVersion: string;
  readonly values: Readonly<Record<string, number | boolean | string | readonly string[]>>;
}

/** A version in force (G-SVC-006-1); `values` is `null` while one of them waits for a decision. */
export interface ActivePolicyValuesFacadeResult {
  readonly policyVersion: string;
  readonly values: DecidedPolicyValuesFacadeResult['values'] | null;
  /** How far the version is narrowed: levels of geography (0 to 4), and whether to one trade. */
  readonly scope: { readonly levels: number; readonly trade: boolean };
}

/** The Trust & Risk operations other domains call (ADR-0011). */
export interface TrustRiskFacade {
  /**
   * The parameter values of the exact version a recorded decision named, for an allowlisted policy
   * only. Read only; fails closed (a rejection, never a default): an unlisted policy, an unknown or
   * never-active version, or any value still a governed placeholder (`unresolved`). A version's
   * content is fixed once it leaves DRAFT (ADR-0010 PE-13), so the read cannot see another version.
   */
  readDecidedPolicyValues(
    request: DecidedPolicyValuesFacadeRequest,
  ): Promise<DecidedPolicyValuesFacadeResult>;
  /**
   * Every version in force of an allowlisted policy, whatever its area (G-SVC-006-1). Read only. It
   * says which versions exist; which one applies is `evaluatePolicy`'s answer alone.
   */
  listActivePolicyValues(
    request: Pick<DecidedPolicyValuesFacadeRequest, 'policyName'>,
  ): Promise<readonly ActivePolicyValuesFacadeResult[]>;
  evaluatePolicy(request: EvaluatePolicyFacadeRequest): Promise<PolicyDecisionFacadeResult>;
  /**
   * `previewPolicy` (FIX-RISK-002 D10, hand-off H-12, first exposed by FIX-FUL-007): the evaluation of
   * `evaluatePolicy` with the same checks, resolution and refusals, WITHOUT persistence (no decision
   * row, no audit row), for a caller that gates nothing with the answer (ADR-0010 PE-22: "a preview
   * that gates nothing may skip persistence; a later mutation evaluates again"). Read only, in a
   * transaction of its own.
   */
  previewPolicy(request: PreviewPolicyFacadeRequest): Promise<PolicyPreviewFacadeResult>;
  /**
   * Is the subject held, as a snapshot at the read: no check-then-act guarantee against a hold
   * placed after it returns (OD-RISK-002-04). A throw means "held" to the caller (ADR-0011 S6).
   */
  getRetentionHolds(request: RetentionHoldsFacadeRequest): Promise<RetentionHoldsFacadeResult>;
}

export interface TrustRiskFacadeDeps {
  /** Trust & Risk's own connection: the decision pool once FIX-HOME-006 creates it. */
  readonly database: Pick<Database, 'transaction'>;
  /** The declared policies, from `createDeclaredPolicies`. */
  readonly declared: DeclaredPolicies;
  readonly logger: Logger;
  readonly telemetry: Telemetry;
  /** The deployable's `service_version`, stored on every decision row. */
  readonly serviceVersion: string;
  /** The evaluation clock; the system clock by default. */
  readonly clock?: () => Date;
  /** The policy names `readDecidedPolicyValues` and `listActivePolicyValues` may read; none by default (every read is refused). */
  readonly decidedValuesPolicies?: readonly string[];
  /** Test-only: a registry replacing `SYSTEM_ACTORS`. Production compositions pass none. */
  readonly systemActors?: {
    readonly registry: SystemActorRegistry;
    readonly keys: readonly string[];
    readonly evaluateKeys?: readonly string[];
  };
}

/**
 * Builds the facade. A missing or wrong dependency is a `TypeError` at construction, so a
 * composition root fails at startup rather than at the first call.
 */
export function createTrustRiskFacade(deps: TrustRiskFacadeDeps): TrustRiskFacade {
  const owner = 'createTrustRiskFacade';
  if (!isRecord(deps)) throw new TypeError(`${owner}: deps must be an object`);
  const { database } = deps;
  if (!isRecord(database) || typeof database.transaction !== 'function') {
    throw new TypeError(`${owner}: deps.database must be a Database`);
  }
  const shared = {
    logger: deps.logger,
    telemetry: deps.telemetry,
    ...(deps.clock === undefined ? {} : { clock: deps.clock }),
    ...(deps.systemActors === undefined ? {} : { systemActors: deps.systemActors }),
  };
  const evaluate = createEvaluatePolicy({
    ...shared,
    declared: deps.declared,
    serviceVersion: deps.serviceVersion,
  });
  const holds = createGetRetentionHolds(shared);
  const preview = createPreviewPolicy({ ...shared, declared: deps.declared });

  const decidedValuesPolicies = Object.freeze([...(deps.decidedValuesPolicies ?? [])]);
  return Object.freeze({
    readDecidedPolicyValues: (request: DecidedPolicyValuesFacadeRequest) =>
      database.transaction((tx) => readDecidedPolicyValues(tx, request, decidedValuesPolicies)),
    listActivePolicyValues: (request: Pick<DecidedPolicyValuesFacadeRequest, 'policyName'>) =>
      database.transaction((tx) =>
        listActivePolicyValues(tx, request, deps.clock?.() ?? new Date(), decidedValuesPolicies),
      ),
    evaluatePolicy: (request: EvaluatePolicyFacadeRequest) => evaluate.evaluate(database, request),
    previewPolicy: (request: PreviewPolicyFacadeRequest) =>
      database.transaction((tx) => preview.handle(tx, request)),
    getRetentionHolds: (request: RetentionHoldsFacadeRequest) =>
      database.transaction((tx) => holds.handle(tx, request)),
  });
}

export interface PolicyHealthDeps {
  readonly database: Pick<Database, 'transaction'>;
  readonly logger: Logger;
  readonly telemetry: Telemetry;
  readonly clock?: () => Date;
}

/**
 * Samples the business-health gauge `trust_risk.policy.placeholder_active` once (D19), in a read
 * transaction of its own; a failure is logged and never thrown. The worker calls it at its
 * dispatch poll interval.
 */
export function samplePolicyHealth(deps: PolicyHealthDeps): Promise<void> {
  if (!isRecord(deps) || !isRecord(deps.database)) {
    throw new TypeError('samplePolicyHealth: deps must hold a database');
  }
  return createPolicyHealthSampler({
    logger: deps.logger,
    telemetry: deps.telemetry,
    ...(deps.clock === undefined ? {} : { clock: deps.clock }),
  })(deps.database);
}

/** The scheduled job's name, for a composition root's start-up log. */
export const POLICY_EFFECTIVE_DATE_JOB = POLICY_EFFECTIVE_DATE_JOB_NAME;

export interface PolicyEffectiveDateJobOptions {
  /** Trust & Risk's connection; each version is retired in a transaction of its own. */
  readonly database: Pick<Database, 'transaction'>;
  /** The transactional outbox over the loaded event contracts (`createOutbox`). */
  readonly outbox: Outbox;
  /** The declared policies, from `createDeclaredPolicies`. */
  readonly declared: DeclaredPolicies;
  readonly logger: Logger;
  readonly telemetry: Telemetry;
  /** From the worker's `policy_effective_date` configuration section (FIX-RISK-004 D9). */
  readonly settings: { readonly intervalMs: number; readonly runBoundMs: number };
}

/**
 * `PolicyEffectiveDateActivation` (FIX-RISK-004 D8; ADR-0010 PE-16) as a `ScheduledJob` of
 * `@fixora/platform-scheduler`: each run retires the `ACTIVE` versions whose window has closed,
 * as the registered system actor `trust-risk.policy-effective-date-activation`, each with its audit
 * row and `POLICY_VERSION_RETIRED` in one transaction. Housekeeping only: resolution never depends
 * on it (PE-4). A wrong dependency is a `TypeError` at construction.
 */
export function createPolicyEffectiveDateJob(options: PolicyEffectiveDateJobOptions): ScheduledJob {
  if (!isRecord(options)) {
    throw new TypeError('createPolicyEffectiveDateJob: options must be an object');
  }
  return createJob({
    database: options.database,
    outbox: options.outbox,
    declared: options.declared,
    logger: options.logger,
    telemetry: options.telemetry,
    settings: options.settings,
  });
}
// FIX-COM-005 box 4: the same rule of founder round 25, for the staff decision to charge a kept hold
export { relaxesProductionRules } from '../domain/value-objects/deployment-environment.js';
