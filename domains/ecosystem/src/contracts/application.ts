/**
 * @fixora/domain-ecosystem/application - the composition-root entry (the FIX-ID-002 D5
 * `./application` entry, importable only from a deployable under `apps/`,
 * `ARCH_DOMAIN_APPLICATION_IMPORT`). It holds:
 *
 * - since G-ECO-DEL-1 (reporting half), the held report of the ADR-0017 account-deletion run
 *   (`createEcosystemWorker`);
 * - since FIX-ECO-002, the staff commands and queries (`composeEcosystemApplication`), the inbound
 *   webhook recorder the FIX-ECO-006 ingress composes, the permissions and errors the route module
 *   declares, and the expiry operation of `ecosystem-aggregate-operation` the worker binds.
 *
 * The audit writer, the system-actor registry and the retention registry default to the platform's;
 * a suite injects its own.
 */
import { type AuditEventInput, recordAuditEvent } from '@fixora/platform-audit';
import type { Database, Transaction } from '@fixora/platform-database';
import { SYSTEM_ACTORS, type SystemActorRegistry } from '@fixora/platform-events';
import type { EventConsumer } from '@fixora/platform-idempotency';
import {
  type DestinationResolver,
  OUTBOUND_DELIVERY_SETTINGS,
  type PartnerPort,
  type SecretEnvironment,
  isIntegrationSecretVariable,
} from '@fixora/platform-integrations';
import { NOOP_TELEMETRY, type Logger, type Telemetry } from '@fixora/platform-observability';
import type { Outbox } from '@fixora/platform-outbox';
import { RETENTION_CLASSES, type RetentionRegistry } from '@fixora/platform-retention';
import type { ScheduledJob } from '@fixora/platform-scheduler';

import {
  ECOSYSTEM_DELIVERIES_COUNTER,
  createDeliveryConsumers,
} from '../application/commands/delivery-consumers.js';
import {
  type ResolveAttentionItemInput,
  resolveAttentionItemCommand,
} from '../application/commands/attention-commands.js';
import { createEcosystemConsumers } from '../application/commands/erasure-held-report.js';
import {
  type SendTestDeliveryInput,
  sendTestDeliveryCommand,
} from '../application/commands/test-delivery-command.js';
import { type EcosystemJobDeps, createEcosystemJobs } from '../application/commands/jobs.js';
import {
  type InboundWebhookRecorder,
  createInboundWebhookRecorder,
} from '../application/commands/inbound-webhook.js';
import {
  type CreateIntegrationInput,
  type ReasonedIntegrationInput,
  type RegisterEndpointInput,
  type RetireEndpointInput,
  type RotateCredentialInput,
  type SyncCatalogInput,
  activateIntegrationCommand,
  configureIntegrationCommand,
  createIntegrationCommand,
  degradeIntegrationCommand,
  disableIntegrationCommand,
  recoverIntegrationCommand,
  registerWebhookEndpointCommand,
  retireWebhookEndpointCommand,
  rotateIntegrationCredentialCommand,
  syncExternalCatalogCommand,
  testIntegrationCommand,
} from '../application/commands/integration-commands.js';
import {
  type CreatePartnerInput,
  type GrantEntitlementInput,
  type MapExternalIdentifierInput,
  type RevokeEntitlementInput,
  createPartnerCommand,
  grantPartnerEntitlementCommand,
  mapExternalIdentifierCommand,
  revokePartnerEntitlementCommand,
} from '../application/commands/partner-commands.js';
import {
  type CommandResult,
  ECOSYSTEM_COMMANDS_COUNTER,
  type EcosystemRuntime,
} from '../application/commands/runtime.js';
import { createOutboxTransitionSink } from '../application/commands/outbox-sink.js';
import type { TransitionSink } from '../application/ports/transition-sink.js';
import type {
  AttentionItemDto,
  CatalogReferenceDto,
  CatalogSyncDto,
  EntitlementDto,
  ExternalIdentifierDto,
  IntegrationStatusDto,
  IntegrationSummaryDto,
  IntegrationTestDto,
  PageDto,
  PartnerDto,
  PartnerSummaryDto,
  WebhookDeliveryDto,
} from '../application/queries/dto.js';
import {
  type PageRequest,
  getCatalogReference,
  getIntegrationStatus,
  getPartner,
  getPartnerEntitlements,
  getWebhookDelivery,
  listAttentionItems,
  listIntegrations,
  listPartners,
  resolveExternalIdentifier,
} from '../application/queries/queries.js';
import {
  attentionItemRepository,
  catalogReferenceRepository,
  entitlementRepository,
  externalIdentifierRepository,
  integrationRepository,
  operationRepository,
  partnerRepository,
  syncCheckpointRepository,
  webhookDeliveryRepository,
} from '../infrastructure/repositories/repositories.js';

