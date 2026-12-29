/**
 * @fixora/domain-home-intelligence/application - the composition-root entry (`./application`).
 *
 * FIX-HOME-002 decision D1, in the pattern the founder confirmed as standard (OD-ID-002-04;
 * FIX-ID-002 D5): the commands run in the caller's request transaction (FIX-API-003 D2), so they
 * cannot sit behind the cross-domain facade of `public.ts`, which never accepts a `Transaction`
 * (ADR-0011 T2). This entry is imported only by the bootstraps and route modules of `apps/*`
 * (`ARCH_DOMAIN_APPLICATION_IMPORT`), and a route module reaches one domain's application entry at
 * most (`ARCH_ROUTE_SINGLE_APPLICATION`), so no route calls two domains' commands in one
 * transaction (ADR-0011 T1). Commands take `(tx, input)`; queries take their arguments and read on
 * their own transaction. Authorisation happens before, at the route's `access` declaration
 * (ADR-0011 S5); nothing here holds an `Authorizer`. Nothing here exports a repository (AC-12).
 */
import type { Database, Transaction } from '@fixora/platform-database';
import type { Logger, Telemetry } from '@fixora/platform-observability';
import type { Outbox } from '@fixora/platform-outbox';
import { isRecord } from '@fixora/shared-types';

import {
  type Clock,
  type CommandResult,
  type PropertyCommandInput,
  type SystemActorsOverride,
  createCommandRuntime,
} from '../application/commands/command-support.js';
import {
  GEOGRAPHY_MANAGE,
  type GeographyCommandInput,
  closeServiceRegion,
  openServiceRegion,
  renameCommunity,
  renameServiceRegion,
  updateMarket,
  updateServiceRegionCoverage,
} from '../application/commands/geography-commands.js';
import {
  type JoinWaitlistCommandInput,
  type LeaveWaitlistCommandInput,
  type RemoveUserWaitlistEntriesInput,
  HOME_WAITLIST_SIZE_GAUGE,
  WAITLIST_JOIN,
  WAITLIST_LEAVE,
  joinWaitlist,
  leaveWaitlist,
  removeUserWaitlistEntries,
} from '../application/commands/waitlist-commands.js';
import type { WaitlistConsentPort } from '../application/ports/waitlist-consent.js';
import {
  EQUIPMENT_WRITE,
  type IdentifyEquipmentCommandInput,
  addEquipment,
  addPropertySystem,
  identifyEquipment,
} from '../application/commands/equipment-commands.js';
import {
  FACT_DISPUTE,
  type FactCommandInput,
  disputePropertyFact,
  supersedePropertyFact,
} from '../application/commands/fact-commands.js';
import type { HomePermission } from '../application/commands/permission.js';
import {
  type CreatePropertyCommandInput,
  PROPERTY_ACTIVATE,
  PROPERTY_ARCHIVE,
  PROPERTY_CREATE,
  PROPERTY_UPDATE,
  activateProperty,
  archiveProperty,
  createProperty,
  readCreationHousehold,
  updatePropertyAddress,
} from '../application/commands/property-commands.js';
import type {
  CommunityResponse,
  MarketListResponse,
  MarketResponse,
  ServiceRegionResponse,
  ServiceabilityResponse,
  WaitlistDemandResponse,
  WaitlistEntriesRemovedResponse,
  WaitlistEntryLeftResponse,
  WaitlistEntryListResponse,
  WaitlistJoinedResponse,
  EquipmentAddedResponse,
  EquipmentDetailResponse,
  EquipmentIdentifiedResponse,
  EquipmentListResponse,
  FactDisputedResponse,
  FactSupersededResponse,
  PropertyListResponse,
  PropertyResponse,
  PropertySystemAddedResponse,
  PropertyTwinResponse,
  ProvenanceHistoryResponse,
  TechnicianEquipmentListResponse,
  TechnicianServiceAddressResponse,
  TechnicianPropertyContextResponse,
} from '../application/queries/dto.js';
import {
  PROPERTY_LIST,
  PROPERTY_READ,
  getEquipment,
  getProperty,
  getPropertyTwin,
  getProvenanceHistory,
  getTechnicianPropertyContext,
  getServiceAddressForTechnician,
  listEquipmentForTechnician,
  listEquipment,
  listPropertiesByIds,
} from '../application/queries/property-queries.js';
import {
  GEOGRAPHY_READ,
  HOME_SERVICEABILITY_COUNTER,
  SERVICEABILITY_CHECK,
  WAITLIST_READ,
  WAITLIST_READ_DEMAND,
  checkServiceability,
  getWaitlistDemand,
  listMarkets,
  listMyWaitlistEntries,
  observeWaitlistSize,
} from '../application/queries/geography-queries.js';
import {
  type ServiceHistoryResponse,
  listServiceHistory,
} from '../application/queries/service-history-queries.js';
import {
  type RecordMaintenanceCompletionCommandInput,
  type RecordWarrantyCommandInput,
  recordMaintenanceCompletion,
  recordWarranty,
} from '../application/commands/record-commands.js';
import {
  type MaintenanceRecordListResponse,
  type MaintenanceRecordResponse,
  type WarrantyListResponse,
  type WarrantyResponse,
  listMaintenanceRecords,
  listWarranties,
} from '../application/queries/record-queries.js';
import { geographyRepository } from '../infrastructure/repositories/geography-repository.js';
import { propertyRepository } from '../infrastructure/repositories/property-repository.js';

