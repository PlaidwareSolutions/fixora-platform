import type { AuditEventInput } from '@fixora/platform-audit';
import { type PermissionDefinition, definePermission } from '@fixora/platform-auth';
import { type Transaction, VERSION_CONFLICT } from '@fixora/platform-database';
import { AppError, isAppError } from '@fixora/platform-errors';
import { type Counter, type Logger, defineCounter } from '@fixora/platform-observability';
import type { Outbox, OutboxEventInput } from '@fixora/platform-outbox';
import type { ObjectStore } from '@fixora/platform-storage';
import { isRecord } from '@fixora/shared-types';

import type {
  AgreementAcceptanceRepository,
  ContractorRepository,
  CredentialRepository,
  OperationRepository,
  ReferenceRepository,
  ServiceZoneRepository,
  TechnicianAggregate,
  TechnicianRepository,
} from '../../domain/aggregates/model.js';
import {
  SUPPLY_IDEMPOTENCY_MISMATCH,
  SUPPLY_REFERENCE_RETIRED,
  SUPPLY_REQUEST_INVALID,
  SUPPLY_TECHNICIAN_NOT_FOUND,
} from '../../domain/errors/supply-errors.js';
import type { Decider, DecidingPerson, StepGate } from '../../domain/state-machines/guards.js';
import { isUuid } from '../../domain/value-objects/checks.js';
import type { ApplicationRepository } from '../../infrastructure/repositories/application-repository.js';
import type { BackgroundCheckPort } from '../ports/background-check.js';
import type { DeciderScopePort } from '../ports/decider-scope.js';
import type {
  EligibilityBlockPort,
  EligibilityRequirementsPort,
  ServiceAreaPort,
} from '../ports/eligibility.js';
import { type GatedStep, STEP_POLICY_NAMES, type StepGatePort } from '../ports/step-gate.js';
import type { EventContext } from './supply-events.js';
import type { TransitionService, TechnicianCommand } from './transition-service.js';
import type { TechnicianOperation } from '../../domain/state-machines/transitions.js';
import type { TechnicianOutcome } from './transition-service.js';

/**
 * What every command and query shares (FIX-SUP-002 decisions D1, D10, D11, D18): the runtime of
 * repositories, ports and clock, the audit write in the caller's transaction, the outcome counter
 * and the order of section 7. A command never opens or commits a transaction, never authorises
 * (the route's `access` declaration did, ADR-0011 S5), and lets every refusal propagate so the
 * caller's unit of work rolls back (FIX-SUP-003 D-10). It is given the caller as an object the
 * route built from the signed-in actor: no id of a person is read from a body.
 */
export const DOMAIN = 'marketplace-supply';

export const SUPPLY_COMMANDS_COUNTER = defineCounter({
  name: 'supply.commands',
  unit: '1',
  description: 'Marketplace Supply command outcomes by operation, result and error code.',
  labels: ['operation', 'result', 'error_code'],
});

export interface UserActor {
  readonly type: 'user';
  readonly userId: string;
}

/** OD-SUP-002-01: the evidence file types and size, undecided; `null` refuses every request. */
export interface EvidenceLimits {
  readonly allowedContentTypes: readonly string[];
  readonly maxSizeBytes: number;
}

export interface SupplyRuntime {
  readonly transitions: TransitionService;
  readonly technicians: TechnicianRepository;
  readonly credentials: CredentialRepository;
  readonly contractors: ContractorRepository;
  readonly agreements: AgreementAcceptanceRepository;
  /** OD-W3-01: the active agreement version label; `null` until counsel's wording is adopted. */
  readonly agreementVersion: () => string | null;
  readonly zones: ServiceZoneRepository;
  readonly reference: ReferenceRepository;
  readonly operations: OperationRepository;
  readonly app: ApplicationRepository;
  readonly deciderScope: DeciderScopePort;
  readonly stepGate: StepGatePort;
  readonly requirements: EligibilityRequirementsPort;
  readonly blocks: EligibilityBlockPort;
  readonly serviceArea: ServiceAreaPort;
  readonly backgroundCheck: BackgroundCheckPort;
  readonly store: ObjectStore | undefined;
  readonly evidenceLimits: EvidenceLimits | null;
  /** The process outbox: required, so a composition cannot drop events (FIX-SUP-004 D-13). */
  readonly outbox: Outbox;
  readonly logger: Logger;
  readonly counters: { readonly commands: Counter };
  readonly audit: (tx: Transaction, input: AuditEventInput) => Promise<unknown>;
  readonly clock: () => Date;
  readonly newId: () => string;
}

