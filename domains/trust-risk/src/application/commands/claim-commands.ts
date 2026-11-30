import type { PermissionDefinition } from '@fixora/platform-auth';
import type { AppEnvironment } from '@fixora/platform-config';
import { VERSION_CONFLICT, type Transaction } from '@fixora/platform-database';
import { AppError, isAppError } from '@fixora/platform-errors';
import type { Outbox } from '@fixora/platform-outbox';
import { POLICY_UNRESOLVED, readVersion } from '@fixora/platform-policy';
import { isRecord } from '@fixora/shared-types';

import {
  type ClaimAggregate,
  type ClaimEvidence,
  type ClaimEvidenceKind,
  type ClaimPerson,
  type ClaimStatus,
  type ClaimTransition,
  acceptsEvidence,
  isClaimEvidenceKind,
  isClaimOutcomeCode,
  isSameClaimRequest,
  isSameEvidenceRequest,
  isWithdrawable,
  newClaim,
  newClaimEvidence,
  nextClaimStatus,
} from '../../domain/aggregates/claim.js';
import type { ClaimRepository } from '../../domain/aggregates/claim-repository.js';
import type { IncidentRepository } from '../../domain/aggregates/incident-repository.js';
import {
  CLAIM_DECISION_SEPARATION_REQUIRED,
  CLAIM_EVIDENCE_ALREADY_RECORDED,
  CLAIM_EVIDENCE_REFERENCE_UNKNOWN,
  CLAIM_INCIDENT_MISMATCH,
  CLAIM_INCIDENT_UNKNOWN,
  CLAIM_NOT_FOUND,
  CLAIM_OUTCOMES_NOT_APPROVED,
  CLAIM_OUTCOME_NOT_LISTED,
  CLAIM_TRANSITION_INVALID,
  CLAIM_WITHDRAWAL_SEPARATION_REQUIRED,
  RISK_ACTOR_NOT_PERMITTED,
  RISK_INPUT_SOURCE_UNAVAILABLE,
} from '../../domain/errors/risk-errors.js';
import { relaxesProductionRules } from '../../domain/value-objects/deployment-environment.js';
import { isUuid } from '../../domain/value-objects/identifiers.js';
import {
  CLAIM_EVIDENCE_OPERATION_ID_CONSTRAINT,
  CLAIM_OPERATION_ID_CONSTRAINT,
  CLAIM_TRANSITION_OPERATION_ID_CONSTRAINT,
  createClaimRepository,
} from '../../infrastructure/repositories/claim-repository.js';
import { createIncidentRepository } from '../../infrastructure/repositories/incident-repository.js';
import { policyVersionReadRepository } from '../../infrastructure/repositories/policy-version-read-repository.js';
import { rejectedWrite } from '../../infrastructure/repositories/sql.js';
import { CLAIM_OUTCOMES_POLICY_NAME, claimOutcomesPolicy } from '../../policies/claim-outcomes.js';
import { createTrustRiskPolicySource } from '../queries/policy-source.js';
import {
  type CommandDeps,
  type CommandLogContext,
  type CommandRuntime,
  type TrustRiskOperation,
  commandRuntime,
  inputId,
  inputRecord,
  inputVersion,
  outboxOf,
} from './command-support.js';
import {
  claimClosedEvent,
  claimDecidedEvent,
  claimOpenedEvent,
  claimWithdrawnEvent,
} from './claim-events.js';
import { CLAIM_DECIDE, CLAIM_OPEN, CLAIM_PROGRESS } from './permissions.js';