export { HOME_ERRORS } from '../domain/errors/home-errors.js';
export { HOME_COMMANDS_COUNTER } from '../application/commands/command-support.js';
export type {
  Clock,
  CommandOutcome,
  CommandResult,
  PropertyCommandInput,
  SystemActor,
  SystemActorsOverride,
  UserActor,
} from '../application/commands/command-support.js';
export type { GeographyCommandInput } from '../application/commands/geography-commands.js';
export type {
  JoinWaitlistCommandInput,
  LeaveWaitlistCommandInput,
  RemoveUserWaitlistEntriesInput,
} from '../application/commands/waitlist-commands.js';
export {
  HOME_WAITLIST_SIZE_GAUGE,
  REMOVE_USER_WAITLIST_ENTRIES_KEYS,
} from '../application/commands/waitlist-commands.js';
export { HOME_SERVICEABILITY_COUNTER } from '../application/queries/geography-queries.js';
export {
  type StaticWaitlistConsent,
  type WaitlistConsentPort,
  type WaitlistConsentStatus,
  WAITLIST_CONSENT_STATUSES,
  createStaticWaitlistConsent,
} from '../application/ports/waitlist-consent.js';
export type { TransitionRecord } from '../domain/state-machines/operation-support.js';
export type { HomePermission, HomeResourceType } from '../application/commands/permission.js';
export type { CreatePropertyCommandInput } from '../application/commands/property-commands.js';
export type { IdentifyEquipmentCommandInput } from '../application/commands/equipment-commands.js';
export type { FactCommandInput } from '../application/commands/fact-commands.js';
export type * from '../application/queries/dto.js';
export {
  EQUIPMENT_WRITE,
  FACT_DISPUTE,
  GEOGRAPHY_MANAGE,
  GEOGRAPHY_READ,
  PROPERTY_ACTIVATE,
  PROPERTY_ARCHIVE,
  PROPERTY_CREATE,
  PROPERTY_LIST,
  PROPERTY_READ,
  PROPERTY_UPDATE,
  SERVICEABILITY_CHECK,
  WAITLIST_JOIN,
  WAITLIST_LEAVE,
  WAITLIST_READ,
  WAITLIST_READ_DEMAND,
  readCreationHousehold,
};

/**
 * Every permission FIX-HOME-002 declares (decision D2; the plan's section 1.2.2 table), each held
 * equal to its `identity.permissions` row of migration `identity-home-permissions` (AC-13).
 */
export const HOME_PERMISSIONS: readonly HomePermission[] = Object.freeze([
  PROPERTY_LIST,
  PROPERTY_CREATE,
  PROPERTY_READ,
  PROPERTY_UPDATE,
  PROPERTY_ACTIVATE,
  PROPERTY_ARCHIVE,
  EQUIPMENT_WRITE,
  FACT_DISPUTE,
]);

/**
 * Every permission FIX-HOME-006 declares (decision D4; the plan's section 1.2.2 table), each held
 * equal to its `identity.permissions` row of migration `identity-home-geography-permissions`
 * (AC-19).
 */