/** What a command returns: the DTO and the aggregate it concerns. */
export interface CommandResult<D> {
  readonly outcome: 'created' | 'changed' | 'unchanged';
  readonly aggregateId: string;
  readonly data: D;
}

export function requestInvalid(fields: readonly string[]): AppError {
  return new AppError(SUPPLY_REQUEST_INVALID, {
    details: { fields: [...new Set(fields)].sort() },
  });
}

/** A closed body: absent is empty; anything but a plain object or an unknown key is refused. */
export function readBody(
  body: unknown,
  allowed: readonly string[],
): Readonly<Record<string, unknown>> {
  if (body === undefined) return Object.freeze({});
  if (!isRecord(body) || Array.isArray(body)) throw requestInvalid(['body']);
  const unknown = Object.keys(body).filter((field) => !allowed.includes(field));
  if (unknown.length > 0) throw requestInvalid(['body']);
  return body;
}

export function readId(value: unknown, field: string): string {
  if (!isUuid(value)) throw requestInvalid([field]);
  return value;
}

export function assertUserActor(value: unknown, operation: string): UserActor {
  if (isRecord(value) && value.type === 'user' && isUuid(value.userId)) {
    return Object.freeze({ type: 'user', userId: value.userId });
  }
  throw new TypeError(`${operation}: actor must be { type: 'user', userId } with a uuid`);
}

export function auditActor(actor: UserActor): { type: 'user'; id: string } {
  return { type: 'user', id: actor.userId };
}

/** The envelope context of a user command's event (decision D-4): the caller, at the saved instant. */
export function eventContext(actor: UserActor, occurredAt: Date): EventContext {
  return { actor: { type: 'user', id: actor.userId }, occurredAt };
}

/**
 * Appends the events of a state change in the caller's transaction (FIX-SUP-004 D-1, D-13), after
 * the state change and its audit row. Nothing catches around it: a refused append (the outbox
 * validates the envelope against the registered contract first) throws, the request transaction
 * rolls back and the state change goes with it.
 */
export async function publishEvents(
  runtime: SupplyRuntime,
  tx: Transaction,
  events: readonly OutboxEventInput[],
): Promise<void> {
  for (const event of events) await runtime.outbox.append(tx, event);
}

/** Counts and logs the outcome of a command, whatever it was; telemetry never fails the work. */
export async function observed<T>(
  runtime: SupplyRuntime,
  operation: string,
  aggregateId: string | undefined,
  work: () => Promise<T>,
): Promise<T> {
  try {
    const result = await work();
    try {
      runtime.counters.commands.add(1, { operation, result: 'ok' });
      runtime.logger.info('supply command', {
        operation,
        result: 'ok',
        ...(aggregateId === undefined ? {} : { aggregate_id: aggregateId }),
      });
    } catch {
      // never fails the work it observes
    }
    return result;
  } catch (error) {
    try {
      runtime.counters.commands.add(1, {
        operation,
        result: 'refused',
        error_code: isAppError(error) ? error.code : 'INTERNAL',
      });
    } catch {
      // never fails the work it observes
    }
    throw error;
  }
}

// permissions -------------------------------------------------------------------------------------

/** The declaration of a Supply permission; the row it equals is in migration 0032. */
export interface SupplyPermission {
  readonly permission: PermissionDefinition;
  /** `organization` keys are decided from the organization the route resolved (R9); `null` keys are staff. */
  readonly resourceType: 'organization' | null;
}

function declare(
  key: string,
  description: string,
  resourceType: 'organization' | null,
): SupplyPermission {
  return Object.freeze({
    permission: definePermission({ key, owner: DOMAIN, description }),
    resourceType,
  });
}