/**
 * The claim commands (FIX-RISK-009 decisions D-2 to D-8 and D-11; Trust & Risk specification
 * sections 3, 5, 7, 9 and 15; OD-W6-16 open, its placeholder: staff only, an open claim always holds
 * payout). One command per arrow of section 5:
 *
 * - `OpenClaim` (-> `OPEN`, `CLAIM_OPENED`),
 * - `RecordClaimEvidence` (one evidence reference; the first one moves `OPEN -> EVIDENCE_GATHERING`),
 * - `SubmitClaimForReview` (`EVIDENCE_GATHERING -> REVIEW`),
 * - `DecideClaim` (`REVIEW -> DECISION`, `CLAIM_DECIDED`; an outcome from the approved list, in
 *   Production by a person other than the opener),
 * - `StartClaimRemediation` (`DECISION -> REMEDIATION`),
 * - `CloseClaim` (`REMEDIATION -> CLOSED`, `CLAIM_CLOSED` version 2 `DECIDED`),
 * - `WithdrawClaim` (`OPEN` or `EVIDENCE_GATHERING -> CLOSED`, `CLAIM_CLOSED` version 2
 *   `WITHDRAWN_IN_ERROR`; founder round 25, OD-RISK-009-04; in Production by a person other than the
 *   opener).
 *
 * Every command accepts a person only (`user`): any system actor is `RISK_ACTOR_NOT_PERMITTED`, so
 * nothing opens, moves or decides a claim by itself. Each looks its operation id up first (an
 * identical stored request is a replay: `replayed: true`, no audit row, no event; the same id for
 * anything else is `RISK_WRITE_REJECTED`), then works under the claim's row lock in the caller's
 * transaction: the version (`VERSION_CONFLICT`), then the state (`CLAIM_TRANSITION_INVALID`), then
 * the step's own rules, then the change, its audit row and, for the open, the decision and the
 * close, its event. They read and write only `risk.*`, `platform.audit_events` and the outbox, and
 * call no other command, consumer or domain: no block, override, hold or notification follows
 * (D-11). The payout hold is Commerce's, from the events.
 */

/** What the commands and the staff reads return of a claim: no operation id, no actor. */
export interface ClaimDto {
  readonly id: string;
  readonly workOrderId: string;
  readonly serviceRequestId: string;
  readonly incidentId: string | null;
  readonly status: ClaimStatus;
  readonly outcomeCode: string | null;
  /** The `v<n>` label of the outcome list version that listed the code, or `null` before it. */
  readonly outcomePolicyVersion: string | null;
  readonly version: number;
  readonly openedAt: string;
  readonly updatedAt: string;
}

export function claimDto(claim: ClaimAggregate, outcomeLabel: string | null): ClaimDto {
  return Object.freeze({
    id: claim.id,
    workOrderId: claim.workOrderId,
    serviceRequestId: claim.serviceRequestId,
    incidentId: claim.incidentId,
    status: claim.status,
    outcomeCode: claim.outcome?.code ?? null,
    outcomePolicyVersion: claim.outcome === null ? null : outcomeLabel,
    version: claim.version,
    openedAt: claim.createdAt.toISOString(),
    updatedAt: claim.updatedAt.toISOString(),
  });
}

/** One evidence reference as returned: no operation id, no recorder. */
export interface ClaimEvidenceDto {
  readonly id: string;
  readonly kind: ClaimEvidenceKind;
  readonly referenceId: string;
  readonly recordedAt: string;
}

export function claimEvidenceDto(evidence: ClaimEvidence): ClaimEvidenceDto {
  return Object.freeze({
    id: evidence.id,
    kind: evidence.kind,
    referenceId: evidence.referenceId,
    recordedAt: evidence.recordedAt.toISOString(),
  });
}

/** One step as returned: no operation id, no actor. */
export interface ClaimStepDto {
  readonly from: ClaimStatus;
  readonly to: ClaimStatus;
  readonly at: string;
}

export function claimStepDto(transition: ClaimTransition): ClaimStepDto {
  return Object.freeze({
    from: transition.from,
    to: transition.to,
    at: transition.occurredAt.toISOString(),
  });
}

/** The `v<n>` label of a claim's outcome list version, or `null` before the decision. */
export async function outcomeLabelOf(
  tx: Transaction,
  claim: ClaimAggregate,
): Promise<string | null> {
  if (claim.outcome === null) return null;
  const version = await policyVersionReadRepository.load(tx, claim.outcome.policyVersionId);
  // the foreign key guarantees the row; a missing one is a broken invariant, never a blank label
  if (version === undefined) throw new Error('a claim names an outcome list version that is gone');
  return version.label;
}

export interface ClaimResult {
  readonly claim: ClaimDto;
  readonly replayed: boolean;
}

export interface ClaimEvidenceResult extends ClaimResult {
  readonly evidence: ClaimEvidenceDto;
}

export interface ClaimCommandDeps extends CommandDeps {
  /** The transactional outbox; required, so an event can never be silently dropped. */
  readonly outbox: Outbox;
  /** Test-only: a wrapper over the claim repository. */
  readonly claims?: ClaimRepository;
  /** Test-only: a wrapper over the incident repository (the open's and the evidence's reads). */
  readonly incidents?: Pick<IncidentRepository, 'load'>;
  /** Test-only: the two reads of the outcome list (`readOutcomeList`). */
  readonly outcomeReads?: (tx: Transaction) => OutcomeListReads;
  /** Test-only: the label read of a decided claim's list version (`outcomeLabelOf`). */
  readonly labelOf?: typeof outcomeLabelOf;
}

