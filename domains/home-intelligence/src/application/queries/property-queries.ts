import type { Database } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import type { PropertyAggregate, PropertyRepository } from '../../domain/aggregates/property.js';
import {
  HOME_FACT_NOT_FOUND,
  HOME_PROPERTY_NOT_FOUND,
  HOME_SUBJECT_NOT_FOUND,
} from '../../domain/errors/home-errors.js';
import { sameSubject } from '../../domain/state-machines/operation-support.js';
import { isCurrentStatus } from '../../domain/value-objects/provenance.js';
import {
  type GeographyRepository,
  NO_GEOGRAPHY,
  type PropertyGeography,
} from '../../infrastructure/repositories/geography-repository.js';
import { readId } from '../commands/command-support.js';
import { declareHomePermission } from '../commands/permission.js';
import type {
  EquipmentDetailResponse,
  EquipmentListResponse,
  PropertyListResponse,
  PropertyResponse,
  PropertyTwinResponse,
  ProvenanceHistoryResponse,
} from './dto.js';
import {
  factOf,
  toEquipmentResponse,
  toPropertyResponse,
  toSubjectResponse,
  toSystemResponse,
} from './mapping.js';

/**
 * The Home Intelligence queries (FIX-HOME-002 decision D10; specification section 8): each opens
 * its own read transaction on the database it is given and returns a frozen D7 DTO, never a row.
 * Authorisation happened before, at the route's `access` declaration (ADR-0011 S5): a property the
 * caller may not see answers `HOME_PROPERTY_NOT_FOUND` there, the same as an unknown id here.
 * Nothing is cached (ADR-0011: access is never cached or projected).
 */

export const PROPERTY_READ = declareHomePermission({
  key: 'property.read',
  resourceType: 'property',
  description:
    'View a property, its Digital Twin, its equipment and the provenance of its facts (GetProperty, GetPropertyTwin, ListEquipment, GetEquipment, GetProvenanceHistory).',
});

export const PROPERTY_LIST = declareHomePermission({
  key: 'property.list',
  description:
    "List one's own properties: the ones Customer & Identity reports one may access (the composed property list; ADR-0011 R1).",
});

export interface QueryRuntime {
  readonly database: Database;
  readonly repository: PropertyRepository;
  /** FIX-HOME-006 D15: the property's geography on every property response. */
  readonly geography: GeographyRepository;
}

interface Loaded {
  readonly aggregate: PropertyAggregate;
  readonly geography: PropertyGeography;
}

async function loaded(runtime: QueryRuntime, propertyId: string): Promise<Loaded> {
  const id = readId(propertyId, 'property_id');
  // one committed state: the root row FOR SHARE first, so no writer commits in between (R2)
  const read = await runtime.database.transaction(async (tx) => {
    const aggregate = await runtime.repository.loadProperty(tx, id, { lock: 'share' });
    if (aggregate === undefined) return undefined;
    const geography = await runtime.geography.readPropertyGeography(tx, [id]);
    return { aggregate, geography: geography.get(id) ?? NO_GEOGRAPHY };
  });
  if (read === undefined) throw new AppError(HOME_PROPERTY_NOT_FOUND);
  return read;
}

/** `GetProperty`: the property root and its current address. */
export async function getProperty(
  runtime: QueryRuntime,
  propertyId: string,
): Promise<PropertyResponse> {
  const { aggregate, geography } = await loaded(runtime, propertyId);
  return toPropertyResponse(aggregate.property, aggregate.address, geography);
}

/** `GetPropertyTwin` (AC-07): systems, equipment and current facts, each with its category. */
export async function getPropertyTwin(
  runtime: QueryRuntime,
  propertyId: string,
): Promise<PropertyTwinResponse> {
  const { aggregate, geography } = await loaded(runtime, propertyId);
  return Object.freeze({
    property: toPropertyResponse(aggregate.property, aggregate.address, geography),
    systems: Object.freeze(aggregate.systems.map(toSystemResponse)),
    equipment: Object.freeze(
      aggregate.equipment.map((item) => toEquipmentResponse(aggregate, item)),
    ),
    facts: Object.freeze(
      aggregate.facts
        .filter((fact) => isCurrentStatus(fact.status))
        .map((fact) => factOf(aggregate, fact)),
    ),
  });
}