export const HOME_GEOGRAPHY_PERMISSIONS: readonly HomePermission[] = Object.freeze([
  SERVICEABILITY_CHECK,
  WAITLIST_JOIN,
  WAITLIST_LEAVE,
  WAITLIST_READ,
  GEOGRAPHY_READ,
  GEOGRAPHY_MANAGE,
  WAITLIST_READ_DEMAND,
]);

export interface HomeIntelligenceApplicationOptions {
  /** The handle the queries read on, each in its own transaction. */
  readonly database: Database;
  /**
   * The transactional outbox the property commands append their canonical events through
   * (FIX-HOME-004 D5, D6), built by the composition root over the loaded event contracts
   * (`createOutbox({ contracts: loadEventContracts(...) })`). Required.
   */
  readonly outbox: Outbox;
  /** The domain log line of every command (D6), through the FIX-PLAT-002 logger port. */
  readonly logger: Logger;
  /** The `home.commands` counter (D6), through the FIX-OBS-002 telemetry port. */
  readonly telemetry: Telemetry;
  /** Test-only: a fixed clock for `observedAt` and `disputedAt`; production reads the time. */
  readonly clock?: Clock;
  /**
   * The waitlist-consent port (FIX-HOME-006 D8), built by the composition root over Customer &
   * Identity's facade on the decision pool. Without it `JoinWaitlist` fails closed.
   */
  readonly waitlistConsent?: WaitlistConsentPort;
  /** Test-only: the system-actor registry and keys of `RemoveUserWaitlistEntries` (D10). */
  readonly systemActors?: SystemActorsOverride;
  /**
   * The fact attributes a technician may see in the brief (FIX-TECH-006; OD-W4-16). Governed
   * configuration; absent means empty, so no fact is served (fail closed).
   */
  readonly technicianFactAllowlist?: readonly string[];
}

type Command<I, R> = (tx: Transaction, input: I) => Promise<CommandResult<R>>;

/** The Wave 1 commands (requirement invariant 1), each in the caller's transaction. */
export interface HomeIntelligenceCommands {
  readonly createProperty: Command<CreatePropertyCommandInput, PropertyResponse>;
  readonly updatePropertyAddress: Command<PropertyCommandInput, PropertyResponse>;
  readonly activateProperty: Command<PropertyCommandInput, PropertyResponse>;
  readonly archiveProperty: Command<PropertyCommandInput, PropertyResponse>;
  readonly addPropertySystem: Command<PropertyCommandInput, PropertySystemAddedResponse>;
  readonly addEquipment: Command<PropertyCommandInput, EquipmentAddedResponse>;
  readonly identifyEquipment: Command<IdentifyEquipmentCommandInput, EquipmentIdentifiedResponse>;
  readonly disputePropertyFact: Command<FactCommandInput, FactDisputedResponse>;
  readonly supersedePropertyFact: Command<FactCommandInput, FactSupersededResponse>;
  // FIX-HOME-006
  readonly joinWaitlist: Command<JoinWaitlistCommandInput, WaitlistJoinedResponse>;
  readonly leaveWaitlist: Command<LeaveWaitlistCommandInput, WaitlistEntryLeftResponse>;
  readonly removeUserWaitlistEntries: Command<
    RemoveUserWaitlistEntriesInput,
    WaitlistEntriesRemovedResponse
  >;
  readonly updateMarket: Command<GeographyCommandInput, MarketResponse>;
  readonly renameServiceRegion: Command<GeographyCommandInput, ServiceRegionResponse>;
  readonly renameCommunity: Command<GeographyCommandInput, CommunityResponse>;
  readonly updateServiceRegionCoverage: Command<GeographyCommandInput, ServiceRegionResponse>;
  readonly openServiceRegion: Command<GeographyCommandInput, ServiceRegionResponse>;
  readonly closeServiceRegion: Command<GeographyCommandInput, ServiceRegionResponse>;
  // FIX-HOME-009 (D-5): each also records a correction, named by the input's predecessor id
  readonly recordWarranty: Command<RecordWarrantyCommandInput, WarrantyResponse>;
  readonly recordMaintenanceCompletion: Command<
    RecordMaintenanceCompletionCommandInput,
    MaintenanceRecordResponse
  >;
}