/** The person acting, or `RISK_ACTOR_NOT_PERMITTED` (D-5); a refused actor reads and writes nothing. */
function person(value: unknown, operation: string): ClaimPerson {
  if (!isRecord(value) || value.type !== 'user' || !isUuid(value.id)) {
    throw new AppError(RISK_ACTOR_NOT_PERMITTED, {
      details: {
        operation,
        actorType: isRecord(value) && value.type === 'system' ? 'system' : 'unknown',
      },
    });
  }
  return Object.freeze({ type: 'user' as const, id: value.id.toLowerCase() });
}

// ------------------------------------------------------------------------------------------------
// The outcome list (D-3)

const GLOBAL_SCOPE = Object.freeze({ geography: Object.freeze({}) });

/** The approved list in force: its codes, the version row id and its `v<n>` label. */
export interface OutcomeList {
  readonly codes: readonly string[];
  readonly policyVersionId: string;
  readonly label: string;
}

/** The two reads the outcome list needs, so the refusing branches can be driven without a database. */
export interface OutcomeListReads {
  /** The ACTIVE version at the global scope at `at`, or `undefined` (Trust & Risk's policy source). */
  readonly activeVersion: (at: Date) => Promise<unknown>;
  /** The id of the stored version row with that `v<n>` label, or `undefined`. */
  readonly versionIdOf: (label: string) => Promise<string | undefined>;
}

const notApproved = (): AppError => new AppError(CLAIM_OUTCOMES_NOT_APPROVED);

/**
 * The approved outcome list at `at`, or `CLAIM_OUTCOMES_NOT_APPROVED` (fail closed): no ACTIVE
 * version, an ambiguity of resolution (`POLICY_UNRESOLVED`), a version that is not one of this
 * policy, a governed placeholder, a value that is not a list of strings, a list the policy logic
 * refuses (empty, or an entry outside the token grammar), or a version row that cannot be found. Any
 * other failure of the read is `RISK_INPUT_SOURCE_UNAVAILABLE` (`source: claim-outcomes`, retryable).
 */
export async function readOutcomeList(reads: OutcomeListReads, at: Date): Promise<OutcomeList> {
  let version: unknown;
  try {
    version = await reads.activeVersion(at);
  } catch (cause) {
    if (isAppError(cause) && cause.code === POLICY_UNRESOLVED.code) throw notApproved();
    throw new AppError(RISK_INPUT_SOURCE_UNAVAILABLE, {
      details: { source: 'claim-outcomes' },
      cause,
    });
  }
  if (version === undefined) throw notApproved();
  const reading = readVersion(version, claimOutcomesPolicy);
  // a governed placeholder (`unresolved('OD-W6-16')`) or a malformed version is no approved list
  if (reading.kind !== 'resolved') throw notApproved();
  const codes: unknown = reading.values.outcomeCodes;
  if (!Array.isArray(codes) || !codes.every((code): code is string => typeof code === 'string')) {
    throw notApproved();
  }
  const verdict = claimOutcomesPolicy.evaluate({ subjectKind: 'claim' }, { outcomeCodes: codes });
  if (verdict.outcome !== 'allow') throw notApproved();
  const id = await reads.versionIdOf(reading.version);
  if (id === undefined) throw notApproved();
  return Object.freeze({
    codes: Object.freeze([...codes]),
    policyVersionId: id,
    label: reading.version,
  });
}

/** The production reads: Trust & Risk's own policy source and read repository, in `tx`. */
function productionOutcomeReads(runtime: CommandRuntime, deps: ClaimCommandDeps) {
  return (tx: Transaction): OutcomeListReads => {
    const source = createTrustRiskPolicySource({
      logger: runtime.logger,
      telemetry: deps.telemetry,
    }).forTransaction(tx);
    return {
      activeVersion: (at) => source.activeVersion(CLAIM_OUTCOMES_POLICY_NAME, GLOBAL_SCOPE, at),
      versionIdOf: async (label) =>
        (await policyVersionReadRepository.findByLabel(tx, CLAIM_OUTCOMES_POLICY_NAME, label))?.id,
    };
  };
}

// ------------------------------------------------------------------------------------------------
// OpenClaim