// staff decisions: platform_admin only, platform-typed, mounted under /manage
export const CONTRACTOR_CREATE = declare('contractor.create', 'Create a contractor company.', null);
export const TECHNICIAN_STEP_CONFIRM = declare(
  'technician.step.confirm',
  'Confirm an onboarding step (identity, documents, training, sandbox) of a technician.',
  null,
);
export const TECHNICIAN_PAYMENT_READINESS_CONFIRM = declare(
  'technician.payment-readiness.confirm',
  'Record the manual confirmation of payment readiness of a technician.',
  null,
);
export const TECHNICIAN_APPROVE = declare(
  'technician.approve',
  'Approve a technician in review.',
  null,
);
export const TECHNICIAN_REJECT = declare(
  'technician.reject',
  'Reject a technician in review.',
  null,
);
export const TECHNICIAN_ACTIVATE = declare(
  'technician.activate',
  'Activate an approved technician.',
  null,
);
export const TECHNICIAN_SUSPEND = declare('technician.suspend', 'Suspend a technician.', null);
export const CREDENTIAL_VERIFY = declare(
  'credential.verify',
  'Start the verification of a credential and verify it.',
  null,
);
export const CREDENTIAL_REJECT = declare('credential.reject', 'Reject a credential.', null);
export const BACKGROUND_CHECK_RECORD = declare(
  'background-check.record',
  'Record the outcome of a background check of a technician.',
  null,
);
// FIX-SUP-006: the reference data and the post-review skill change, platform_admin only (D-5 of the
// exit-readiness plan); the seed rows are in the identity-supply-reference-permissions migration
export const TRADE_MANAGE = declare(
  'trade.manage',
  'Create or retire a trade or a skill of a trade, and read the trades with their skills.',
  null,
);
/**
 * FIX-SUP-007 (plan D-1): the reviewer's reads, the technician activation review queue and a
 * credential's evidence through short-lived signed links (every evidence read audited). Staff only;
 * `platform_admin` until FIX-ID-009 seeds `ops_agent` (OD-W8-03 B); the seed row is in migration 0091.
 */
export const CREDENTIAL_REVIEW_READ = declare(
  'credential.review.read',
  "Read the technician activation review queue and a credential's evidence through short-lived links, audited.",
  null,
);
export const TECHNICIAN_AVAILABILITY_OVERRIDE = declare(
  'technician.availability.override',
  "Replace a technician's availability as the audited staff fallback (OD-W4-11 A).",
  null,
);
export const TECHNICIAN_SKILLS_REVISE = declare(
  'technician.skills.revise',
  'Replace the skills of a technician in review or later, independently of its company, with a reason.',
  null,
);

// contractor administrators (and staff): organization-typed
export const CONTRACTOR_READ = declare(
  'contractor.read',
  'Read a contractor company.',
  'organization',
);
export const CONTRACTOR_UPDATE = declare(
  'contractor.update',
  'Edit the business profile of a contractor company.',
  'organization',
);
export const CONTRACTOR_AGREEMENT_ACCEPT = declare(
  'contractor.agreement.accept',
  'Record that the contractor company accepted the active agreement version.',
  'organization',
);
/**
 * FIX-CON-009 (plan D-5; lead ruling on B-1, 2026-11-27): the company's own job report (counts and
 * statuses only, OD-W5-15 A). Held by `contractor_admin` only: staff do not read it until a staff
 * grant is decided with the Wave 8 Operations work (the 0039 precedent of `contractor.agreement.accept`).
 */
export const CONTRACTOR_JOB_REPORT_READ = declare(
  'contractor.job-report.read',
  "Read the counts and statuses of the contractor company's own assignments and work orders.",
  'organization',
);
export const TECHNICIAN_INVITE = declare(
  'technician.invite',
  'Add an invited technician to a contractor.',
  'organization',
);
export const TECHNICIAN_READ = declare(
  'technician.read',
  'Read a technician of a contractor: status, skills, availability, zones.',
  'organization',
);
export const TECHNICIAN_DEACTIVATE = declare(
  'technician.deactivate',
  'End a technician of a contractor.',
  'organization',
);
export const TECHNICIAN_SKILLS_SET = declare(
  'technician.skills.set',
  'Set the skills of a technician of a contractor.',
  'organization',
);
/**
 * Retired by FIX-SUP-006 review m2 (OD-W4-11 A: the technician sets their own; option C "both" was
 * rejected). The one route that names it (`setTechnicianAvailability`, kept so the published contract
 * does not break) resolves no organization, so these 0032 grants, which a migration cannot delete
 * (DATA-002 M7), decide nothing.
 */
