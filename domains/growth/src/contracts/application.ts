/**
 * @fixora/domain-growth/application - the composition-root entry (the FIX-ID-002 D5 `./application`
 * entry, importable only from a deployable under `apps/`, `ARCH_DOMAIN_APPLICATION_IMPORT`).
 *
 * FIX-GROW-002: `composeGrowthApplication`, the campaign, segment and recipient commands and the
 * queries `fixora-api` mounts under `/api/v1/manage/growth`, with their permissions, errors, ports
 * and answers (plan D-1, D-17). The staff commands run in the route's transaction; each query in
 * its own transaction on the composition database. The recipient commands are the system's
 * (FIX-GROW-004's jobs call them); no route reaches them. The audit writer defaults to the
 * platform's; a suite injects a system-actor registry.
 */
import { type AuditEventInput, recordAuditEvent } from '@fixora/platform-audit';
import type { Database, Transaction } from '@fixora/platform-database';
import { SYSTEM_ACTORS, type SystemActorRegistry } from '@fixora/platform-events';
import type { EventConsumer } from '@fixora/platform-idempotency';
import { type Logger, NOOP_TELEMETRY, type Telemetry } from '@fixora/platform-observability';
import type { Outbox } from '@fixora/platform-outbox';
import type { ScheduledJob } from '@fixora/platform-scheduler';

import {
  type CampaignCommandResult,
  type CreateCampaignInput,
  type CreateCampaignVersionInput,
  type ScheduleCampaignInput,
  type ValidateCampaignInput,
  completeCampaignCommand,
  createCampaignCommand,
  createCampaignVersionCommand,
  pauseCampaignCommand,
  scheduleCampaignCommand,
  startCampaignRunCommand,
  validateCampaignCommand,
} from '../application/commands/campaign-commands.js';
import {
  type RecipientCommandInput,
  type RecipientCommandResult,
  type RecordCampaignConversionInput,
  type UpdateLifecycleStateInput,
  evaluateRecipientCommand,
  recordCampaignConversionCommand,
  requestCampaignSendCommand,
  updateLifecycleStateCommand,
} from '../application/commands/recipient-commands.js';
import { GROWTH_COMMANDS_COUNTER, type GrowthRuntime } from '../application/commands/runtime.js';
import {
  type CreateSegmentInput,
  type SegmentCommandResult,
  createSegmentCommand,
} from '../application/commands/segment-commands.js';
import {
  createContactConsumers,
  createErasureConsumers,
  createFactConsumers,
  createSendOutcomeConsumers,
} from '../application/commands/consumers.js';
import {
  type ErasurePassResult,
  runErasureHardDeletePass,
} from '../application/commands/erasure-pass.js';
import {
  type GrowthJobSettings,
  createEvaluateCampaignAudienceJob,
  createProcessCampaignRecipientsJob,
} from '../application/commands/jobs.js';
import type {
  AudienceCandidatesPort,
  GrowthPorts,
  ServiceRequestPropertyPort,
} from '../application/ports/ports.js';
import { type GrowthQueries, createGrowthQueries } from '../application/queries/queries.js';
import {
  attributionRepository,
  audienceRepository,
  campaignRepository,
  campaignRunRepository,
  erasureRepository,
  lifecycleRepository,
  operationRepository,
  recipientRepository,
} from '../infrastructure/repositories/repositories.js';