export interface OpenClaimInput {
  readonly workOrderId: string;
  readonly serviceRequestId: string;
  readonly incidentId?: string | null;
  readonly operationId: string;
  readonly actor: unknown;
}

const OPEN = 'OpenClaim';

/**
 * `OpenClaim` (D-2, D-6): in order, before any write: (1) a person; (2) the input (the work order and
 * its service request, facts the route read from Service Execution's facade, ADR-0011 S4; an
 * optional incident id; the operation id); (3) a stored operation is a replay or a refusal; (4) a
 * named incident must exist (`CLAIM_INCIDENT_UNKNOWN`) and concern the same work order
 * (`CLAIM_INCIDENT_MISMATCH`), read through this domain's own incident repository and never changed.
 * Then one `OPEN` claim, the audit row `risk.claim.open` and `CLAIM_OPENED`.
 */
export function createOpenClaim(
  deps: ClaimCommandDeps,
): TrustRiskOperation<OpenClaimInput, ClaimResult> {
  const runtime = commandRuntime(deps, OPEN);
  const outbox = outboxOf(deps, OPEN);
  const claims = deps.claims ?? createClaimRepository();
  const labelOf = deps.labelOf ?? outcomeLabelOf;
  const incidents = deps.incidents ?? createIncidentRepository();

  return Object.freeze({
    name: OPEN,
    permission: CLAIM_OPEN,
    resource: () => undefined,
    handle(tx: Transaction, input: OpenClaimInput): Promise<ClaimResult> {
      const context: CommandLogContext = {};
      return runtime.observe(OPEN, context, async () => {
        const fields = inputRecord(input, OPEN);
        const actor = person(fields.actor, 'open-claim');
        const requested = newClaim({
          workOrderId: fields.workOrderId,
          serviceRequestId: fields.serviceRequestId,
          incidentId: fields.incidentId ?? null,
          openedBy: actor,
          operationId: fields.operationId,
        });
        // review lesson (FIX-RISK-007 NOTE-1): the operation id first
        const stored = await claims.findByOperation(tx, requested.operationId);
        if (stored !== undefined) {
          if (!isSameClaimRequest(stored, requested)) {
            throw rejectedWrite(CLAIM_OPERATION_ID_CONSTRAINT);
          }
          context.claim_id = stored.id;
          context.replayed = true;
          return Object.freeze({
            claim: claimDto(stored, await labelOf(tx, stored)),
            replayed: true,
          });
        }
        if (requested.incidentId !== null) {
          const incident = await incidents.load(tx, requested.incidentId);
          if (incident === undefined) throw new AppError(CLAIM_INCIDENT_UNKNOWN);
          if (incident.workOrderId !== requested.workOrderId) {
            throw new AppError(CLAIM_INCIDENT_MISMATCH);
          }
        }
        const { claim, replayed } = await claims.open(tx, requested);
        context.claim_id = claim.id;
        context.replayed = replayed;
        if (!replayed) {
          await runtime.audit(tx, {
            actor,
            action: 'risk.claim.open',
            resource: { type: 'claim', id: claim.id },
            after: {
              status: claim.status,
              workOrderId: claim.workOrderId,
              incidentId: claim.incidentId,
            },
          });
          await outbox.append(tx, claimOpenedEvent(claim));
        }
        return Object.freeze({ claim: claimDto(claim, null), replayed });
      });
    },
  });
}

// ------------------------------------------------------------------------------------------------
// RecordClaimEvidence

export interface RecordClaimEvidenceInput {
  readonly claimId: string;
  readonly kind: ClaimEvidenceKind;
  /** A work order the route found through Service Execution's facade, or an incident id. */
  readonly referenceId: string;
  readonly operationId: string;
  readonly actor: unknown;
}

const EVIDENCE = 'RecordClaimEvidence';

/**
 * `RecordClaimEvidence` (D-2, D-6, D-7): a person adds one evidence reference to a claim in `OPEN`
 * or `EVIDENCE_GATHERING`, under the claim's row lock. An incident reference must exist
 * (`CLAIM_EVIDENCE_REFERENCE_UNKNOWN`) and concern the claim's work order (`CLAIM_INCIDENT_MISMATCH`,
 * review NOTE-1); a work order reference is the route's fact. The same
 * reference twice on one claim is `CLAIM_EVIDENCE_ALREADY_RECORDED`. The first reference moves the
 * claim `OPEN -> EVIDENCE_GATHERING` (its step row carries the same operation id). Audit row
 * `risk.claim.evidence`; no event (none is catalogued).
 */