/** `ListEquipment`: every item of the property, by creation time then id. */
export async function listEquipment(
  runtime: QueryRuntime,
  propertyId: string,
): Promise<EquipmentListResponse> {
  const { aggregate } = await loaded(runtime, propertyId);
  return Object.freeze({
    property_id: aggregate.property.id,
    equipment: Object.freeze(
      aggregate.equipment.map((item) => toEquipmentResponse(aggregate, item)),
    ),
  });
}

/** `GetEquipment`: one item with its current facts; an item of another property is not found. */
export async function getEquipment(
  runtime: QueryRuntime,
  propertyId: string,
  equipmentId: string,
): Promise<EquipmentDetailResponse> {
  const id = readId(equipmentId, 'equipment_id');
  const { aggregate } = await loaded(runtime, propertyId);
  const item = aggregate.equipment.find((candidate) => candidate.id === id);
  if (item === undefined) throw new AppError(HOME_SUBJECT_NOT_FOUND);
  const subject = { type: 'equipment', equipmentId: id } as const;
  return Object.freeze({
    property_id: aggregate.property.id,
    equipment: toEquipmentResponse(aggregate, item),
    facts: Object.freeze(
      aggregate.facts
        .filter((fact) => isCurrentStatus(fact.status) && sameSubject(fact.subject, subject))
        .map((fact) => factOf(aggregate, fact)),
    ),
  });
}

/**
 * `GetProvenanceHistory` (AC-07): every fact of the given fact's subject and attribute, superseded
 * and disputed ones included, in recording order, each with its provenance and dispute record.
 */
export async function getProvenanceHistory(
  runtime: QueryRuntime,
  propertyId: string,
  factId: string,
): Promise<ProvenanceHistoryResponse> {
  const id = readId(factId, 'fact_id');
  const { aggregate } = await loaded(runtime, propertyId);
  const target = aggregate.facts.find((fact) => fact.id === id);
  if (target === undefined) throw new AppError(HOME_FACT_NOT_FOUND);
  return Object.freeze({
    property_id: aggregate.property.id,
    fact_id: target.id,
    subject: toSubjectResponse(target.subject),
    attribute: target.attribute,
    facts: Object.freeze(
      aggregate.facts
        .filter(
          (fact) =>
            fact.attribute === target.attribute && sameSubject(fact.subject, target.subject),
        )
        .map((fact) => factOf(aggregate, fact)),
    ),
  });
}

/**
 * The by-ids read behind the composed property list (D10; ADR-0011 R1): the API route passes the
 * ids Customer & Identity reports for the caller, and this returns those properties, by creation
 * time then id. An id with no property is left out. Home Intelligence never reads `identity`.
 */
export async function listPropertiesByIds(
  runtime: QueryRuntime,
  propertyIds: readonly string[],
): Promise<PropertyListResponse> {
  if (!Array.isArray(propertyIds)) {
    throw new TypeError('ListPropertiesByIds: propertyIds must be an array');
  }
  const ids = propertyIds.map((id: unknown) => {
    if (typeof id !== 'string') throw new TypeError('ListPropertiesByIds: ids must be strings');
    return readId(id, 'property_id');
  });
  const { summaries, geography } = await runtime.database.transaction(async (tx) => {
    const found = await runtime.repository.listProperties(tx, ids);
    const read = await runtime.geography.readPropertyGeography(
      tx,
      found.map((summary) => summary.property.id),
    );
    return { summaries: found, geography: read };
  });
  return Object.freeze({
    properties: Object.freeze(
      summaries.map((summary) =>
        toPropertyResponse(
          summary.property,
          summary.address,
          geography.get(summary.property.id) ?? NO_GEOGRAPHY,
        ),
      ),
    ),
  });
}
