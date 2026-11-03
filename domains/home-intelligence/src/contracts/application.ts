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
import { isRecord } from '@fixora/shared-types';

import {
  type Clock,
  type CommandResult,
  type PropertyCommandInput,
  createCommandRuntime,
} from '../application/commands/command-support.js';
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
} from '../application/queries/dto.js';
import {
  PROPERTY_LIST,
  PROPERTY_READ,
  getEquipment,
  getProperty,
  getPropertyTwin,
  getProvenanceHistory,
  listEquipment,
  listPropertiesByIds,
} from '../application/queries/property-queries.js';
import { propertyRepository } from '../infrastructure/repositories/property-repository.js';

export { HOME_ERRORS } from '../domain/errors/home-errors.js';
export { HOME_COMMANDS_COUNTER } from '../application/commands/command-support.js';
export type {
  Clock,
  CommandOutcome,
  CommandResult,
  PropertyCommandInput,
  UserActor,
} from '../application/commands/command-support.js';
export type { TransitionRecord } from '../domain/state-machines/operation-support.js';
export type { HomePermission, HomeResourceType } from '../application/commands/permission.js';
export type { CreatePropertyCommandInput } from '../application/commands/property-commands.js';
export type { IdentifyEquipmentCommandInput } from '../application/commands/equipment-commands.js';
export type { FactCommandInput } from '../application/commands/fact-commands.js';
export type * from '../application/queries/dto.js';
export {
  EQUIPMENT_WRITE,
  FACT_DISPUTE,
  PROPERTY_ACTIVATE,
  PROPERTY_ARCHIVE,
  PROPERTY_CREATE,
  PROPERTY_LIST,
  PROPERTY_READ,
  PROPERTY_UPDATE,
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

export interface HomeIntelligenceApplicationOptions {
  /** The handle the queries read on, each in its own transaction. */
  readonly database: Database;
  /** The domain log line of every command (D6), through the FIX-PLAT-002 logger port. */
  readonly logger: Logger;
  /** The `home.commands` counter (D6), through the FIX-OBS-002 telemetry port. */
  readonly telemetry: Telemetry;
  /** Test-only: a fixed clock for `observedAt` and `disputedAt`; production reads the time. */
  readonly clock?: Clock;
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
}

export interface HomeIntelligenceApplication {
  readonly commands: HomeIntelligenceCommands;
  readonly queries: HomeIntelligenceQueries;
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
    logger: options.logger,
    telemetry: options.telemetry,
    ...(options.clock === undefined ? {} : { clock: options.clock }),
  });
  const reads = Object.freeze({ database, repository: propertyRepository });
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
  };
  const queries: HomeIntelligenceQueries = {
    getProperty: (propertyId) => getProperty(reads, propertyId),
    getPropertyTwin: (propertyId) => getPropertyTwin(reads, propertyId),
    listEquipment: (propertyId) => listEquipment(reads, propertyId),
    getEquipment: (propertyId, equipmentId) => getEquipment(reads, propertyId, equipmentId),
    getProvenanceHistory: (propertyId, factId) => getProvenanceHistory(reads, propertyId, factId),
    listPropertiesByIds: (propertyIds) => listPropertiesByIds(reads, propertyIds),
  };
  return Object.freeze({ commands: Object.freeze(commands), queries: Object.freeze(queries) });
}