export function createRecordClaimEvidence(
  deps: ClaimCommandDeps,
): TrustRiskOperation<RecordClaimEvidenceInput, ClaimEvidenceResult> {
  const runtime = commandRuntime(deps, EVIDENCE);
  const claims = deps.claims ?? createClaimRepository();
  const labelOf = deps.labelOf ?? outcomeLabelOf;
  const incidents = deps.incidents ?? createIncidentRepository();

  return Object.freeze({
    name: EVIDENCE,
    permission: CLAIM_PROGRESS,
    resource: () => undefined,
    handle(tx: Transaction, input: RecordClaimEvidenceInput): Promise<ClaimEvidenceResult> {
      const context: CommandLogContext = {};
      return runtime.observe(EVIDENCE, context, async () => {
        const fields = inputRecord(input, EVIDENCE);
        const actor = person(fields.actor, 'record-evidence');
        if (!isClaimEvidenceKind(fields.kind)) {
          throw new TypeError(`${EVIDENCE}: kind must be WORK_ORDER or INCIDENT`);
        }
        const requested = newClaimEvidence({
          claimId: fields.claimId,
          kind: fields.kind,
          referenceId: fields.referenceId,
          recordedBy: actor,
          operationId: fields.operationId,
        });
        context.claim_id = requested.claimId;
        const stored = await claims.findEvidenceByOperation(tx, requested.operationId);
        if (stored !== undefined) {
          if (!isSameEvidenceRequest(stored, requested)) {
            throw rejectedWrite(CLAIM_EVIDENCE_OPERATION_ID_CONSTRAINT);
          }
          const claim = await claims.load(tx, stored.claimId);
          if (claim === undefined) throw new Error(`${EVIDENCE}: the evidence's claim is gone`);
          context.replayed = true;
          return Object.freeze({
            claim: claimDto(claim, await labelOf(tx, claim)),
            evidence: claimEvidenceDto(stored),
            replayed: true,
          });
        }
        const claim = await claims.lock(tx, requested.claimId);
        if (claim === undefined) throw new AppError(CLAIM_NOT_FOUND);
        if (!acceptsEvidence(claim.status)) {
          throw new AppError(CLAIM_TRANSITION_INVALID, {
            details: { from: claim.status, operation: 'record-evidence' },
          });
        }
        if (requested.kind === 'INCIDENT') {
          const incident = await incidents.load(tx, requested.referenceId);
          if (incident === undefined) {
            throw new AppError(CLAIM_EVIDENCE_REFERENCE_UNKNOWN, { details: { kind: 'INCIDENT' } });
          }
          // review NOTE-1: as OpenClaim, an incident on the claim's own work order only
          if (incident.workOrderId !== claim.workOrderId)
            throw new AppError(CLAIM_INCIDENT_MISMATCH);
        }
        const existing = await claims.listEvidence(tx, claim.id);
        if (
          existing.some(
            (entry) => entry.kind === requested.kind && entry.referenceId === requested.referenceId,
          )
        ) {
          throw new AppError(CLAIM_EVIDENCE_ALREADY_RECORDED);
        }
        const evidence = await claims.appendEvidence(tx, requested);
        let current = claim;
        if (claim.status === 'OPEN') {
          const moved = await claims.advance(tx, {
            claimId: claim.id,
            from: 'OPEN',
            to: 'EVIDENCE_GATHERING',
            expectedVersion: claim.version,
            outcome: null,
            actor,
            operationId: requested.operationId,
          });
          if (moved === undefined) throw new Error(`${EVIDENCE}: the locked claim did not move`);
          current = moved.claim;
        }
        context.replayed = false;
        await runtime.audit(tx, {
          actor,
          action: 'risk.claim.evidence',
          resource: { type: 'claim', id: claim.id },
          before: { status: claim.status },
          after: {
            status: current.status,
            evidenceKind: evidence.kind,
            evidenceCount: existing.length + 1,
          },
        });
        return Object.freeze({
          claim: claimDto(current, null),
          evidence: claimEvidenceDto(evidence),
          replayed: false,
        });
      });
    },
  });
}

// ------------------------------------------------------------------------------------------------
// The four steps after the evidence

export interface ClaimStepInput {
  readonly claimId: string;
  /** The version the caller read (If-Match, FIX-API-004). */
  readonly expectedVersion: number;
  readonly operationId: string;
  readonly actor: unknown;
}