export const TECHNICIAN_AVAILABILITY_SET = declare(
  'technician.availability.set',
  'Retired: no route authorises it since FIX-SUP-006 (the technician sets their own availability).',
  'organization',
);
export const SERVICE_ZONE_SET = declare(
  'service-zone.set',
  'Set the service zones of a contractor or one of its technicians.',
  'organization',
);
export const CREDENTIAL_SUBMIT = declare(
  'credential.submit',
  'Submit a credential or record insurance for a contractor or its technician.',
  'organization',
);
export const CREDENTIAL_READ = declare(
  'credential.read',
  'Read the status of a credential of a contractor.',
  'organization',
);
export const CREDENTIAL_EVIDENCE_UPLOAD = declare(
  'credential.evidence.upload',
  'Request and confirm the document upload of a credential.',
  'organization',
);
export const TECHNICIAN_ELIGIBILITY_READ = declare(
  'technician.eligibility.read',
  'Read the eligibility of a technician of a contractor.',
  'organization',
);

// the technician themself (technician role): organization-typed, the caller must be the technician
export const TECHNICIAN_SELF_PROFILE_CREATE = declare(
  'technician.self.profile.create',
  'Start my own technician profile from an invitation.',
  'organization',
);
export const TECHNICIAN_SELF_PROFILE_SUBMIT = declare(
  'technician.self.profile.submit',
  'Submit my own technician profile.',
  'organization',
);
export const TECHNICIAN_SELF_READ = declare(
  'technician.self.read',
  'Read my own technician record.',
  'organization',
);
// FIX-SUP-006 (OD-W4-11 A): the technician's own availability; the route resolves the organization
// only when the technician record in the path is the caller's own
export const TECHNICIAN_SELF_AVAILABILITY_READ = declare(
  'technician.self.availability.read',
  'Read my own availability.',
  'organization',
);
export const TECHNICIAN_SELF_AVAILABILITY_SET = declare(
  'technician.self.availability.set',
  'Replace my own availability.',
  'organization',
);
// FIX-TECH-014: the technician's own credential status (their credentials, eligibility and account
// status in one snapshot); the route resolves the organization only for the caller's own record
export const TECHNICIAN_SELF_CREDENTIALS_READ = declare(
  'technician.self.credentials.read',
  'Read my own credential status and eligibility.',
  'organization',
);

export const SUPPLY_PERMISSIONS: readonly SupplyPermission[] = Object.freeze([
  CONTRACTOR_CREATE,
  TECHNICIAN_STEP_CONFIRM,
  TECHNICIAN_PAYMENT_READINESS_CONFIRM,
  TECHNICIAN_APPROVE,
  TECHNICIAN_REJECT,
  TECHNICIAN_ACTIVATE,
  TECHNICIAN_SUSPEND,
  CREDENTIAL_VERIFY,
  CREDENTIAL_REJECT,
  BACKGROUND_CHECK_RECORD,
  CONTRACTOR_READ,
  CONTRACTOR_UPDATE,
  CONTRACTOR_AGREEMENT_ACCEPT,
  CONTRACTOR_JOB_REPORT_READ,
  TECHNICIAN_INVITE,
  TECHNICIAN_READ,
  TECHNICIAN_DEACTIVATE,
  TECHNICIAN_SKILLS_SET,
  TECHNICIAN_AVAILABILITY_SET,
  SERVICE_ZONE_SET,
  CREDENTIAL_SUBMIT,
  CREDENTIAL_READ,
  CREDENTIAL_EVIDENCE_UPLOAD,
  TECHNICIAN_ELIGIBILITY_READ,
  TECHNICIAN_SELF_PROFILE_CREATE,
  TECHNICIAN_SELF_PROFILE_SUBMIT,
  TECHNICIAN_SELF_READ,
  TRADE_MANAGE,
  TECHNICIAN_SKILLS_REVISE,
  TECHNICIAN_AVAILABILITY_OVERRIDE,
  TECHNICIAN_SELF_AVAILABILITY_READ,
  TECHNICIAN_SELF_AVAILABILITY_SET,
  TECHNICIAN_SELF_CREDENTIALS_READ,
  CREDENTIAL_REVIEW_READ,
]);

// ports as the commands use them ------------------------------------------------------------------

/**
 * The decider of invariant 4 for a person (decision D4): their active memberships from Identity. A
 * rejected read, or an answer that is not a list of ids, is `null`: an unknown scope, which G-3
 * refuses (ADR-0011 S6). The same for whoever proposed and approved the decision, when it is an approved
 * manual action (G-OPS-006-4).
 */