export {
  ACCOUNT_ERASURE_HELD_ACTION,
  ACCOUNT_ERASURE_HELD_REPORT,
  ECOSYSTEM_HELD_REPORT_CONSUMER,
  ECOSYSTEM_HELD_REPORT_INTENT_CLAIM,
} from '../application/commands/erasure-held-report.js';
export type { HeldReport, HeldTable } from '../application/commands/erasure-held-report.js';
export {
  ECOSYSTEM_AGGREGATE_OPERATION_CLASS_ID,
  ECOSYSTEM_AGGREGATE_OPERATION_RETENTION,
  createEcosystemAggregateOperationRetention,
} from '../application/commands/retention.js';
export { ATTENTION_RESOLVED_ACTION } from '../application/commands/attention-commands.js';
export type { ResolveAttentionItemInput } from '../application/commands/attention-commands.js';
export {
  TEST_DELIVERY_REQUESTED_ACTION,
  TEST_EVENT_KEY,
} from '../application/commands/test-delivery-command.js';
export type { SendTestDeliveryInput } from '../application/commands/test-delivery-command.js';
export {
  ECOSYSTEM_ATTENTION_ITEM_READ,
  ECOSYSTEM_ATTENTION_ITEM_RESOLVE,
  ECOSYSTEM_ENTITLEMENT_CHANGE,
  ECOSYSTEM_EXTERNAL_IDENTIFIER_MAP,
  ECOSYSTEM_INTEGRATION_CONFIGURE,
  ECOSYSTEM_INTEGRATION_READ,
  ECOSYSTEM_INTEGRATION_STATE_CHANGE,
  ECOSYSTEM_PARTNER_CREATE,
  ECOSYSTEM_PARTNER_READ,
  ECOSYSTEM_PERMISSIONS,
} from '../application/commands/permissions.js';
export type { EcosystemPermission } from '../application/commands/permissions.js';
export {
  INBOUND_EVENT_TYPES,
  INBOUND_RECORDED_ACTION,
  INBOUND_WEBHOOK_ACTOR_KEY,
} from '../application/commands/inbound-webhook.js';
export type {
  InboundEvent,
  InboundWebhookRecorder,
} from '../application/commands/inbound-webhook.js';
export {
  EVENT_OF_RECORD,
  NO_EVENT,
  PENDING_TRANSITION_SINK,
} from '../application/ports/transition-sink.js';
export {
  ATTENTION_RAISED_ACTION,
  createOutboxTransitionSink,
} from '../application/commands/outbox-sink.js';
export {
  DELIVERY_CONSUMERS,
  ECOSYSTEM_DELIVERIES_COUNTER,
} from '../application/commands/delivery-consumers.js';
export { ECOSYSTEM_JOBS, ECOSYSTEM_JOB_SETTINGS } from '../application/commands/jobs.js';
export type { EcosystemJobKey, EcosystemJobSetting } from '../application/commands/jobs.js';
export type { DeliveryAttemptSettings } from '../application/commands/delivery-runner.js';
export {
  PARTNER_CONTRACT,
  PARTNER_CONTRACT_VERSION,
  assertPartnerBody,
} from '../application/commands/partner-webhook.js';
export type { PartnerWebhookBodyV1 } from '../application/commands/partner-webhook.js';
export type { TransitionContext, TransitionSink } from '../application/ports/transition-sink.js';
export { LIST_LIMIT } from '../application/queries/queries.js';
export { ECOSYSTEM_ERRORS } from '../domain/errors/ecosystem-errors.js';
export { ECOSYSTEM_RULE_ERRORS } from '../domain/errors/ecosystem-rule-errors.js';
export { INTEGRATION_APPLICATION_ERRORS } from '../domain/errors/integration-errors.js';
export type { CommandResult } from '../application/commands/runtime.js';
export type {
  AttentionItemDto,
  CatalogReferenceDto,
  CatalogSyncDto,
  EntitlementDto,
  ExternalIdentifierDto,
  IntegrationStatusDto,
  IntegrationSummaryDto,
  IntegrationTestDto,
  PageDto,
  PartnerDto,
  PartnerSummaryDto,
  WebhookDeliveryDto,
} from '../application/queries/dto.js';