export interface DecideClaimInput extends ClaimStepInput {
  readonly outcomeCode: string;
  /**
   * The deployment environment from configuration (`APP_ENV`), passed by the route, never by a
   * client (founder round 25, OD-RISK-009-03; `relaxesProductionRules`). At run time anything but
   * `development` or `staging`, an absent value included, keeps the Production rule.
   */
  readonly environment: AppEnvironment;
}

interface StepSpec {
  readonly name: string;
  readonly operation: string;
  readonly from: ClaimStatus;
  readonly action: string;
  readonly permission: PermissionDefinition;
  readonly event?: 'decided' | 'closed';
}

function createStep<I extends ClaimStepInput>(
  spec: StepSpec,
  deps: ClaimCommandDeps,
  decide?: (
    tx: Transaction,
    claim: ClaimAggregate,
    actor: ClaimPerson,
    fields: Readonly<Record<string, unknown>>,
    now: Date,
  ) => Promise<{ readonly code: string; readonly policyVersionId: string }>,
): TrustRiskOperation<I, ClaimResult> {
  const runtime = commandRuntime(deps, spec.name);
  const outbox = outboxOf(deps, spec.name);
  const claims = deps.claims ?? createClaimRepository();
  const labelOf = deps.labelOf ?? outcomeLabelOf;
  const to = nextClaimStatus(spec.from);
  if (to === undefined) throw new Error(`${spec.name}: a step needs a next state`);

  return Object.freeze({
    name: spec.name,
    permission: spec.permission,
    resource: () => undefined,
    handle(tx: Transaction, input: I): Promise<ClaimResult> {
      const context: CommandLogContext = {};
      return runtime.observe(spec.name, context, async () => {
        const fields = inputRecord(input, spec.name);
        const actor = person(fields.actor, spec.operation);
        const claimId = inputId(fields.claimId, 'claimId', spec.name);
        const expectedVersion = inputVersion(fields.expectedVersion, spec.name);
        const operationId = inputId(fields.operationId, 'operationId', spec.name);
        if (decide !== undefined && !isClaimOutcomeCode(fields.outcomeCode)) {
          throw new TypeError(`${spec.name}: outcomeCode must be an upper-case token`);
        }
        context.claim_id = claimId;
        // the operation id first: a stored step of the same request is a replay, before any list read
        const stored = await claims.findTransitionByOperation(tx, operationId);
        if (stored !== undefined) {
          const claim =
            // review B-m2: the same step, from as well as to (a withdrawal also ends in CLOSED)
            stored.claimId === claimId &&
            stored.from === spec.from &&
            stored.to === to &&
            stored.actor.id === actor.id
              ? await claims.load(tx, claimId)
              : undefined;
          if (
            claim === undefined ||
            (decide !== undefined && claim.outcome?.code !== fields.outcomeCode)
          ) {
            throw rejectedWrite(CLAIM_TRANSITION_OPERATION_ID_CONSTRAINT);
          }
          context.replayed = true;
          return Object.freeze({
            claim: claimDto(claim, await labelOf(tx, claim)),
            replayed: true,
          });
        }
        const claim = await claims.lock(tx, claimId);
        if (claim === undefined) throw new AppError(CLAIM_NOT_FOUND);
        if (claim.version !== expectedVersion) {
          throw new AppError(VERSION_CONFLICT, { details: { current_version: claim.version } });
        }
        if (claim.status !== spec.from) {
          throw new AppError(CLAIM_TRANSITION_INVALID, {
            details: { from: claim.status, operation: spec.operation },
          });
        }
        const outcome =
          decide === undefined ? null : await decide(tx, claim, actor, fields, runtime.now());
        const moved = await claims.advance(tx, {
          claimId,
          from: spec.from,
          to,
          expectedVersion,
          outcome,
          actor,
          operationId,
        });
        if (moved === undefined) throw new Error(`${spec.name}: the locked claim did not move`);
        context.replayed = false;
        const label = await labelOf(tx, moved.claim);
        await runtime.audit(tx, {
          actor,
          action: spec.action,
          resource: { type: 'claim', id: claimId },
          before: { status: claim.status },
          after: {
            status: moved.claim.status,
            ...(decide === undefined
              ? {}
              : {
                  outcomeCode: moved.claim.outcome?.code ?? null,
                  policyName: CLAIM_OUTCOMES_POLICY_NAME,
                  policyVersion: label,
                }),
          },
        });
        if (spec.event === 'decided') {
          await outbox.append(
            tx,
            claimDecidedEvent(moved.claim, actor, moved.transition.occurredAt),
          );
        } else if (spec.event === 'closed') {
          await outbox.append(
            tx,
            claimClosedEvent(moved.claim, actor, moved.transition.occurredAt),
          );
        }
        return Object.freeze({ claim: claimDto(moved.claim, label), replayed: false });
      });
    },
  });
}

