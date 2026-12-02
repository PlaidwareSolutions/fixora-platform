/**
 * @fixora/domain-marketplace-supply/application - the composition-root entry (`./application`).
 *
 * FIX-SUP-002 decision D1, in the FIX-DIAG-002 and FIX-RISK-005 pattern: the commands run in the
 * caller's request transaction (FIX-API-003 D2), so they cannot sit behind the cross-domain facade
 * of `public.ts`, which never accepts a `Transaction` (ADR-0011 T2). Imported only by the bootstraps
 * and route modules of `apps/*` (`ARCH_DOMAIN_APPLICATION_IMPORT`); a route module reaches one
 * domain's application entry at most (`ARCH_ROUTE_SINGLE_APPLICATION`). Commands take `(tx, input)`;
 * queries read on their own transaction. Authorisation happens before, at the route's `access`
 * declaration (ADR-0011 S5), with the organization resolved from the resource (FIX-ID-007 H-3).
 * Nothing here exports a repository. Since FIX-SUP-004 the commands append the Supply events through
 * the required `outbox` in the transaction of their state change, and `createSupplyWorker` is the
 * worker side: the scans, the recalculation job and the consumers.
 */
import { recordAuditEvent } from '@fixora/platform-audit';
import { SYSTEM_ACTORS, type SystemActorRegistry } from '@fixora/platform-events';
import { RETENTION_CLASSES, type RetentionRegistry } from '@fixora/platform-retention';
import type { AuditEventInput } from '@fixora/platform-audit';
import type { Database, Transaction } from '@fixora/platform-database';
import type { Logger, Telemetry } from '@fixora/platform-observability';
import type { Outbox } from '@fixora/platform-outbox';
import type { ObjectStore } from '@fixora/platform-storage';
import { isRecord } from '@fixora/shared-types';
import type { EventConsumer } from '@fixora/platform-idempotency';
import type { ScheduledJob } from '@fixora/platform-scheduler';
import { defineCounter } from '@fixora/platform-observability';

import {
  approveTechnician,
  assignTechnicianSkills,
  confirmOnboardingStep,
  confirmPaymentReadiness,
  activateTechnician,
  createTechnicianProfile,
  deactivateTechnician,
  recordBackgroundCheck,
  rejectTechnician,
  reviseTechnicianSkills,
  setMyAvailability,
  setTechnicianAvailability,
  submitTechnicianProfile,
  suspendTechnician,
} from '../application/commands/technician-commands.js';
import {
  acceptContractorAgreement,
  inviteTechnician,
  createContractor,
  setServiceZones,
  updateContractorProfile,
} from '../application/commands/contractor-commands.js';
import {
  createSkill,
  createTrade,
  retireSkill,
  retireTrade,
} from '../application/commands/reference-commands.js';
import {
  confirmCredentialEvidenceUpload,
  recordInsurance,
  rejectCredential,
  requestCredentialEvidenceUpload,
  startCredentialVerification,
  submitCredential,
  verifyCredential,
} from '../application/commands/credential-commands.js';
import {
  type EvidenceLimits,
  SUPPLY_COMMANDS_COUNTER,
  SUPPLY_PERMISSIONS,
  type SupplyRuntime,
  DOMAIN,
} from '../application/commands/runtime.js';
import { createSupplyTransitionService } from '../application/commands/transition-service.js';
import type { BackgroundCheckPort } from '../application/ports/background-check.js';
import type { DeciderScopePort } from '../application/ports/decider-scope.js';
import type {
  EligibilityBlockPort,
  EligibilityRequirementsPort,
  ServiceAreaPort,
} from '../application/ports/eligibility.js';
import type { StepGatePort } from '../application/ports/step-gate.js';
import { createRecalculationTriggerConsumers } from '../application/commands/recalculation-triggers.js';
import { createClaimOpenedConsumer } from '../application/commands/claim-opened-consumer.js';
import { createSupplyHeldReportConsumer } from '../application/commands/erasure-held-report.js';
import {
  type EligibilityRecalculationSettings,
  createEligibilityRecalculationJob,
} from '../application/commands/eligibility-recalculation.js';
import {
  type ExpirationScanSettings,
  createCredentialExpirationScan,
  createInsuranceExpirationScan,
} from '../application/commands/expiration-scan.js';
import type { SupplyJobRuntime } from '../application/commands/job-runtime.js';
import { createSupplyQueries } from '../application/queries/supply-queries.js';
import { jobRepository } from '../infrastructure/repositories/job-repository.js';
import { agreementAcceptanceRepository } from '../infrastructure/repositories/agreement-repository.js';
import { contractorRepository } from '../infrastructure/repositories/contractor-repository.js';
import { applicationRepository } from '../infrastructure/repositories/application-repository.js';
import { credentialRepository } from '../infrastructure/repositories/credential-repository.js';
import { operationRepository } from '../infrastructure/repositories/operation-repository.js';
import { referenceRepository } from '../infrastructure/repositories/reference-repository.js';
import { serviceZoneRepository } from '../infrastructure/repositories/service-zone-repository.js';
import { technicianRepository } from '../infrastructure/repositories/technician-repository.js';