export {
  CAMPAIGN_APPROVE,
  CAMPAIGN_DRAFT,
  CAMPAIGN_READ,
  CAMPAIGN_RUN,
  GROWTH_PERMISSIONS,
} from '../application/commands/permissions.js';
export type { GrowthPermission } from '../application/commands/permissions.js';
export { GROWTH_APPLICATION_ERRORS } from '../domain/errors/growth-application-errors.js';
export { GROWTH_ERRORS } from '../domain/errors/growth-errors.js';
export { GROWTH_RULE_ERRORS } from '../domain/errors/growth-rule-errors.js';
export { FREQUENCY_POLICY_NAME } from '../application/ports/ports.js';
export {
  ACCOUNT_SOURCE_DOMAIN,
  CONTACT_CONSUMERS,
  ERASURE_CONSUMERS,
  FACT_CONSUMERS,
  SEND_OUTCOME_CONSUMERS,
} from '../application/commands/consumers.js';
export {
  ERASURE_HARD_DELETE_ACTOR,
  resweepHorizonMs,
} from '../application/commands/erasure-pass.js';
export type { ErasurePassResult } from '../application/commands/erasure-pass.js';
export {
  DEFAULT_GROWTH_JOB_SETTINGS,
  EVALUATE_AUDIENCE_JOB,
  EVALUATE_AUDIENCE_JOB_NAME,
  PROCESS_RECIPIENTS_JOB,
  PROCESS_RECIPIENTS_JOB_NAME,
  derivedOperationId,
  validateGrowthJobSettings,
} from '../application/commands/jobs.js';
export type { GrowthJobSettings } from '../application/commands/jobs.js';
export {
  GROWTH_AGGREGATE_OPERATION_CLASS_ID,
  GROWTH_AGGREGATE_OPERATION_RETENTION,
  createGrowthAggregateOperationRetention,
} from '../application/commands/retention.js';
export { RUN_FAILURE_CODES, RUN_FAILED_ACTION } from '../application/commands/campaign-commands.js';
export type { RunFailureCode } from '../application/commands/campaign-commands.js';
export { GROWTH_EVENT_ERRORS } from '../domain/errors/growth-event-errors.js';
export {
  composeGrowthPorts,
  createCampaignStaffGrantsAdapter,
  createFrequencyPolicyAdapter,
  createMarketingContactAdapter,
  createPropertyRegionAdapter,
  createServiceRequestPropertyAdapter,
} from '../application/ports/adapters.js';
export type {
  CampaignStaffGrantChecks,
  ContactFactsSource,
  GrowthPortSources,
  PolicyEvaluator,
  PropertyRegionSources,
  ServiceRequestSource,
} from '../application/ports/adapters.js';
export type {
  AudienceCandidate,
  AudienceCandidatesPort,
  CampaignStaffGrants,
  EquipmentAndServicePort,
  FrequencyPolicyAnswer,
  FrequencyPolicyPort,
  FrequencyPolicyRequest,
  GrowthPorts,
  MarketingContactFacts,
  MarketingContactPort,
  PropertyRegionFacts,
  PropertyRegionPort,
  ServiceRequestPropertyPort,
} from '../application/ports/ports.js';
export type {
  AttributionListView,
  AudienceListView,
  AudienceView,
  CampaignListView,
  CampaignSummaryView,
  CampaignRunStatusView,
  CampaignRunView,
  CampaignVersionView,
  CampaignView,
  LifecycleStateView,
  RecipientStatusView,
  SegmentView,
} from '../application/queries/dto.js';
export type {
  CampaignCommandResult,
  CreateCampaignInput,
  CreateCampaignVersionInput,
  CreateSegmentInput,
  GrowthQueries,
  RecipientCommandInput,
  RecipientCommandResult,
  RecordCampaignConversionInput,
  ScheduleCampaignInput,
  SegmentCommandResult,
  UpdateLifecycleStateInput,
  ValidateCampaignInput,
};

/** The input of a staff command on an existing campaign. */
export interface CampaignCommandInput {
  readonly actor: unknown;
  readonly campaignId: unknown;
  readonly expectedVersion: unknown;
  readonly reason: unknown;
}

export interface GrowthApplicationDeps {
  /** The handle each query opens its own transaction on. */
  readonly database: Database;
  readonly logger: Logger;
  readonly telemetry?: Telemetry;
  readonly ports: GrowthPorts;
  /**
   * FIX-GROW-004 D-3: the transactional outbox; every event is appended in the transaction of its
   * state change. Required: a composition without it is refused.
   */
  readonly outbox: Outbox;
  /**
   * G-GROW-003-1: the consent-read freshness bound. NOT DECIDED: every composition on `main` omits
   * it, so no send is requested. A test suite passes one to prove the recheck.
   */
  readonly consentFreshness?: unknown;
  /** OD-W9-10 A (facts only): the attribution rule; omitted on `main`. A test suite may pass one. */
  readonly attributionPolicy?: unknown;
  readonly clock?: () => Date;
  /** A test registry; it reaches the audit writer, so a system actor is a registered one. */
  readonly systemActors?: SystemActorRegistry;
}