export interface EcosystemWorkerDeps {
  /** The worker's pool: the integration lane's jobs open their own transactions on it. */
  readonly database: Pick<Database, 'transaction'>;
  /** The worker's one outbox (FIX-HOME-004 H-2): `WEBHOOK_DELIVERY_FAILED` is written through it. */
  readonly outbox: Outbox;
  readonly logger: Logger;
  readonly telemetry?: Telemetry;
  /** The partner adapters this deployable composes; none on `main` (plan D-18, OD-W10-03 A). */
  readonly adapters?: readonly PartnerPort[];
  /** Where signing secrets are resolved, by name only; absent, none resolves. */
  readonly secrets?: SecretEnvironment;
  /** Test-only: a shorter partner-call deadline; FIX-ECO-006's `timeoutMs` otherwise. */
  readonly partnerCallTimeoutMs?: number;
  readonly clock?: () => Date;
  /** A test registry; it also reaches the audit writer, so the actor is a registered one. */
  readonly systemActors?: SystemActorRegistry;
  /** A test retention registry; the platform's otherwise. */
  readonly retention?: RetentionRegistry;
  /** Test-only overrides of the integration lane's settings (`ECOSYSTEM_JOB_SETTINGS`). */
  readonly jobs?: Pick<EcosystemJobDeps, 'settings' | 'integrationsInParallel' | 'delivery'>;
}

export interface EcosystemWorker {
  /** The held report (G-ECO-DEL-1) and the three delivery consumers (FIX-ECO-004 plan section 5). */
  readonly consumers: readonly EventConsumer[];
  /**
   * The six jobs of the integration lane (FIX-ECO-004 plan D-13; OD-W10-16 A): `fixora-worker` runs
   * them on a scheduler of their own, never beside the core jobs.
   */
  readonly integrationJobs: readonly ScheduledJob[];
}

/** The Ecosystem part of `fixora-worker`: its event consumers and the integration lane's jobs. */
export function createEcosystemWorker(deps: EcosystemWorkerDeps): EcosystemWorker {
  const systemActors = deps.systemActors ?? SYSTEM_ACTORS;
  const audit = (tx: Transaction, input: AuditEventInput) =>
    recordAuditEvent(
      tx,
      input,
      deps.systemActors === undefined ? {} : { registry: deps.systemActors },
    );
  const runtime = ecosystemRuntime(deps, ecosystemTransitionSink(deps, audit), audit);
  const telemetry = deps.telemetry ?? NOOP_TELEMETRY;
  return Object.freeze({
    consumers: Object.freeze([
      ...createEcosystemConsumers({
        audit,
        systemActors,
        retention: deps.retention ?? RETENTION_CLASSES,
      }),
      ...createDeliveryConsumers({
        entitlements: runtime.entitlements,
        integrations: runtime.integrations,
        deliveries: runtime.deliveries,
        logger: runtime.logger,
        counter: telemetry.counter(ECOSYSTEM_DELIVERIES_COUNTER),
      }),
    ]),
    integrationJobs: createEcosystemJobs({
      runtime,
      database: deps.database,
      systemActors,
      ...deps.jobs,
    }),
  });
}

// the staff application (FIX-ECO-002) -------------------------------------------------------------