export {
  ACCOUNT_ERASURE_HELD_ACTION,
  ACCOUNT_ERASURE_HELD_REPORT,
  SUPPLY_HELD_REPORT_CONSUMER,
  SUPPLY_HELD_REPORT_INTENT_CLAIM,
  supplyHeldReport,
} from '../application/commands/erasure-held-report.js';
export type { HeldReport, HeldTable } from '../application/commands/erasure-held-report.js';
export type {
  CommandResult,
  EvidenceLimits,
  SupplyPermission,
  UserActor,
} from '../application/commands/runtime.js';
export {
  BACKGROUND_CHECK_RECORD,
  CONTRACTOR_AGREEMENT_ACCEPT,
  CONTRACTOR_CREATE,
  CONTRACTOR_JOB_REPORT_READ,
  CONTRACTOR_READ,
  CONTRACTOR_UPDATE,
  CREDENTIAL_EVIDENCE_UPLOAD,
  CREDENTIAL_READ,
  CREDENTIAL_REJECT,
  CREDENTIAL_REVIEW_READ,
  CREDENTIAL_SUBMIT,
  CREDENTIAL_VERIFY,
  SERVICE_ZONE_SET,
  SUPPLY_PERMISSIONS,
  TECHNICIAN_ACTIVATE,
  TECHNICIAN_APPROVE,
  TECHNICIAN_AVAILABILITY_OVERRIDE,
  TECHNICIAN_AVAILABILITY_SET,
  TECHNICIAN_DEACTIVATE,
  TECHNICIAN_ELIGIBILITY_READ,
  TECHNICIAN_INVITE,
  TECHNICIAN_PAYMENT_READINESS_CONFIRM,
  TECHNICIAN_READ,
  TECHNICIAN_REJECT,
  TECHNICIAN_SELF_PROFILE_CREATE,
  TECHNICIAN_SELF_PROFILE_SUBMIT,
  TECHNICIAN_SELF_AVAILABILITY_READ,
  TECHNICIAN_SELF_AVAILABILITY_SET,
  TECHNICIAN_SELF_CREDENTIALS_READ,
  TECHNICIAN_SELF_READ,
  TECHNICIAN_SKILLS_REVISE,
  TECHNICIAN_SKILLS_SET,
  TECHNICIAN_STEP_CONFIRM,
  TECHNICIAN_SUSPEND,
  TRADE_MANAGE,
} from '../application/commands/runtime.js';
// FIX-OPS-006 D-4: the reject's closed list, read by the manual-action composition (as the takeover's is)
export { CREDENTIAL_REJECTION_REASONS } from '../domain/value-objects/staff-reasons.js';
export {
  ACTIVATION_REVIEW_STATUSES,
  CREDENTIAL_EVIDENCE_LINK_SECONDS,
  CREDENTIAL_REVIEW_STATUSES,
} from '../application/queries/reviewer-reads.js';
export {
  ONBOARDING_STEPS,
  SELF_AVAILABILITY_CLOSED,
  SKILLS_REVISABLE,
} from '../application/commands/technician-commands.js';
export {
  PAYMENT_MANUAL_POLICY_NAME,
  PAYMENT_MANUAL_POLICY_VERSION,
  STEP_POLICY_NAMES,
  GATED_STEPS,
} from '../application/ports/step-gate.js';
export type {
  GatedStep,
  StepGateAnswer,
  StepGatePort,
  StepGateRequest,
} from '../application/ports/step-gate.js';
export type { DeciderScopePort } from '../application/ports/decider-scope.js';
// the five onboarding step policies (OD-W3-10): structure only, every value is a policy version's
export {
  contextSchema as onboardingIdentityContextSchema,
  onboardingIdentityPolicy,
} from '../policies/onboarding-identity.js';
export {
  contextSchema as onboardingDocumentsContextSchema,
  onboardingDocumentsPolicy,
} from '../policies/onboarding-documents.js';
export {
  contextSchema as onboardingTrainingContextSchema,
  onboardingTrainingPolicy,
} from '../policies/onboarding-training.js';
export {
  contextSchema as onboardingSandboxContextSchema,
  onboardingSandboxPolicy,
} from '../policies/onboarding-sandbox.js';
export {
  contextSchema as onboardingApprovalContextSchema,
  onboardingApprovalPolicy,
} from '../policies/onboarding-approval.js';
export type {
  EligibilityBlockPort,
  EligibilityRequirementsPort,
  ServiceAreaPort,
  TechnicianRef,
} from '../application/ports/eligibility.js';
export {
  NO_REQUIREMENTS,
  UNKNOWN_BLOCK_STATE,
  UNKNOWN_SERVICE_AREA,
} from '../application/ports/eligibility.js';
export {
  SUPPLY_AGGREGATE_OPERATION_CLASS_ID,
  SUPPLY_AGGREGATE_OPERATION_RETENTION,
  createSupplyAggregateOperationRetention,
} from '../application/commands/retention.js';
export type { ExpirationScanSettings } from '../application/commands/expiration-scan.js';
export type { EligibilityRecalculationSettings } from '../application/commands/eligibility-recalculation.js';
export {
  CREDENTIAL_EXPIRATION_SCAN_ACTOR_KEY,
  CREDENTIAL_EXPIRATION_SCAN_JOB_NAME,
  INSURANCE_EXPIRATION_SCAN_ACTOR_KEY,
  INSURANCE_EXPIRATION_SCAN_JOB_NAME,
} from '../application/commands/expiration-scan.js';
export { ELIGIBILITY_RECALCULATION_JOB_NAME } from '../application/commands/eligibility-recalculation.js';
export {
  ELIGIBILITY_BLOCK_CLEARED_CONSUMER,
  ELIGIBILITY_BLOCK_CREATED_CONSUMER,
  POLICY_VERSION_ACTIVATED_CONSUMER,
} from '../application/commands/recalculation-triggers.js';
export { CLAIM_OPENED_CONSUMER } from '../application/commands/claim-opened-consumer.js';
export {
  createFakeBackgroundCheckPort,
  refusingBackgroundCheckPort,
} from '../application/ports/background-check.js';
export type {
  BackgroundCheckPort,
  BackgroundCheckReading,
} from '../application/ports/background-check.js';
export type { EligibilityRequirements } from '../domain/state-machines/eligibility.js';
export type * from '../application/queries/dto.js';
export type { ContractorDto, CredentialDto, TechnicianDto } from '../domain/aggregates/dto.js';
export type { SupplyQueries } from '../application/queries/supply-queries.js';
export {
  SUPPLY_APPLICATION_ERRORS,
  SUPPLY_ERRORS,
  SUPPLY_TRANSITION_ERRORS,
} from '../domain/errors/supply-errors.js';