/** `SubmitClaimForReview` (D-2, by amendment): `EVIDENCE_GATHERING -> REVIEW`; audit `risk.claim.review`. */
export function createSubmitClaimForReview(
  deps: ClaimCommandDeps,
): TrustRiskOperation<ClaimStepInput, ClaimResult> {
  return createStep(
    {
      name: 'SubmitClaimForReview',
      operation: 'submit-review',
      from: 'EVIDENCE_GATHERING',
      action: 'risk.claim.review',
      permission: CLAIM_PROGRESS,
    },
    deps,
  );
}

/**
 * `DecideClaim` (D-3, D-5; founder round 25, OD-RISK-009-03): `REVIEW -> DECISION`. After the
 * version and state checks, in order: in Production the person who opened the claim may not decide
 * it (`CLAIM_DECISION_SEPARATION_REQUIRED`); in Development and Staging one person may do both, and
 * an unset or unknown environment is Production (`relaxesProductionRules`, fail closed); the approved
 * outcome list in force at the command instant (`readOutcomeList`, fail closed); the code must be on
 * it (`CLAIM_OUTCOME_NOT_LISTED`). The outcome and the list version are fixed on the claim; audit
 * `risk.claim.decide`; `CLAIM_DECIDED`.
 */
export function createDecideClaim(
  deps: ClaimCommandDeps,
): TrustRiskOperation<DecideClaimInput, ClaimResult> {
  const runtime = commandRuntime(deps, 'DecideClaim');
  const reads = deps.outcomeReads ?? productionOutcomeReads(runtime, deps);
  return createStep<DecideClaimInput>(
    {
      name: 'DecideClaim',
      operation: 'decide',
      from: 'REVIEW',
      action: 'risk.claim.decide',
      permission: CLAIM_DECIDE,
      event: 'decided',
    },
    deps,
    async (tx, claim, actor, fields, now) => {
      if (claim.openedBy.id === actor.id && !relaxesProductionRules(fields.environment)) {
        throw new AppError(CLAIM_DECISION_SEPARATION_REQUIRED);
      }
      const list = await readOutcomeList(reads(tx), now);
      const code = fields.outcomeCode as string;
      if (!list.codes.includes(code)) {
        throw new AppError(CLAIM_OUTCOME_NOT_LISTED, { details: { policy_version: list.label } });
      }
      return Object.freeze({ code, policyVersionId: list.policyVersionId });
    },
  );
}

/** `StartClaimRemediation` (D-2, by amendment): `DECISION -> REMEDIATION`; audit `risk.claim.remediation`. */
export function createStartClaimRemediation(
  deps: ClaimCommandDeps,
): TrustRiskOperation<ClaimStepInput, ClaimResult> {
  return createStep(
    {
      name: 'StartClaimRemediation',
      operation: 'start-remediation',
      from: 'DECISION',
      action: 'risk.claim.remediation',
      permission: CLAIM_PROGRESS,
    },
    deps,
  );
}

/** `CloseClaim` (D-2, by amendment): `REMEDIATION -> CLOSED`; audit `risk.claim.close`; `CLAIM_CLOSED`. */
export function createCloseClaim(
  deps: ClaimCommandDeps,
): TrustRiskOperation<ClaimStepInput, ClaimResult> {
  return createStep(
    {
      name: 'CloseClaim',
      operation: 'close',
      from: 'REMEDIATION',
      action: 'risk.claim.close',
      permission: CLAIM_PROGRESS,
      event: 'closed',
    },
    deps,
  );
}

// ------------------------------------------------------------------------------------------------
// WithdrawClaim (founder round 25, OD-RISK-009-04 option A; round 31, OD-RISK-009-05 option A)

export interface WithdrawClaimInput extends ClaimStepInput {
  /**
   * The deployment environment from configuration (`APP_ENV`), passed by the route, never by a
   * client. At run time anything but `development` or `staging`, an absent value included, keeps
   * the Production rule (the opener may not withdraw).
   */
  readonly environment: AppEnvironment;
}

const WITHDRAW = 'WithdrawClaim';