export interface EcosystemApplicationDeps {
  /** The request pool, for the queries; each runs in its own transaction. */
  readonly database?: Pick<Database, 'transaction'>;
  readonly logger: Logger;
  readonly telemetry?: Telemetry;
  /**
   * The partner adapters this deployable composes (plan D-17). `fixora-api` composes none on
   * `main` (OD-W10-03 A): every test and catalogue sync refuses `INTEGRATION_ADAPTER_NOT_COMPOSED`.
   */
  readonly adapters?: readonly PartnerPort[];
  /** Where credential variables are resolved, by name only (plan D-9); absent, none resolves. */
  readonly secrets?: SecretEnvironment;
  /** The destination guard's resolver (plan D-10); absent, every name is refused. */
  readonly resolveDestination?: DestinationResolver;
  /**
   * The transactional outbox the eight events are written through (FIX-ECO-004 plan D-1), in the
   * transaction of each state change. Required unless a test passes its own `transitions`.
   */
  readonly outbox?: Outbox;
  /** Test-only: a sink of its own instead of the outbox writer. */
  readonly transitions?: TransitionSink;
  /** Test-only: a shorter partner-call deadline; FIX-ECO-006's `timeoutMs` otherwise. */
  readonly partnerCallTimeoutMs?: number;
  readonly clock?: () => Date;
  /** Test-only: the system-actor registry; `SYSTEM_ACTORS` by default. */
  readonly systemActors?: SystemActorRegistry;
}

type Command<I, D> = (tx: Transaction, input: I) => Promise<CommandResult<D>>;
type IntegrationInput = Omit<ReasonedIntegrationInput, 'reasonCode'>;

export interface EcosystemApplication {
  readonly commands: {
    readonly createPartner: Command<CreatePartnerInput, PartnerDto>;
    readonly grantPartnerEntitlement: Command<GrantEntitlementInput, EntitlementDto>;
    readonly revokePartnerEntitlement: Command<RevokeEntitlementInput, EntitlementDto>;
    readonly mapExternalIdentifier: Command<MapExternalIdentifierInput, ExternalIdentifierDto>;
    readonly createIntegration: Command<CreateIntegrationInput, IntegrationStatusDto>;
    readonly configureIntegration: Command<IntegrationInput, IntegrationStatusDto>;
    readonly testIntegration: Command<IntegrationInput, IntegrationTestDto>;
    readonly activateIntegration: Command<IntegrationInput, IntegrationStatusDto>;
    readonly degradeIntegration: Command<ReasonedIntegrationInput, IntegrationStatusDto>;
    readonly recoverIntegration: Command<ReasonedIntegrationInput, IntegrationStatusDto>;
    readonly disableIntegration: Command<ReasonedIntegrationInput, IntegrationStatusDto>;
    readonly registerWebhookEndpoint: Command<RegisterEndpointInput, IntegrationStatusDto>;
    readonly retireWebhookEndpoint: Command<RetireEndpointInput, IntegrationStatusDto>;
    readonly rotateIntegrationCredential: Command<RotateCredentialInput, IntegrationStatusDto>;
    readonly syncExternalCatalog: Command<SyncCatalogInput, CatalogSyncDto>;
    /** FIX-ECO-005 (OD-W10-14 A): records a resolution; moves nothing else. */
    readonly resolveAttentionItem: Command<ResolveAttentionItemInput, AttentionItemDto>;
    /** FIX-MGMT-009 Part 2 (FIX-ECO-004 D-5): the only producer of a `WEBHOOK_TEST` delivery. */
    readonly sendTestDelivery: Command<SendTestDeliveryInput, WebhookDeliveryDto>;
  };
  /** Each query runs in its own transaction on the composition database. */
  readonly queries: {
    readonly listPartners: (page: PageRequest) => Promise<PageDto<PartnerSummaryDto>>;
    readonly getPartner: (partnerId: string) => Promise<PartnerDto>;
    readonly getPartnerEntitlements: (
      partnerId: string,
    ) => Promise<{ readonly items: readonly EntitlementDto[] }>;
    readonly resolveExternalIdentifier: (request: {
      readonly partnerId: string;
      readonly externalSource: string | null;
      readonly externalId: string | null;
    }) => Promise<ExternalIdentifierDto>;
    readonly getCatalogReference: (
      partnerId: string,
      referenceId: string,
    ) => Promise<CatalogReferenceDto>;
    readonly listIntegrations: (
      page: PageRequest & { readonly partnerId?: string },
    ) => Promise<PageDto<IntegrationSummaryDto>>;
    readonly getIntegrationStatus: (integrationId: string) => Promise<IntegrationStatusDto>;
    readonly getWebhookDelivery: (
      integrationId: string,
      deliveryId: string,
    ) => Promise<WebhookDeliveryDto>;
    /** FIX-ECO-005 (OD-W10-14 A): the items needing a person, `OPEN` by default. */
    readonly listAttentionItems: (
      page: PageRequest & { readonly state?: unknown },
    ) => Promise<PageDto<AttentionItemDto>>;
  };
  /**
   * `RecordInboundWebhook` for one partner ingress (plan D-11): the recorder the FIX-ECO-006 route
   * composes for `/webhooks/integrations/<partnerKey>` with the partner adapter's verifier.
   */
  readonly inboundRecorder: (options: {
    readonly partnerKey: string;
    readonly adapterKey: string;
  }) => InboundWebhookRecorder;
  /** Pinned by a composition test: `OUTBOX` since FIX-ECO-004. */
  readonly transitionSinkKind: TransitionSink['kind'];
}

