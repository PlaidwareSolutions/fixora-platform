import type { Transaction } from '@fixora/platform-database';

import type { PropertyAggregate } from '../../domain/aggregates/property.js';
import { identifyEquipment as identifyEquipmentOperation } from '../../domain/state-machines/fact-operations.js';
import type { FactAssertion } from '../../domain/state-machines/operation-support.js';
import {
  addEquipment as addEquipmentOperation,
  addPropertySystem as addPropertySystemOperation,
} from '../../domain/state-machines/property-operations.js';
import { isEquipmentCategory, isSystemCategory } from '../../domain/value-objects/categories.js';
import {
  type IdentifierType,
  isIdentifierType,
  isIdentifierValue,
} from '../../domain/value-objects/fact.js';
import type {
  EquipmentAddedResponse,
  EquipmentIdentifiedResponse,
  PropertySystemAddedResponse,
} from '../queries/dto.js';
import { storedFactResponse, toEquipmentResponse, toSystemResponse } from '../queries/mapping.js';
import {
  type CommandResult,
  type CommandRuntime,
  type PropertyCommandInput,
  createdFacts,
  readId,
  requestInvalid,
  runOnProperty,
} from './command-support.js';
import {
  equipmentAddedEvent,
  equipmentIdentifiedEvent,
  propertySystemAddedEvent,
} from './home-events.js';
import { declareHomePermission } from './permission.js';

/**
 * The systems and equipment commands (FIX-HOME-002 decisions D2, D6, D9 and D12):
 * `AddPropertySystem`, `AddEquipment` and `IdentifyEquipment`, each over its FIX-HOME-003
 * operation. Every fact they record is the homeowner's statement: source `USER_PROVIDED`, status
 * `REPORTED`, the acting user as `created_by`, observed at the request time. No request field
 * chooses a source or a status (AC-11). Ids are server-generated. A model or serial number never
 * reaches an error, a log line, an audit summary or the command's response.
 */

export const EQUIPMENT_WRITE = declareHomePermission({
  key: 'equipment.write',
  resourceType: 'property',
  description:
    "Record a property's equipment items and their model and serial numbers (AddEquipment, IdentifyEquipment).",
});

/** The homeowner's assertion of a new fact (D6): `USER_PROVIDED`, whose only status is `REPORTED`. */
export function userAssertion(observedAt: Date): FactAssertion {
  return Object.freeze({ sourceType: 'USER_PROVIDED', observedAt });
}

function readCategory(value: unknown, isCategory: (value: unknown) => boolean): string {
  if (typeof value !== 'string' || !isCategory(value)) throw requestInvalid(['category_key']);
  return value;
}

function systemAdded(
  saved: PropertyAggregate,
  systemId: string,
  factId: string,
): PropertySystemAddedResponse {
  const system = saved.systems.find((item) => item.id === systemId);
  if (system === undefined)
    throw new Error('AddPropertySystem: the saved aggregate lacks the system');
  return Object.freeze({
    property_id: saved.property.id,
    version: saved.property.version,
    system: toSystemResponse(system),
    fact: storedFactResponse(saved, factId),
  });
}

export function addPropertySystem(
  runtime: CommandRuntime,
  tx: Transaction,
  input: PropertyCommandInput,
): Promise<CommandResult<PropertySystemAddedResponse>> {
  const systemId = runtime.newId();
  const factId = runtime.newId();
  return runOnProperty(runtime, tx, input, {
    operation: 'AddPropertySystem',
    action: 'home.property_system.add',
    outcome: 'created',
    fields: ['category_key'],
    read: (body) => readCategory(body.category_key, isSystemCategory),
    run: (aggregate, categoryKey, actor) =>
      addPropertySystemOperation(
        aggregate,
        {
          systemId,
          categoryKey,
          categoryFactId: factId,
          assertion: userAssertion(runtime.clock()),
        },
        actor,
      ),
    summary: (transition) => ({ system_id: systemId, facts: createdFacts(transition) }),
    respond: (saved) => systemAdded(saved, systemId, factId),
    event: (saved, transition, geography) =>
      propertySystemAddedEvent({ saved, transition, geography }, { systemId }),
  });
}

