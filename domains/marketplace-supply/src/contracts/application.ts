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
 * Nothing here exports a repository. No event is published: FIX-SUP-004 owns them.
 */
import { recordAuditEvent } from '@fixora/platform-audit';
import type { AuditEventInput } from '@fixora/platform-audit';
import type { Database, Transaction } from '@fixora/platform-database';
import type { Logger, Telemetry } from '@fixora/platform-observability';
import type { ObjectStore } from '@fixora/platform-storage';
import { isRecord } from '@fixora/shared-types';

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
  setTechnicianAvailability,
  submitTechnicianProfile,
  suspendTechnician,
} from '../application/commands/technician-commands.js';
import {
  inviteTechnician,
  createContractor,
  setServiceZones,
} from '../application/commands/contractor-commands.js';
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
import { createSupplyQueries } from '../application/queries/supply-queries.js';
import { contractorRepository } from '../infrastructure/repositories/contractor-repository.js';
import { applicationRepository } from '../infrastructure/repositories/application-repository.js';
import { credentialRepository } from '../infrastructure/repositories/credential-repository.js';
import { operationRepository } from '../infrastructure/repositories/operation-repository.js';
import { referenceRepository } from '../infrastructure/repositories/reference-repository.js';
import { serviceZoneRepository } from '../infrastructure/repositories/service-zone-repository.js';
import { technicianRepository } from '../infrastructure/repositories/technician-repository.js';

export type {
  CommandResult,
  EvidenceLimits,
  SupplyPermission,
  UserActor,
} from '../application/commands/runtime.js';
export {
  BACKGROUND_CHECK_RECORD,
  CONTRACTOR_CREATE,
  CONTRACTOR_READ,
  CREDENTIAL_EVIDENCE_UPLOAD,
  CREDENTIAL_READ,
  CREDENTIAL_REJECT,
  CREDENTIAL_SUBMIT,
  CREDENTIAL_VERIFY,
  SERVICE_ZONE_SET,
  SUPPLY_PERMISSIONS,
  TECHNICIAN_ACTIVATE,
  TECHNICIAN_APPROVE,
  TECHNICIAN_AVAILABILITY_SET,
  TECHNICIAN_DEACTIVATE,
  TECHNICIAN_ELIGIBILITY_READ,
  TECHNICIAN_INVITE,
  TECHNICIAN_PAYMENT_READINESS_CONFIRM,
  TECHNICIAN_READ,
  TECHNICIAN_REJECT,
  TECHNICIAN_SELF_PROFILE_CREATE,
  TECHNICIAN_SELF_PROFILE_SUBMIT,
  TECHNICIAN_SELF_READ,
  TECHNICIAN_SKILLS_SET,
  TECHNICIAN_STEP_CONFIRM,
  TECHNICIAN_SUSPEND,
} from '../application/commands/runtime.js';
export { ONBOARDING_STEPS } from '../application/commands/technician-commands.js';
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
export type {
  EligibilityBlockPort,
  EligibilityRequirementsPort,
  ServiceAreaPort,
  TechnicianRef,
} from '../application/ports/eligibility.js';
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
  /** Composed only where a deployment wires the storage section; absent, evidence is refused. */
  readonly objectStore?: ObjectStore;
  /** OD-SUP-002-01: absent or `null` until the founder decides; every upload request is refused. */
  readonly evidenceLimits?: EvidenceLimits | null;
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
    setTechnicianAvailability: bind(runtime, setTechnicianAvailability),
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