/** The outbox writer over this domain's own repositories (FIX-ECO-004 plan D-1). */
function ecosystemTransitionSink(
  deps: { readonly outbox?: Outbox; readonly transitions?: TransitionSink },
  audit: (tx: Transaction, input: AuditEventInput) => Promise<unknown>,
): TransitionSink {
  if (deps.transitions !== undefined) return deps.transitions;
  if (deps.outbox === undefined) {
    throw new TypeError('the Ecosystem composition needs the outbox (FIX-ECO-004 plan D-1)');
  }
  return createOutboxTransitionSink({
    outbox: deps.outbox,
    readers: {
      partners: partnerRepository,
      integrations: integrationRepository,
      identifiers: externalIdentifierRepository,
      catalog: catalogReferenceRepository,
      deliveries: webhookDeliveryRepository,
      attention: attentionItemRepository,
    },
    audit,
  });
}

/** No resolver composed: every name is refused by the guard (`RESOLUTION`). */
const REFUSE_RESOLUTION: DestinationResolver = () =>
  Promise.reject(new Error('no destination resolver is composed'));

/** The shared command runtime of the application and the worker, over this domain's repositories. */
function ecosystemRuntime(
  deps: {
    readonly logger: Logger;
    readonly telemetry?: Telemetry;
    readonly adapters?: readonly PartnerPort[];
    readonly secrets?: SecretEnvironment;
    readonly resolveDestination?: DestinationResolver;
    readonly partnerCallTimeoutMs?: number;
    readonly clock?: () => Date;
  },
  transitions: TransitionSink,
  audit: (tx: Transaction, input: AuditEventInput) => Promise<unknown>,
): EcosystemRuntime {
  const telemetry = deps.telemetry ?? NOOP_TELEMETRY;
  const adapters = new Map((deps.adapters ?? []).map((adapter) => [adapter.adapterKey, adapter]));
  return Object.freeze({
    partners: partnerRepository,
    integrations: integrationRepository,
    entitlements: entitlementRepository,
    identifiers: externalIdentifierRepository,
    catalog: catalogReferenceRepository,
    checkpoints: syncCheckpointRepository,
    deliveries: webhookDeliveryRepository,
    operations: operationRepository,
    attention: attentionItemRepository,
    adapter: (adapterKey: string) => adapters.get(adapterKey),
    adapterKeys: Object.freeze([...adapters.keys()]),
    // only `INTEGRATION_SECRET_*` names are ever resolvable here (FIX-ECO-002 plan D-9)
    secrets: Object.freeze(
      Object.fromEntries(
        Object.entries(deps.secrets ?? {}).filter(([name]) => isIntegrationSecretVariable(name)),
      ),
    ),
    resolveDestination: deps.resolveDestination ?? REFUSE_RESOLUTION,
    partnerCallTimeoutMs: deps.partnerCallTimeoutMs ?? OUTBOUND_DELIVERY_SETTINGS.timeoutMs,
    transitions,
    logger: deps.logger.child({ domain: 'ecosystem' }),
    counter: telemetry.counter(ECOSYSTEM_COMMANDS_COUNTER),
    audit,
    clock: deps.clock ?? (() => new Date()),
  });
}