export function addEquipment(
  runtime: CommandRuntime,
  tx: Transaction,
  input: PropertyCommandInput,
): Promise<CommandResult<EquipmentAddedResponse>> {
  const equipmentId = runtime.newId();
  const factId = runtime.newId();
  return runOnProperty(runtime, tx, input, {
    operation: 'AddEquipment',
    action: 'home.equipment.add',
    outcome: 'created',
    fields: ['system_id', 'category_key'],
    read: (body) => ({
      systemId: readId(body.system_id, 'system_id'),
      categoryKey: readCategory(body.category_key, isEquipmentCategory),
    }),
    run: (aggregate, fields, actor) =>
      addEquipmentOperation(
        aggregate,
        {
          equipmentId,
          systemId: fields.systemId,
          categoryKey: fields.categoryKey,
          categoryFactId: factId,
          assertion: userAssertion(runtime.clock()),
        },
        actor,
      ),
    summary: (transition) => ({ equipment_id: equipmentId, facts: createdFacts(transition) }),
    event: (saved, transition, geography) => {
      const equipment = saved.equipment.find((item) => item.id === equipmentId);
      if (equipment === undefined) {
        throw new Error('AddEquipment: the saved aggregate lacks the equipment item');
      }
      return equipmentAddedEvent(
        { saved, transition, geography },
        { systemId: equipment.systemId, equipmentId },
      );
    },
    respond: (saved) => {
      const equipment = saved.equipment.find((item) => item.id === equipmentId);
      if (equipment === undefined) {
        throw new Error('AddEquipment: the saved aggregate lacks the equipment item');
      }
      return Object.freeze({
        property_id: saved.property.id,
        version: saved.property.version,
        equipment: toEquipmentResponse(saved, equipment),
        fact: storedFactResponse(saved, factId),
      });
    },
  });
}

export interface IdentifyEquipmentCommandInput extends PropertyCommandInput {
  /** The path's equipment id, validated here. */
  readonly equipmentId: string;
}

export function identifyEquipment(
  runtime: CommandRuntime,
  tx: Transaction,
  input: IdentifyEquipmentCommandInput,
): Promise<CommandResult<EquipmentIdentifiedResponse>> {
  const factId = runtime.newId();
  return runOnProperty(runtime, tx, input, {
    operation: 'IdentifyEquipment',
    action: 'home.equipment.identify',
    outcome: 'created',
    fields: ['identifier_type', 'value'],
    read: (body) => {
      const equipmentId = readId(input.equipmentId, 'equipment_id');
      if (!isIdentifierType(body.identifier_type)) throw requestInvalid(['identifier_type']);
      if (!isIdentifierValue(body.value)) throw requestInvalid(['value']);
      return {
        equipmentId,
        identifierType: body.identifier_type satisfies IdentifierType,
        value: body.value,
      };
    },
    run: (aggregate, fields, actor) =>
      identifyEquipmentOperation(
        aggregate,
        { ...fields, factId, assertion: userAssertion(runtime.clock()) },
        actor,
      ),
    summary: (transition) => ({
      equipment_id: readId(input.equipmentId, 'equipment_id'),
      facts: transition.facts.map((fact) => ({ fact_id: fact.factId, status: fact.to })),
    }),
    event: (saved, transition, geography) => {
      const identifier = saved.identifiers.find((item) => item.factId === factId);
      if (identifier === undefined) {
        throw new Error('IdentifyEquipment: the saved aggregate lacks the identifier fact');
      }
      return equipmentIdentifiedEvent(
        { saved, transition, geography },
        { equipmentId: identifier.equipmentId, identifierType: identifier.identifierType },
      );
    },
    respond: (saved, transition) => {
      const superseded = transition.facts.find((fact) => fact.from !== null);
      const equipmentId = readId(input.equipmentId, 'equipment_id');
      return Object.freeze({
        property_id: saved.property.id,
        version: saved.property.version,
        equipment_id: equipmentId,
        fact: storedFactResponse(saved, factId),
        superseded_fact_id: superseded?.factId ?? null,
      });
    },
  });
}