/** The Wave 1 queries (requirement invariant 2), each on its own read transaction. */
export interface HomeIntelligenceQueries {
  readonly getProperty: (propertyId: string) => Promise<PropertyResponse>;
  readonly getPropertyTwin: (propertyId: string) => Promise<PropertyTwinResponse>;
  readonly listEquipment: (propertyId: string) => Promise<EquipmentListResponse>;
  readonly getEquipment: (
    propertyId: string,
    equipmentId: string,
  ) => Promise<EquipmentDetailResponse>;
  readonly getProvenanceHistory: (
    propertyId: string,
    factId: string,
  ) => Promise<ProvenanceHistoryResponse>;
  readonly listPropertiesByIds: (propertyIds: readonly string[]) => Promise<PropertyListResponse>;
  /** FIX-TECH-006: `GetPropertyContextForTechnician`, the allowlisted technician projection. */
  readonly getPropertyContextForTechnician: (
    propertyId: string,
    equipmentId: string | null,
  ) => Promise<TechnicianPropertyContextResponse>;
  /**
   * FIX-SVC-008 D-11 (G-SVC-008-1 option A): `ListEquipmentForTechnician`, every equipment item's
   * id and category key and the systems' categories (an archived or unknown property is
   * `HOME_PROPERTY_NOT_FOUND`). The route authorises.
   */
  readonly listEquipmentForTechnician: (
    propertyId: string,
  ) => Promise<TechnicianEquipmentListResponse>;
  /** OD-W4-09 (recommendation A): `GetServiceAddressForTechnician`, one line. The caller authorises. */
  readonly getServiceAddressForTechnician: (
    propertyId: string,
  ) => Promise<TechnicianServiceAddressResponse>;
  // FIX-HOME-006
  readonly checkServiceability: (postalCode: unknown) => Promise<ServiceabilityResponse>;
  readonly listMyWaitlistEntries: (userId: string) => Promise<WaitlistEntryListResponse>;
  readonly listMarkets: () => Promise<MarketListResponse>;
  readonly getWaitlistDemand: () => Promise<WaitlistDemandResponse>;
  /**
   * FIX-HOME-008 D-10: `ListServiceHistory`, one page of a property's completed work (newest first;
   * `after` is the previous page's `next_after`), only the entries whose request
   * `requestingUserId` created (OD-W7-09 placeholder C, enforced in the query). Property access is
   * authorised by the route (FIX-HO-015).
   */
  readonly listServiceHistory: (
    propertyId: string,
    requestingUserId: string,
    after?: string,
  ) => Promise<ServiceHistoryResponse>;
  /**
   * FIX-HOME-009 D-13: `ListWarranties` and `ListMaintenanceRecords`, one page of the property's
   * entries (newest first; `after` is the previous page's `next_after`), exactly as entered, with
   * their source and status; no computed state. Property access is authorised by the route.
   */
  readonly listWarranties: (propertyId: string, after?: string) => Promise<WarrantyListResponse>;
  readonly listMaintenanceRecords: (
    propertyId: string,
    after?: string,
  ) => Promise<MaintenanceRecordListResponse>;
}

/** Metrics read from committed data on their own transaction (FIX-HOME-006 D12, R2). */
export interface HomeIntelligenceObservations {
  /**
   * Sets the `home.waitlist.size` gauge from the committed waitlist. The API route calls it in its
   * `afterCommit` hook after a join or leave; a consumer that removes entries calls it after its own
   * commit. Never fails.
   */
  readonly waitlistSize: () => Promise<void>;
}

export interface HomeIntelligenceApplication {
  readonly commands: HomeIntelligenceCommands;
  readonly queries: HomeIntelligenceQueries;
  readonly observations: HomeIntelligenceObservations;
}