export async function deciderFor(
  runtime: SupplyRuntime,
  actor: UserActor,
  alsoDecidedBy: readonly string[] = [],
): Promise<Decider> {
  const decider = await decidingPerson(runtime, actor.userId);
  const others: DecidingPerson[] = [];
  for (const id of new Set(alsoDecidedBy.map((one) => readId(one, 'also_decided_by')))) {
    if (id !== actor.userId) others.push(await decidingPerson(runtime, id));
  }
  return others.length === 0
    ? decider
    : Object.freeze({ ...decider, alsoDecidedBy: Object.freeze(others) });
}

async function decidingPerson(runtime: SupplyRuntime, userId: string): Promise<DecidingPerson> {
  let contractorIds: readonly string[] | null = null;
  try {
    const answer = await runtime.deciderScope.contractorIdsOf(userId);
    if (Array.isArray(answer) && answer.every(isUuid)) contractorIds = Object.freeze([...answer]);
  } catch {
    contractorIds = null;
  }
  return Object.freeze({ userId, contractorIds });
}

/** An `UNDETERMINED` gate for a step: what a failed or malformed port answer becomes (decision D5). */
function undetermined(step: GatedStep, technicianId: string): StepGate {
  return Object.freeze({
    step,
    technicianId,
    policyName: STEP_POLICY_NAMES[step],
    policyVersion: 1,
    decision: 'UNDETERMINED',
    reasonCodes: Object.freeze([]),
  });
}

/**
 * Obtains the gate of a step from the port (decision D5). The policy behind it must be the one for
 * the step (the review note of FIX-SUP-003): any other name, a throw, a malformed version, `review`,
 * is undetermined and goes to a person.
 */
export async function obtainGate(
  runtime: SupplyRuntime,
  input: {
    readonly step: GatedStep;
    readonly technicianId: string;
    readonly contractorId: string;
    readonly actor: UserActor;
    readonly operationId: string;
  },
): Promise<StepGate> {
  const policyName = STEP_POLICY_NAMES[input.step];
  try {
    const answer = await runtime.stepGate.evaluate({
      step: input.step,
      policyName,
      technicianId: input.technicianId,
      contractorId: input.contractorId,
      actorUserId: input.actor.userId,
      operationId: input.operationId,
    });
    if (
      !isRecord(answer) ||
      answer.policyName !== policyName ||
      typeof answer.policyVersion !== 'number' ||
      !Number.isSafeInteger(answer.policyVersion) ||
      answer.policyVersion < 1 ||
      !Array.isArray(answer.reasonCodes)
    ) {
      return undetermined(input.step, input.technicianId);
    }
    const decision =
      answer.outcome === 'allow'
        ? 'SATISFIED'
        : answer.outcome === 'deny'
          ? 'NOT_SATISFIED'
          : 'UNDETERMINED';
    return Object.freeze({
      step: input.step,
      technicianId: input.technicianId,
      policyName,
      policyVersion: answer.policyVersion,
      decision,
      reasonCodes: Object.freeze([...(answer.reasonCodes as readonly string[])]),
    });
  } catch {
    return undetermined(input.step, input.technicianId);
  }
}

// the order of section 7 -----------------------------------------------------------------------------

export interface TechnicianRun {
  readonly technicianId: string;
  readonly operationId: string;
  readonly expectedVersion: number;
  readonly operation: TechnicianOperation;
  /** Checks that must not run on a replay (state the first run already moved past). */
  readonly prepare?: (aggregate: TechnicianAggregate) => void | Promise<void>;
  /**
   * The command, built after the version check: ports and policy are read here. Called with
   * `undefined` on a replay, which reads nothing and builds a command the service will not apply.
   */
  readonly command: (aggregate: TechnicianAggregate | undefined) => Promise<TechnicianCommand>;
}

/**
 * authenticate (the route) -> authorize (the route) -> load -> version and idempotency -> policy ->
 * invariants -> mutate -> persist (the service). A replay of a committed operation id skips the load
 * checks and every port, and the service returns the aggregate as it now is. A stale version is
 * `VERSION_CONFLICT` before any port is asked.
 */