export interface SupplyApplicationOptions {
  /** The request pool: the queries read here, each in its own transaction. */
  readonly database: Database;
  readonly logger: Logger;
  readonly telemetry: Telemetry;
  readonly deciderScope: DeciderScopePort;
  readonly stepGate: StepGatePort;
  readonly requirements: EligibilityRequirementsPort;
  readonly blocks: EligibilityBlockPort;
  readonly serviceArea: ServiceAreaPort;
  readonly backgroundCheck: BackgroundCheckPort;
  /**
   * The transactional outbox the commands append their canonical events through
   * (`createOutbox({ contracts: loadEventContracts(...) })`). Required: an optional outbox would let
   * a composition drop events silently (FIX-SUP-004 D-13; FIX-DIAG-004 D-8).
   */
  readonly outbox: Outbox;
  /** Composed only where a deployment wires the storage section; absent, evidence is refused. */
  readonly objectStore?: ObjectStore;
  /** OD-SUP-002-01: absent or `null` until the founder decides; every upload request is refused. */
  readonly evidenceLimits?: EvidenceLimits | null;
  /**
   * OD-W3-01: the label of the active contractor agreement version. Absent until counsel answers and
   * a later requirement adopts the wording; with none, every acceptance is refused and the agreement
   * reads as not available (fail closed). Neither deployable composes it today.
   */
  readonly agreementVersion?: () => string | null;
  /** Test-only. */
  readonly clock?: () => Date;
  /** Test-only. */
  readonly audit?: (tx: Transaction, input: AuditEventInput) => Promise<unknown>;
}