export interface GrowthApplication {
  readonly commands: {
    createCampaign(tx: Transaction, input: CreateCampaignInput): Promise<CampaignCommandResult>;
    createCampaignVersion(
      tx: Transaction,
      input: CreateCampaignVersionInput,
    ): Promise<CampaignCommandResult>;
    validateCampaign(tx: Transaction, input: ValidateCampaignInput): Promise<CampaignCommandResult>;
    scheduleCampaign(tx: Transaction, input: ScheduleCampaignInput): Promise<CampaignCommandResult>;
    startCampaignRun(tx: Transaction, input: CampaignCommandInput): Promise<CampaignCommandResult>;
    pauseCampaign(tx: Transaction, input: CampaignCommandInput): Promise<CampaignCommandResult>;
    completeCampaign(tx: Transaction, input: CampaignCommandInput): Promise<CampaignCommandResult>;
    createSegment(tx: Transaction, input: CreateSegmentInput): Promise<SegmentCommandResult>;
    evaluateRecipient(
      tx: Transaction,
      input: RecipientCommandInput,
    ): Promise<RecipientCommandResult>;
    requestCampaignSend(
      tx: Transaction,
      input: RecipientCommandInput,
    ): Promise<RecipientCommandResult>;
    recordCampaignConversion(
      tx: Transaction,
      input: RecordCampaignConversionInput,
    ): Promise<RecipientCommandResult>;
    updateLifecycleState(tx: Transaction, input: UpdateLifecycleStateInput): Promise<never>;
  };
  readonly queries: GrowthQueries;
}

function requirePorts(ports: unknown): GrowthPorts {
  const p = ports as Partial<Record<keyof GrowthPorts, Record<string, unknown>>> | undefined;
  const has = (key: keyof GrowthPorts, method: string): boolean =>
    typeof p?.[key]?.[method] === 'function';
  if (
    !has('contact', 'readMarketingContact') ||
    !has('region', 'readPropertyRegion') ||
    !has('frequency', 'evaluateFrequency') ||
    !has('staffGrants', 'lockApproverGrant') ||
    !has('staffGrants', 'proposerStillEligible')
  ) {
    throw new TypeError(
      'composeGrowthApplication: ports must hold contact, region, frequency and staffGrants (plan D-10)',
    );
  }
  return ports as GrowthPorts;
}

function requireOutbox(outbox: unknown): Outbox {
  if (typeof (outbox as Partial<Outbox> | undefined)?.append !== 'function') {
    throw new TypeError(
      'composeGrowthApplication: outbox is required (FIX-GROW-004 D-3): events are written in the transaction of their state change',
    );
  }
  return outbox as Outbox;
}

/** The runtime the commands, the worker's consumers and its jobs share (FIX-GROW-004 D-12). */
function composeGrowthRuntime(deps: GrowthApplicationDeps): GrowthRuntime {
  const ports = requirePorts(deps.ports);
  const outbox = requireOutbox(deps.outbox);
  const telemetry = deps.telemetry ?? NOOP_TELEMETRY;
  const registry = deps.systemActors;
  const runtime: GrowthRuntime = Object.freeze({
    repositories: Object.freeze({
      audiences: audienceRepository,
      campaigns: campaignRepository,
      runs: campaignRunRepository,
      recipients: recipientRepository,
      attributions: attributionRepository,
      lifecycle: lifecycleRepository,
      erasures: erasureRepository,
      operations: operationRepository,
    }),
    ports,
    outbox,
    consentFreshness: deps.consentFreshness,
    attributionPolicy: deps.attributionPolicy,
    logger: deps.logger.child({ domain: 'growth' }),
    counter: telemetry.counter(GROWTH_COMMANDS_COUNTER),
    audit: (tx: Transaction, input: AuditEventInput) =>
      recordAuditEvent(tx, input, registry === undefined ? {} : { registry }),
    clock: deps.clock ?? (() => new Date()),
    systemActors: registry ?? SYSTEM_ACTORS,
  });
  return runtime;
}