export async function runTechnician(
  runtime: SupplyRuntime,
  tx: Transaction,
  run: TechnicianRun,
): Promise<{
  readonly outcome: TechnicianOutcome;
  readonly before: TechnicianAggregate | undefined;
}> {
  const prior = await runtime.operations.commandOf(
    tx,
    { type: 'Technician', id: run.technicianId },
    run.operationId,
  );
  let before: TechnicianAggregate | undefined;
  if (prior === undefined) {
    before = await runtime.technicians.loadTechnician(tx, run.technicianId);
    if (before === undefined) throw new AppError(SUPPLY_TECHNICIAN_NOT_FOUND);
    if (before.technician.version !== run.expectedVersion) {
      throw new AppError(VERSION_CONFLICT, {
        details: { current_version: before.technician.version },
      });
    }
    await run.prepare?.(before);
  }
  const command = await run.command(before);
  const outcome = await runtime.transitions.runTechnician(tx, {
    technicianId: run.technicianId,
    operationId: run.operationId,
    expectedVersion: run.expectedVersion,
    command,
  });
  return { outcome, before };
}

export function expectedVersionOf(body: Readonly<Record<string, unknown>>): number {
  const value = body.expected_version;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw requestInvalid(['expected_version']);
  }
  return value;
}

/**
 * A caller-supplied reason code (upper-case token), the shape of every stored decision reason. With
 * `allowed`, the code must also be one of that approved list (founder round 34 item 4, G-OPSW-007-1
 * option A); a code outside it is refused exactly as a malformed one.
 */
export function readReasonCode(
  body: Readonly<Record<string, unknown>>,
  allowed?: readonly string[],
): string {
  const value = body.reason_code;
  if (
    typeof value !== 'string' ||
    !/^[A-Z][A-Z0-9_]{0,63}$/.test(value) ||
    (allowed !== undefined && !allowed.includes(value))
  ) {
    throw requestInvalid(['reason_code']);
  }
  return value;
}

/**
 * Records `(aggregate, operationId)` for the commands that do not go through the transition service
 * (the replace commands). `true` when the operation is new; `false` on a replay of a committed one;
 * the same id for another command is `SUPPLY_IDEMPOTENCY_MISMATCH`.
 */
export async function claimOperation(
  runtime: SupplyRuntime,
  tx: Transaction,
  aggregate: { readonly type: 'Contractor' | 'Technician' | 'Credential'; readonly id: string },
  operationId: string,
  command: string,
): Promise<boolean> {
  const { recorded } = await runtime.operations.recordOperation(
    tx,
    aggregate,
    operationId,
    command,
  );
  if (recorded) return true;
  const prior = await runtime.operations.commandOf(tx, aggregate, operationId);
  if (prior !== command) throw new AppError(SUPPLY_IDEMPOTENCY_MISMATCH);
  return false;
}

export function staleVersion(currentVersion: number): AppError {
  return new AppError(VERSION_CONFLICT, { details: { current_version: currentVersion } });
}

/** A uuid list from a body field: distinct-able, bounded (an implementation safety bound, not policy). */
export const MAX_LIST_ITEMS = 200;
export function readUuidList(value: unknown, field: string): readonly string[] {
  if (!Array.isArray(value) || value.length > MAX_LIST_ITEMS) throw requestInvalid([field]);
  const copy = Array.from(value as readonly unknown[]);
  if (!copy.every(isUuid)) throw requestInvalid([field]);
  return Object.freeze([...new Set(copy)]);
}

/**
 * FIX-SUP-007 (OD-W8-23 A, plan D-7): a retired trade or skill is refused as a **new** choice. The ids
 * the record already holds (`kept`) may stay on a replace, so a company or technician can still change
 * the rest of a set without losing history; any other retired id is `SUPPLY_REFERENCE_RETIRED`. Run
 * after the existence check, before the write.
 */
export async function refuseNewlyChosenRetired(
  runtime: SupplyRuntime,
  tx: Transaction,
  input: {
    readonly kind: 'skill' | 'trade';
    readonly ids: readonly string[];
    readonly kept: readonly string[];
    readonly field: string;
  },
): Promise<void> {
  const kept = new Set(input.kept);
  const added = [...new Set(input.ids)].filter((id) => !kept.has(id));
  if (added.length === 0) return;
  const retired =
    input.kind === 'skill'
      ? await runtime.app.retiredSkillIds(tx, added)
      : await runtime.app.retiredTradeIds(tx, added);
  if (retired.size > 0) {
    throw new AppError(SUPPLY_REFERENCE_RETIRED, { details: { fields: [input.field] } });
  }
}