type Bound<I, R> = (tx: Transaction, input: I) => Promise<R>;

function bind<I, R>(
  runtime: SupplyRuntime,
  fn: (runtime: SupplyRuntime, tx: Transaction, input: I) => Promise<R>,
): Bound<I, R> {
  return (tx, input) => fn(runtime, tx, input);
}

function assertPort(value: unknown, method: string, name: string): void {
  if (!isRecord(value) || typeof value[method] !== 'function') {
    throw new TypeError(`createSupplyApplication: ${name} must provide ${method}`);
  }
}

export function createSupplyApplication(options: SupplyApplicationOptions) {
  const owner = 'createSupplyApplication';
  if (!isRecord(options)) throw new TypeError(`${owner}: options must be an object`);
  const { database, logger, telemetry } = options;
  if (!isRecord(database) || typeof database.transaction !== 'function') {
    throw new TypeError(`${owner}: database must be a Database`);
  }
  assertPort(options.deciderScope, 'contractorIdsOf', 'deciderScope');
  assertPort(options.stepGate, 'evaluate', 'stepGate');
  assertPort(options.requirements, 'requirementsFor', 'requirements');
  assertPort(options.blocks, 'blockStateOf', 'blocks');
  assertPort(options.serviceArea, 'coverageOf', 'serviceArea');
  assertPort(options.backgroundCheck, 'readOutcome', 'backgroundCheck');
  assertPort(options.outbox, 'append', 'outbox');
  const clock = options.clock ?? (() => new Date());
  const transitions = createSupplyTransitionService({
    technicians: technicianRepository,
    credentials: credentialRepository,
    operations: operationRepository,
    telemetry,
    clock,
  });
  const runtime: SupplyRuntime = Object.freeze({
    transitions,
    technicians: technicianRepository,
    credentials: credentialRepository,
    contractors: contractorRepository,
    agreements: agreementAcceptanceRepository,
    agreementVersion: options.agreementVersion ?? (() => null),
    zones: serviceZoneRepository,
    reference: referenceRepository,
    operations: operationRepository,
    app: applicationRepository,
    deciderScope: options.deciderScope,
    stepGate: options.stepGate,
    requirements: options.requirements,
    blocks: options.blocks,
    serviceArea: options.serviceArea,
    backgroundCheck: options.backgroundCheck,
    outbox: options.outbox,
    store: options.objectStore,
    evidenceLimits: options.evidenceLimits ?? null,
    logger: logger.child({ domain: DOMAIN }),
    counters: Object.freeze({ commands: telemetry.counter(SUPPLY_COMMANDS_COUNTER) }),
    audit: options.audit ?? recordAuditEvent,
    clock,
    newId: () => crypto.randomUUID(),
  });
  const commands = Object.freeze({
    createContractor: bind(runtime, createContractor),
    updateContractorProfile: bind(runtime, updateContractorProfile),
    acceptContractorAgreement: bind(runtime, acceptContractorAgreement),
    inviteTechnician: bind(runtime, inviteTechnician),
    createTechnicianProfile: bind(runtime, createTechnicianProfile),
    submitTechnicianProfile: bind(runtime, submitTechnicianProfile),
    confirmOnboardingStep: bind(runtime, confirmOnboardingStep),
    confirmPaymentReadiness: bind(runtime, confirmPaymentReadiness),
    approveTechnician: bind(runtime, approveTechnician),
    rejectTechnician: bind(runtime, rejectTechnician),
    activateTechnician: bind(runtime, activateTechnician),
    suspendTechnician: bind(runtime, suspendTechnician),
    deactivateTechnician: bind(runtime, deactivateTechnician),
    assignTechnicianSkills: bind(runtime, assignTechnicianSkills),
    reviseTechnicianSkills: bind(runtime, reviseTechnicianSkills),
    setTechnicianAvailability: bind(runtime, setTechnicianAvailability),
    setMyAvailability: bind(runtime, setMyAvailability),
    createTrade: bind(runtime, createTrade),
    createSkill: bind(runtime, createSkill),
    retireTrade: bind(runtime, retireTrade),
    retireSkill: bind(runtime, retireSkill),
    setServiceZones: bind(runtime, setServiceZones),
    recordBackgroundCheck: bind(runtime, recordBackgroundCheck),
    submitCredential: bind(runtime, submitCredential),
    recordInsurance: bind(runtime, recordInsurance),
    startCredentialVerification: bind(runtime, startCredentialVerification),
    verifyCredential: bind(runtime, verifyCredential),
    rejectCredential: bind(runtime, rejectCredential),
    requestCredentialEvidenceUpload: bind(runtime, requestCredentialEvidenceUpload),
    confirmCredentialEvidenceUpload: bind(runtime, confirmCredentialEvidenceUpload),
  });
  return Object.freeze({
    commands,
    queries: createSupplyQueries(runtime, database),
    permissions: SUPPLY_PERMISSIONS,
  });
}