export function createHomeIntelligenceApplication(
  options: HomeIntelligenceApplicationOptions,
): HomeIntelligenceApplication {
  if (!isRecord(options)) {
    throw new TypeError('createHomeIntelligenceApplication: options must be an object');
  }
  const { database } = options;
  if (!isRecord(database) || typeof database.transaction !== 'function') {
    throw new TypeError('createHomeIntelligenceApplication: database must be a Database');
  }
  const runtime = createCommandRuntime({
    repository: propertyRepository,
    outbox: options.outbox,
    geography: geographyRepository,
    logger: options.logger,
    telemetry: options.telemetry,
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    ...(options.waitlistConsent === undefined ? {} : { waitlistConsent: options.waitlistConsent }),
    ...(options.systemActors === undefined ? {} : { systemActors: options.systemActors }),
  });
  const reads = Object.freeze({
    database,
    repository: propertyRepository,
    geography: geographyRepository,
    technicianFactAllowlist: Object.freeze([...(options.technicianFactAllowlist ?? [])]),
  });
  const geographyReads = Object.freeze({
    database,
    geography: geographyRepository,
    checks: options.telemetry.counter(HOME_SERVICEABILITY_COUNTER),
    waitlistSize: options.telemetry.gauge(HOME_WAITLIST_SIZE_GAUGE),
  });
  const commands: HomeIntelligenceCommands = {
    createProperty: (tx, input) => createProperty(runtime, tx, input),
    updatePropertyAddress: (tx, input) => updatePropertyAddress(runtime, tx, input),
    activateProperty: (tx, input) => activateProperty(runtime, tx, input),
    archiveProperty: (tx, input) => archiveProperty(runtime, tx, input),
    addPropertySystem: (tx, input) => addPropertySystem(runtime, tx, input),
    addEquipment: (tx, input) => addEquipment(runtime, tx, input),
    identifyEquipment: (tx, input) => identifyEquipment(runtime, tx, input),
    disputePropertyFact: (tx, input) => disputePropertyFact(runtime, tx, input),
    supersedePropertyFact: (tx, input) => supersedePropertyFact(runtime, tx, input),
    joinWaitlist: (tx, input) => joinWaitlist(runtime, tx, input),
    leaveWaitlist: (tx, input) => leaveWaitlist(runtime, tx, input),
    removeUserWaitlistEntries: (tx, input) => removeUserWaitlistEntries(runtime, tx, input),
    updateMarket: (tx, input) => updateMarket(runtime, tx, input),
    renameServiceRegion: (tx, input) => renameServiceRegion(runtime, tx, input),
    renameCommunity: (tx, input) => renameCommunity(runtime, tx, input),
    updateServiceRegionCoverage: (tx, input) => updateServiceRegionCoverage(runtime, tx, input),
    openServiceRegion: (tx, input) => openServiceRegion(runtime, tx, input),
    closeServiceRegion: (tx, input) => closeServiceRegion(runtime, tx, input),
    recordWarranty: (tx, input) => recordWarranty(runtime, tx, input),
    recordMaintenanceCompletion: (tx, input) => recordMaintenanceCompletion(runtime, tx, input),
  };
  const queries: HomeIntelligenceQueries = {
    getProperty: (propertyId) => getProperty(reads, propertyId),
    getPropertyTwin: (propertyId) => getPropertyTwin(reads, propertyId),
    listEquipment: (propertyId) => listEquipment(reads, propertyId),
    getEquipment: (propertyId, equipmentId) => getEquipment(reads, propertyId, equipmentId),
    getProvenanceHistory: (propertyId, factId) => getProvenanceHistory(reads, propertyId, factId),
    listPropertiesByIds: (propertyIds) => listPropertiesByIds(reads, propertyIds),
    getPropertyContextForTechnician: (propertyId, equipmentId) =>
      getTechnicianPropertyContext(reads, propertyId, equipmentId),
    listEquipmentForTechnician: (propertyId) => listEquipmentForTechnician(reads, propertyId),
    getServiceAddressForTechnician: (propertyId) =>
      getServiceAddressForTechnician(reads, propertyId),
    checkServiceability: (postalCode) => checkServiceability(geographyReads, postalCode),
    listMyWaitlistEntries: (userId) => listMyWaitlistEntries(geographyReads, userId),
    listMarkets: () => listMarkets(geographyReads),
    getWaitlistDemand: () => getWaitlistDemand(geographyReads),
    listServiceHistory: (propertyId, requestingUserId, after) =>
      listServiceHistory({ database }, propertyId, requestingUserId, after),
    listWarranties: (propertyId, after) => listWarranties({ database }, propertyId, after),
    listMaintenanceRecords: (propertyId, after) =>
      listMaintenanceRecords({ database }, propertyId, after),
  };
  const observations: HomeIntelligenceObservations = {
    waitlistSize: () => observeWaitlistSize(geographyReads),
  };
  return Object.freeze({
    commands: Object.freeze(commands),
    queries: Object.freeze(queries),
    observations: Object.freeze(observations),
  });
}

