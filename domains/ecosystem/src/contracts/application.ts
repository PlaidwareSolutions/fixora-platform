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
} from '@fixora/platform-integrations';
import { NOOP_TELEMETRY, type Logger, type Telemetry } from '@fixora/platform-observability';
import { RETENTION_CLASSES, type RetentionRegistry } from '@fixora/platform-retention';

import { createEcosystemConsumers } from '../application/commands/erasure-held-report.js';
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
import {
  PENDING_TRANSITION_SINK,
  type TransitionSink,
} from '../application/ports/transition-sink.js';
import type {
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
  listIntegrations,
  listPartners,
  resolveExternalIdentifier,
} from '../application/queries/queries.js';
import {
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
export {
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
export type { TransitionContext, TransitionSink } from '../application/ports/transition-sink.js';
export { LIST_LIMIT } from '../application/queries/queries.js';
export { ECOSYSTEM_ERRORS } from '../domain/errors/ecosystem-errors.js';
export { ECOSYSTEM_RULE_ERRORS } from '../domain/errors/ecosystem-rule-errors.js';
export { INTEGRATION_APPLICATION_ERRORS } from '../domain/errors/integration-errors.js';
export type { CommandResult } from '../application/commands/runtime.js';
export type {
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
  /** A test registry; it also reaches the audit writer, so the actor is a registered one. */
  readonly systemActors?: SystemActorRegistry;
  /** A test retention registry; the platform's otherwise. */
  readonly retention?: RetentionRegistry;
}

export interface EcosystemWorker {
  readonly consumers: readonly EventConsumer[];
}

/** The Ecosystem part of `fixora-worker`: its event consumers. Nothing is scheduled. */
export function createEcosystemWorker(deps: EcosystemWorkerDeps = {}): EcosystemWorker {
  const audit = (tx: Transaction, input: AuditEventInput) =>
    recordAuditEvent(
      tx,
      input,
      deps.systemActors === undefined ? {} : { registry: deps.systemActors },
    );
  return Object.freeze({
    consumers: createEcosystemConsumers({
      audit,
      systemActors: deps.systemActors ?? SYSTEM_ACTORS,
      retention: deps.retention ?? RETENTION_CLASSES,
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
  /** Absent: `PENDING_TRANSITION_SINK` until FIX-ECO-004 (plan D-12). */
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
  };
  /**
   * `RecordInboundWebhook` for one partner ingress (plan D-11): the recorder the FIX-ECO-006 route
   * composes for `/webhooks/integrations/<partnerKey>` with the partner adapter's verifier.
   */
  readonly inboundRecorder: (options: {
    readonly partnerKey: string;
    readonly adapterKey: string;
  }) => InboundWebhookRecorder;
  /** Pinned by a composition test: `PENDING` until FIX-ECO-004. */
  readonly transitionSinkKind: TransitionSink['kind'];
}

/** No resolver composed: every name is refused by the guard (`RESOLUTION`). */
const REFUSE_RESOLUTION: DestinationResolver = () =>
  Promise.reject(new Error('no destination resolver is composed'));

export function composeEcosystemApplication(deps: EcosystemApplicationDeps): EcosystemApplication {
  const telemetry = deps.telemetry ?? NOOP_TELEMETRY;
  const audit = (tx: Transaction, input: AuditEventInput) =>
    recordAuditEvent(
      tx,
      input,
      deps.systemActors === undefined ? {} : { registry: deps.systemActors },
    );
  const adapters = new Map((deps.adapters ?? []).map((adapter) => [adapter.adapterKey, adapter]));
  const transitions = deps.transitions ?? PENDING_TRANSITION_SINK;
  const runtime: EcosystemRuntime = Object.freeze({
    partners: partnerRepository,
    integrations: integrationRepository,
    entitlements: entitlementRepository,
    identifiers: externalIdentifierRepository,
    catalog: catalogReferenceRepository,
    checkpoints: syncCheckpointRepository,
    deliveries: webhookDeliveryRepository,
    operations: operationRepository,
    adapter: (adapterKey: string) => adapters.get(adapterKey),
    secrets: Object.freeze({ ...(deps.secrets ?? {}) }),
    resolveDestination: deps.resolveDestination ?? REFUSE_RESOLUTION,
    partnerCallTimeoutMs: deps.partnerCallTimeoutMs ?? OUTBOUND_DELIVERY_SETTINGS.timeoutMs,
    transitions,
    logger: deps.logger.child({ domain: 'ecosystem' }),
    counter: telemetry.counter(ECOSYSTEM_COMMANDS_COUNTER),
    audit,
    clock: deps.clock ?? (() => new Date()),
  });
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
