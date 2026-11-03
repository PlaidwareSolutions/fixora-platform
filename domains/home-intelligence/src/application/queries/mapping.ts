import type {
  Equipment,
  Fact,
  FactDispute,
  Property,
  PropertyAddress,
  PropertyAggregate,
  PropertySystem,
} from '../../domain/aggregates/property.js';
import type { ProvenanceActor } from '../../domain/value-objects/actor.js';
import {
  type FactSubject,
  type IDENTIFIER_TYPES,
  identifierAttribute,
} from '../../domain/value-objects/fact.js';
import { factCategory, isCurrentStatus } from '../../domain/value-objects/provenance.js';
import type { PropertyGeography } from '../../infrastructure/repositories/geography-repository.js';
import type {
  ActorResponse,
  AddressResponse,
  EquipmentIdentifiersResponse,
  EquipmentResponse,
  FactResponse,
  FactSubjectResponse,
  PropertyGeographyResponse,
  PropertyResponse,
  PropertySystemResponse,
} from './dto.js';

/**
 * The mapping of the loaded aggregate to the D7 DTOs (FIX-HOME-002): pure, frozen results, never a
 * persistence row. Each fact carries its D5 category, computed from its immutable provenance row
 * (`factCategory`), so a `USER_PROVIDED` fact always reads as user-provided.
 */

const iso = (value: Date): string => value.toISOString();

function frozen<T>(value: T): T {
  return Object.freeze(value);
}

export function toAddressResponse(address: PropertyAddress | null): AddressResponse | null {
  if (address === null) return null;
  return frozen({
    line1: address.line1,
    line2: address.line2,
    city: address.city,
    region_code: address.regionCode,
    postal_code: address.postalCode,
    country_code: address.countryCode,
  });
}

/** FIX-HOME-006 D15: the property's geography, every part `null` when unknown. */
export function toGeographyResponse(geography: PropertyGeography): PropertyGeographyResponse {
  return frozen({
    market_id: geography.marketId,
    market_name: geography.marketName,
    time_zone: geography.timeZone,
    service_region_id: geography.serviceRegionId,
    service_region_name: geography.serviceRegionName,
    community_id: geography.communityId,
    community_name: geography.communityName,
  });
}

export function toPropertyResponse(
  property: Property,
  address: PropertyAddress | null,
  geography: PropertyGeography,
): PropertyResponse {
  return frozen({
    property_id: property.id,
    household_id: property.householdId,
    status: property.status,
    version: property.version,
    address: toAddressResponse(address),
    geography: toGeographyResponse(geography),
    status_changed_at: iso(property.statusChangedAt),
    created_at: iso(property.createdAt),
    updated_at: iso(property.updatedAt),
  });
}

export function toSubjectResponse(subject: FactSubject): FactSubjectResponse {
  return frozen({
    type: subject.type,
    system_id: subject.type === 'system' ? subject.systemId : null,
    equipment_id: subject.type === 'equipment' ? subject.equipmentId : null,
  });
}

function toActorResponse(actor: ProvenanceActor): ActorResponse {
  return frozen({ type: actor.type, id: actor.id });
}

export function toFactResponse(fact: Fact, dispute: FactDispute | undefined): FactResponse {
  const p = fact.provenance;
  return frozen({
    fact_id: fact.id,
    subject: toSubjectResponse(fact.subject),
    attribute: fact.attribute,
    value: fact.value,
    status: fact.status,
    category: factCategory(p.sourceType, p.status),
    provenance: frozen({
      source_type: p.sourceType,
      asserted_status: p.status,
      observed_at: iso(p.observedAt),
      recorded_at: iso(p.recordedAt),
      confidence: p.confidence,
      created_by: toActorResponse(p.createdBy),
      supersedes_fact_id: p.supersedesFactId,
    }),
    dispute:
      dispute === undefined
        ? null
        : frozen({
            disputed_by: toActorResponse(dispute.disputedBy),
            disputed_at: iso(dispute.disputedAt),
            recorded_at: iso(dispute.recordedAt),
            reason_code: dispute.reasonCode,
          }),
  });
}

/** A fact of the aggregate with its dispute record, if any. */
export function factOf(aggregate: PropertyAggregate, fact: Fact): FactResponse {
  return toFactResponse(
    fact,
    aggregate.disputes.find((item) => item.factId === fact.id),
  );
}

/** The aggregate's fact with this id as a DTO; the caller knows it exists. */
export function storedFactResponse(aggregate: PropertyAggregate, factId: string): FactResponse {
  const fact = aggregate.facts.find((item) => item.id === factId);
  if (fact === undefined) throw new Error('the saved aggregate lacks a fact the command wrote');
  return factOf(aggregate, fact);
}

export function toSystemResponse(system: PropertySystem): PropertySystemResponse {
  return frozen({
    system_id: system.id,
    category_key: system.categoryKey,
    created_at: iso(system.createdAt),
  });
}

/** The identifier of the item's current fact of each identifier type (D7). */
function identifiersOf(
  aggregate: PropertyAggregate,
  equipmentId: string,
): EquipmentIdentifiersResponse {
  const current = (type: (typeof IDENTIFIER_TYPES)[number]): string | null => {
    const attribute = identifierAttribute(type);
    const fact = aggregate.facts.find(
      (item) =>
        isCurrentStatus(item.status) &&
        item.attribute === attribute &&
        item.subject.type === 'equipment' &&
        item.subject.equipmentId === equipmentId,
    );
    if (fact === undefined) return null;
    return aggregate.identifiers.find((item) => item.factId === fact.id)?.value ?? null;
  };
  return frozen({ model: current('model'), serial: current('serial') });
}

export function toEquipmentResponse(
  aggregate: PropertyAggregate,
  equipment: Equipment,
): EquipmentResponse {
  return frozen({
    equipment_id: equipment.id,
    system_id: equipment.systemId,
    category_key: equipment.categoryKey,
    identifiers: identifiersOf(aggregate, equipment.id),
    created_at: iso(equipment.createdAt),
  });
}