// FIX-HOME-007 (ADR-0017): the Home Intelligence side of the two-phase waitlist deletion protocol.
// Composable units, not switched on by any deployable: see the README ("Waitlist deletion").
export {
  type DeletionOutcome as WaitlistDeletionOutcome,
  type RecordIntentInput as RecordWaitlistDeletionIntentInput,
  type WaitlistDeletionDeps,
  type WaitlistHardDeleteOptions,
  type WaitlistHardDeleteRuntime,
  type WaitlistHardDeleteSummary,
  applyClearance as applyWaitlistDeletionClearance,
  applyVeto as applyWaitlistDeletionVeto,
  recordAccountDeletionIntent as recordWaitlistAccountDeletionIntent,
  recordConsentWithdrawalIntent as recordWaitlistConsentWithdrawalIntent,
  reopenIntent as reopenWaitlistDeletionIntent,
  runWaitlistHardDeletePass,
} from '../application/commands/waitlist-deletion-operations.js';
export { createWaitlistDeletionConsumers } from '../application/commands/waitlist-deletion-consumers.js';
export {
  ACCOUNT_DELETED_CONSUMER,
  CONSENT_WITHDRAWN_CONSUMER,
  DELETION_CLEARED_CONSUMER,
  DELETION_REOPENED_CONSUMER,
  DELETION_VETOED_CONSUMER,
  HARD_DELETE_ACTOR_KEY as WAITLIST_HARD_DELETE_ACTOR_KEY,
  WAITLIST_CONSENT_TYPE,
} from '../domain/value-objects/waitlist-deletion.js';

// FIX-ID-006 Part C: the privacy-export section consumer (not composed by any production deployable yet).
export {
  PRIVACY_EXPORT_CONSUMER,
  PRIVACY_EXPORT_SECTION_FILE,
  type PrivacyExportSectionDeps,
  createPrivacyExportConsumer,
} from '../application/commands/privacy-export-section.js';

// FIX-HOME-008: the completed-work learning consumers (composed by fixora-worker, D-15) and the
// service-history read model's response types.
export {
  PART_INSTALLED_CONSUMER,
  SERVICE_HISTORY_CONSUMERS,
  SERVICE_OUTCOME_RECORDED_CONSUMER,
  SERVICE_REQUESTED_CONSUMER,
  type ServiceHistoryConsumerOptions,
  TECHNICIAN_FINDING_RECORDED_CONSUMER,
  WORK_COMPLETED_CONSUMER,
  createServiceHistoryConsumers,
} from '../infrastructure/projections/service-history-consumers.js';

// FIX-SVC-008 (FIX-HOME-008 Part 2): the technician-confirmed equipment facts of PART_INSTALLED
// version 2 (composed by fixora-worker, D-16) and the technician's equipment list (D-11).
export {
  EQUIPMENT_FACT_AUDIT_ACTIONS,
  type EquipmentFactConsumerOptions,
  PART_INSTALLED_EQUIPMENT_FACTS_CONSUMER,
  createEquipmentFactConsumer,
} from '../infrastructure/projections/equipment-fact-consumer.js';
export type { TechnicianServiceAddressResponse } from '../application/queries/dto.js';
export type { TechnicianEquipmentListResponse } from '../application/queries/dto.js';
export {
  SERVICE_HISTORY_PAGE_LIMIT,
  type ProjectedStatus,
  type ServiceHistoryEntryResponse,
  type ServiceHistoryFindingResponse,
  type ServiceHistoryOutcomeResponse,
  type ServiceHistoryPartResponse,
  type ServiceHistoryResponse,
} from '../application/queries/service-history-queries.js';

// FIX-HOME-009: the homeowner's warranty entries and maintenance records (plan D-1 to D-14).
export type {
  RecordMaintenanceCompletionCommandInput,
  RecordWarrantyCommandInput,
} from '../application/commands/record-commands.js';
export {
  MAINTENANCE_RECORD_FIELDS,
  WARRANTY_FIELDS,
} from '../application/commands/record-commands.js';
export {
  HOME_RECORD_PAGE_LIMIT,
  type MaintenanceRecordListResponse,
  type MaintenanceRecordResponse,
  type WarrantyListResponse,
  type WarrantyResponse,
} from '../application/queries/record-queries.js';
export {
  MAX_MAINTENANCE_DESCRIPTION_LENGTH,
  MAX_PROVIDER_NAME_LENGTH,
  type RecordStatus,
  type RecordSubject,
} from '../domain/value-objects/records.js';