export type SupplyApplication = ReturnType<typeof createSupplyApplication>;
export type SupplyCommands = SupplyApplication['commands'];

// the worker side (FIX-SUP-004) -----------------------------------------------------------------------

export const SUPPLY_JOB_COUNTERS = Object.freeze({
  moves: defineCounter({
    name: 'supply.expiration.moves',
    unit: '1',
    description: 'Credentials the expiration scans moved to EXPIRING or EXPIRED (FIX-SUP-004).',
    labels: ['job', 'to'],
  }),
  newlyIneligible: defineCounter({
    name: 'supply.eligibility.newly_ineligible',
    unit: '1',
    description: 'ACTIVE technicians the recalculation found newly ineligible (FIX-SUP-004).',
    labels: [],
  }),
});

export interface SupplyWorkerOptions {
  /** The worker's request pool: each job and consumer transaction runs on it. */
  readonly database: Database;
  readonly logger: Logger;
  readonly telemetry: Telemetry;
  /** The worker's one outbox: the scans append `CREDENTIAL_EXPIRING` and `CREDENTIAL_EXPIRED` through it. */
  readonly outbox: Outbox;
  /** The fail-closed placeholders until the owners define them; see `NO_REQUIREMENTS` and its siblings. */
  readonly requirements: EligibilityRequirementsPort;
  readonly blocks: EligibilityBlockPort;
  readonly serviceArea: ServiceAreaPort;
  readonly expiration: ExpirationScanSettings;
  readonly recalculation: EligibilityRecalculationSettings;
  /** Test-only. */
  readonly clock?: () => Date;
  /** Test-only. */
  readonly audit?: (tx: Transaction, input: AuditEventInput) => Promise<unknown>;
  /** Test-only (G-SUP-DEL-1): a system-actor registry; it also reaches the held report's audit writer. */
  readonly systemActors?: SystemActorRegistry;
  /** Test-only (G-SUP-DEL-1): a retention registry for the held report; the platform's otherwise. */
  readonly retention?: RetentionRegistry;
}