export function composeEcosystemApplication(deps: EcosystemApplicationDeps): EcosystemApplication {
  const audit = (tx: Transaction, input: AuditEventInput) =>
    recordAuditEvent(
      tx,
      input,
      deps.systemActors === undefined ? {} : { registry: deps.systemActors },
    );
  const transitions = ecosystemTransitionSink(deps, audit);
  const runtime = ecosystemRuntime(deps, transitions, audit);
  const commands: EcosystemApplication['commands'] = Object.freeze({
    createPartner: (tx, input) => createPartnerCommand(runtime, tx, input),
    grantPartnerEntitlement: (tx, input) => grantPartnerEntitlementCommand(runtime, tx, input),
    revokePartnerEntitlement: (tx, input) => revokePartnerEntitlementCommand(runtime, tx, input),
    mapExternalIdentifier: (tx, input) => mapExternalIdentifierCommand(runtime, tx, input),
    createIntegration: (tx, input) => createIntegrationCommand(runtime, tx, input),
    configureIntegration: (tx, input) => configureIntegrationCommand(runtime, tx, input),
    testIntegration: (tx, input) => testIntegrationCommand(runtime, tx, input),
    activateIntegration: (tx, input) => activateIntegrationCommand(runtime, tx, input),
    degradeIntegration: (tx, input) => degradeIntegrationCommand(runtime, tx, input),
    recoverIntegration: (tx, input) => recoverIntegrationCommand(runtime, tx, input),
    disableIntegration: (tx, input) => disableIntegrationCommand(runtime, tx, input),
    registerWebhookEndpoint: (tx, input) => registerWebhookEndpointCommand(runtime, tx, input),
    retireWebhookEndpoint: (tx, input) => retireWebhookEndpointCommand(runtime, tx, input),
    rotateIntegrationCredential: (tx, input) =>
      rotateIntegrationCredentialCommand(runtime, tx, input),
    syncExternalCatalog: (tx, input) => syncExternalCatalogCommand(runtime, tx, input),
    resolveAttentionItem: (tx, input) => resolveAttentionItemCommand(runtime, tx, input),
    sendTestDelivery: (tx, input) => sendTestDeliveryCommand(runtime, tx, input),
  });
  const read = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> => {
    if (deps.database === undefined) {
      return Promise.reject(new Error('an Ecosystem query needs the composition database'));
    }
    return deps.database.transaction(work);
  };
  const queries: EcosystemApplication['queries'] = Object.freeze({
    listPartners: (page) => read((tx) => listPartners(runtime, tx, page)),
    getPartner: (id) => read((tx) => getPartner(runtime, tx, id)),
    getPartnerEntitlements: (id) => read((tx) => getPartnerEntitlements(runtime, tx, id)),
    resolveExternalIdentifier: (request) =>
      read((tx) => resolveExternalIdentifier(runtime, tx, request)),
    getCatalogReference: (partnerId, referenceId) =>
      read((tx) => getCatalogReference(runtime, tx, partnerId, referenceId)),
    listIntegrations: (page) => read((tx) => listIntegrations(runtime, tx, page)),
    getIntegrationStatus: (id) => read((tx) => getIntegrationStatus(runtime, tx, id)),
    getWebhookDelivery: (integrationId, deliveryId) =>
      read((tx) => getWebhookDelivery(runtime, tx, integrationId, deliveryId)),
    listAttentionItems: (page) => read((tx) => listAttentionItems(runtime, tx, page)),
  });
  const application: EcosystemApplication = {
    commands,
    queries,
    inboundRecorder: (options) =>
      createInboundWebhookRecorder(runtime, {
        ...options,
        ...(deps.systemActors === undefined ? {} : { systemActors: deps.systemActors }),
      }),
    transitionSinkKind: transitions.kind,
  };
  return Object.freeze(application);
}