export function composeGrowthApplication(deps: GrowthApplicationDeps): GrowthApplication {
  const runtime = composeGrowthRuntime(deps);
  return Object.freeze({
    commands: Object.freeze({
      createCampaign: (tx: Transaction, input: CreateCampaignInput) =>
        createCampaignCommand(runtime, tx, input),
      createCampaignVersion: (tx: Transaction, input: CreateCampaignVersionInput) =>
        createCampaignVersionCommand(runtime, tx, input),
      validateCampaign: (tx: Transaction, input: ValidateCampaignInput) =>
        validateCampaignCommand(runtime, tx, input),
      scheduleCampaign: (tx: Transaction, input: ScheduleCampaignInput) =>
        scheduleCampaignCommand(runtime, tx, input),
      startCampaignRun: (tx: Transaction, input: CampaignCommandInput) =>
        startCampaignRunCommand(runtime, tx, input),
      pauseCampaign: (tx: Transaction, input: CampaignCommandInput) =>
        pauseCampaignCommand(runtime, tx, input),
      completeCampaign: (tx: Transaction, input: CampaignCommandInput) =>
        completeCampaignCommand(runtime, tx, input),
      createSegment: (tx: Transaction, input: CreateSegmentInput) =>
        createSegmentCommand(runtime, tx, input),
      evaluateRecipient: (tx: Transaction, input: RecipientCommandInput) =>
        evaluateRecipientCommand(runtime, tx, input),
      requestCampaignSend: (tx: Transaction, input: RecipientCommandInput) =>
        requestCampaignSendCommand(runtime, tx, input),
      recordCampaignConversion: (tx: Transaction, input: RecordCampaignConversionInput) =>
        recordCampaignConversionCommand(runtime, tx, input),
      updateLifecycleState: (tx: Transaction, input: UpdateLifecycleStateInput) =>
        updateLifecycleStateCommand(runtime, tx, input),
    }),
    queries: createGrowthQueries(runtime, deps.database),
  });
}

export interface GrowthWorkerOptions extends Omit<GrowthApplicationDeps, 'database'> {
  /** The worker's database: the jobs' and the pass's transactions. */
  readonly database: Pick<Database, 'transaction'>;
  /** Validated engineering settings of the two jobs (`validateGrowthJobSettings`). */
  readonly jobs: GrowthJobSettings;
  /**
   * FIX-VS-011 plan F-3: the home of a service request, for `growth.work-completed`. Required: a
   * composition without it is refused, never left to skip completed work silently.
   */
  readonly serviceRequests: ServiceRequestPropertyPort;
  /** FIX-GROW-004 D-9: no composition on `main` passes one (no provider operation exists). */
  readonly audienceCandidates?: AudienceCandidatesPort;
}

export interface GrowthWorker {
  /** The two contact consumers (D-5). */
  readonly consumers: readonly EventConsumer[];
  /** The four erasure consumers (D-7). */
  readonly erasureConsumers: readonly EventConsumer[];
  /** The two send-outcome consumers (Part B; FIX-ENG-007 I-2). */
  readonly sendOutcomeConsumers: readonly EventConsumer[];
  /** The two consumers that record what followed a reminder (FIX-VS-011; OD-W9-10 A). */
  readonly factConsumers: readonly EventConsumer[];
  readonly evaluateCampaignAudienceJob: ScheduledJob;
  readonly processCampaignRecipientsJob: ScheduledJob;
  /** ADR-0017 phase 3, exposed and not scheduled (D-7; the runbook's step 2). */
  readonly runErasureHardDeletePass: (options: {
    readonly batchSize: number;
  }) => Promise<ErasurePassResult>;
}

/** The Growth side of `fixora-worker` (FIX-GROW-004 D-10, D-13) over one runtime. */
export function createGrowthWorker(options: GrowthWorkerOptions): GrowthWorker {
  const requests = (options as { readonly serviceRequests?: Partial<ServiceRequestPropertyPort> })
    .serviceRequests;
  if (typeof requests?.readRequestProperty !== 'function') {
    throw new TypeError('createGrowthWorker: serviceRequests is required (FIX-VS-011 plan F-3)');
  }
  const runtime = composeGrowthRuntime({ ...options, database: options.database as Database });
  const jobDeps = {
    runtime,
    database: options.database,
    settings: options.jobs,
    ...(options.audienceCandidates === undefined
      ? {}
      : { audienceCandidates: options.audienceCandidates }),
  };
  return Object.freeze({
    consumers: createContactConsumers(runtime),
    erasureConsumers: createErasureConsumers(runtime),
    sendOutcomeConsumers: createSendOutcomeConsumers(runtime),
    factConsumers: createFactConsumers(runtime, options.serviceRequests),
    evaluateCampaignAudienceJob: createEvaluateCampaignAudienceJob(jobDeps),
    processCampaignRecipientsJob: createProcessCampaignRecipientsJob(jobDeps),
    runErasureHardDeletePass: (pass: { readonly batchSize: number }) =>
      runErasureHardDeletePass(runtime, options.database, pass),
  });
}