/** What `fixora-worker` runs for Marketplace Supply (FIX-SUP-004 D-7 to D-9). */
export interface SupplyWorker {
  /**
   * `supply.policy-version-activated`, `supply.eligibility-block-created`,
   * `supply.eligibility-block-cleared`, `supply.claim-opened` and, since G-SUP-DEL-1, the held
   * report `marketplace-supply.erasure-held-report`.
   */
  readonly consumers: readonly EventConsumer[];
  readonly credentialExpirationScan: ScheduledJob;
  readonly insuranceExpirationScan: ScheduledJob;
  readonly eligibilityRecalculationJob: ScheduledJob;
}

/**
 * The Supply side of `fixora-worker`: its event consumers and its three scheduled jobs over one job
 * runtime. Imported only by the worker's bootstrap (`ARCH_DOMAIN_APPLICATION_IMPORT`). A missing or
 * wrong dependency is a `TypeError` at construction, so the worker fails at start-up rather than at
 * the first event or run.
 */
export function createSupplyWorker(options: SupplyWorkerOptions): SupplyWorker {
  const owner = 'createSupplyWorker';
  if (!isRecord(options)) throw new TypeError(`${owner}: options must be an object`);
  const { database } = options;
  if (!isRecord(database) || typeof database.transaction !== 'function') {
    throw new TypeError(`${owner}: database must be a Database`);
  }
  assertPort(options.outbox, 'append', 'outbox');
  assertPort(options.requirements, 'requirementsFor', 'requirements');
  assertPort(options.blocks, 'blockStateOf', 'blocks');
  assertPort(options.serviceArea, 'coverageOf', 'serviceArea');
  const clock = options.clock ?? (() => new Date());
  const runtime: SupplyJobRuntime = Object.freeze({
    transitions: createSupplyTransitionService({
      technicians: technicianRepository,
      credentials: credentialRepository,
      operations: operationRepository,
      telemetry: options.telemetry,
      clock,
    }),
    credentials: credentialRepository,
    technicians: technicianRepository,
    zones: serviceZoneRepository,
    jobs: jobRepository,
    requirements: options.requirements,
    blocks: options.blocks,
    serviceArea: options.serviceArea,
    outbox: options.outbox,
    audit: options.audit ?? recordAuditEvent,
    logger: options.logger.child({ domain: DOMAIN }),
    counters: Object.freeze({
      moves: options.telemetry.counter(SUPPLY_JOB_COUNTERS.moves),
      newlyIneligible: options.telemetry.counter(SUPPLY_JOB_COUNTERS.newlyIneligible),
    }),
    clock,
  });
  return Object.freeze({
    // FIX-RISK-009 D-13 (W6-C6): CLAIM_OPENED is consumed and records nothing
    consumers: Object.freeze([
      ...createRecalculationTriggerConsumers(jobRepository),
      createClaimOpenedConsumer(),
      // G-SUP-DEL-1 (reporting half): the held report of the ADR-0017 account-deletion run
      createSupplyHeldReportConsumer({
        audit:
          options.audit ??
          ((tx, input) =>
            recordAuditEvent(
              tx,
              input,
              options.systemActors === undefined ? {} : { registry: options.systemActors },
            )),
        systemActors: options.systemActors ?? SYSTEM_ACTORS,
        retention: options.retention ?? RETENTION_CLASSES,
      }),
    ]),
    credentialExpirationScan: createCredentialExpirationScan({
      runtime,
      database,
      settings: options.expiration,
    }),
    insuranceExpirationScan: createInsuranceExpirationScan({
      runtime,
      database,
      settings: options.expiration,
    }),
    eligibilityRecalculationJob: createEligibilityRecalculationJob({
      runtime,
      database,
      settings: options.recalculation,
    }),
  });
}