/**
 * `WithdrawClaim` (the withdrawal plan W-1 to W-9): a claim opened in error leaves the machine from
 * `OPEN` or `EVIDENCE_GATHERING` straight to `CLOSED`, with no outcome. In order: (1) a person; (2)
 * the input; (3) the operation id first: a stored withdrawal step of the same claim and person is a
 * replay (no audit, no event), the id used for anything else is `RISK_WRITE_REJECTED`; (4) the row
 * lock, `CLAIM_NOT_FOUND`, the version (`VERSION_CONFLICT`); (5) the state: anything but `OPEN` or
 * `EVIDENCE_GATHERING` is `CLAIM_TRANSITION_INVALID` (a claim in review or later is never withdrawn);
 * (6) in Production the person who opened the claim may not withdraw it
 * (`CLAIM_WITHDRAWAL_SEPARATION_REQUIRED`; `relaxesProductionRules`, fail closed). Then the step, the
 * audit row `risk.claim.withdraw` with the fixed reason, and `CLAIM_CLOSED` version 2
 * `WITHDRAWN_IN_ERROR`, on which Commerce releases the claim's payout hold. It records no free text.
 */
export function createWithdrawClaim(
  deps: ClaimCommandDeps,
): TrustRiskOperation<WithdrawClaimInput, ClaimResult> {
  const runtime = commandRuntime(deps, WITHDRAW);
  const outbox = outboxOf(deps, WITHDRAW);
  const claims = deps.claims ?? createClaimRepository();
  const labelOf = deps.labelOf ?? outcomeLabelOf;

  return Object.freeze({
    name: WITHDRAW,
    permission: CLAIM_PROGRESS,
    resource: () => undefined,
    handle(tx: Transaction, input: WithdrawClaimInput): Promise<ClaimResult> {
      const context: CommandLogContext = {};
      return runtime.observe(WITHDRAW, context, async () => {
        const fields = inputRecord(input, WITHDRAW);
        const actor = person(fields.actor, 'withdraw');
        const claimId = inputId(fields.claimId, 'claimId', WITHDRAW);
        const expectedVersion = inputVersion(fields.expectedVersion, WITHDRAW);
        const operationId = inputId(fields.operationId, 'operationId', WITHDRAW);
        context.claim_id = claimId;
        const stored = await claims.findTransitionByOperation(tx, operationId);
        if (stored !== undefined) {
          const claim =
            stored.claimId === claimId &&
            stored.to === 'CLOSED' &&
            isWithdrawable(stored.from) &&
            stored.actor.id === actor.id
              ? await claims.load(tx, claimId)
              : undefined;
          // no stored claim, or one with an outcome (a decided claim is never withdrawn)
          if (claim?.outcome !== null) {
            throw rejectedWrite(CLAIM_TRANSITION_OPERATION_ID_CONSTRAINT);
          }
          context.replayed = true;
          return Object.freeze({
            claim: claimDto(claim, await labelOf(tx, claim)),
            replayed: true,
          });
        }
        const claim = await claims.lock(tx, claimId);
        if (claim === undefined) throw new AppError(CLAIM_NOT_FOUND);
        if (claim.version !== expectedVersion) {
          throw new AppError(VERSION_CONFLICT, { details: { current_version: claim.version } });
        }
        const from = claim.status;
        if (!isWithdrawable(from)) {
          throw new AppError(CLAIM_TRANSITION_INVALID, {
            details: { from, operation: 'withdraw' },
          });
        }
        if (claim.openedBy.id === actor.id && !relaxesProductionRules(fields.environment)) {
          throw new AppError(CLAIM_WITHDRAWAL_SEPARATION_REQUIRED);
        }
        const moved = await claims.withdraw(tx, {
          claimId,
          from,
          expectedVersion,
          actor,
          operationId,
        });
        if (moved === undefined) throw new Error(`${WITHDRAW}: the locked claim did not move`);
        context.replayed = false;
        await runtime.audit(tx, {
          actor,
          action: 'risk.claim.withdraw',
          resource: { type: 'claim', id: claimId },
          before: { status: from },
          after: { status: moved.claim.status, closedReason: 'WITHDRAWN_IN_ERROR' },
        });
        await outbox.append(
          tx,
          claimWithdrawnEvent(moved.claim, actor, moved.transition.occurredAt),
        );
        return Object.freeze({ claim: claimDto(moved.claim, null), replayed: false });
      });
    },
  });
}
