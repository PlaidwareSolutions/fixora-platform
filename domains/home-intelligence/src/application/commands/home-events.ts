import type { OutboxEventInput } from '@fixora/platform-outbox';

import type { Fact, PropertyAggregate } from '../../domain/aggregates/property.js';
import type {
  FactTransition,
  HomeOperation,
  TransitionRecord,
} from '../../domain/state-machines/operation-support.js';
import type { IdentifierType } from '../../domain/value-objects/fact.js';
import type { SourceType } from '../../domain/value-objects/provenance.js';
import type { PropertyGeography } from '../../infrastructure/repositories/geography-repository.js';
import {
  EQUIPMENT_ADDED,
  EQUIPMENT_IDENTIFIED,
  type EquipmentAddedPayloadV1,
  type EquipmentIdentifiedPayloadV1,
  type FactSubjectV1,
  HOME_INTELLIGENCE_PRODUCER,
  type HomeIntelligenceEventIdentity,
  PROPERTY_AGGREGATE,
  PROPERTY_CREATED,
  PROPERTY_FACT_CONFIRMED,
  PROPERTY_FACT_DISPUTED,
  PROPERTY_FACT_SUPERSEDED,
  PROPERTY_SYSTEM_ADDED,
  PROPERTY_UPDATED,
  type PropertyCreatedPayloadV1,
  type PropertyFactConfirmedPayloadV1,
  type PropertyFactDisputedPayloadV1,
  type PropertyFactSupersededPayloadV1,
  type PropertySystemAddedPayloadV1,
  type PropertyUpdatedPayloadV1,
} from '../../contracts/events.js';

/**
 * The outbox inputs of the seven Home Intelligence events (FIX-HOME-004 decisions D1 to D3), built
 * from the aggregate as the repository saved it, the FIX-HOME-003 `TransitionRecord` of the
 * command's operation, the ids the command generated and the property's geography as read after
 * the save. Pure: no clock, no I/O. The outbox mints `event_id` and `recorded_at`, takes the
 * correlation from the unit of work, replaces a `null` causation with the unit of work's and
 * validates the whole envelope against the registered schema before any statement (FIX-EVT-002).
 * Payloads carry identifiers, statuses, source types, attribute keys and the aggregate version:
 * never a fact value, a category key, an identifier value, an address part, a name, an e-mail or a
 * phone (requirement rule 3; Canonical Event Catalog sections 10 and 13). A builder refuses the
 * record of another operation or property with a `TypeError`, so a wrong event is never built.
 */

/** What every builder reads: the saved aggregate, the transition and the geography after the save. */
export interface HomeEventSource {
  readonly saved: PropertyAggregate;
  readonly transition: TransitionRecord;
  readonly geography: PropertyGeography;
}

function checkSource(
  source: HomeEventSource,
  identity: HomeIntelligenceEventIdentity,
  operations: readonly HomeOperation[],
): void {
  if (source.transition.propertyId !== source.saved.property.id) {
    throw new TypeError(`${identity.constant}: the transition belongs to another property`);
  }
  if (!operations.includes(source.transition.operation)) {
    throw new TypeError(
      `${identity.constant}: the transition is of ${source.transition.operation}, not of ${operations.join(' or ')}`,
    );
  }
}

/**
 * D3: `occurred_at` is the saved root's server-set instant (`createdAt` at creation, otherwise
 * `updatedAt`), the transaction time the audit row also carries; `market_id` the property's market
 * as read after the save, or `null`; the actor the operation's checked actor (a `user` for every
 * Wave 1 command); `causation_id` `null` for a request-originated event.
 */
function envelope(
  source: HomeEventSource,
  identity: HomeIntelligenceEventIdentity,
  payload: Readonly<Record<string, unknown>>,
): OutboxEventInput {
  const { property } = source.saved;
  return Object.freeze({
    event_type: identity.eventType,
    event_version: identity.version,
    producer: HOME_INTELLIGENCE_PRODUCER,
    aggregate_type: PROPERTY_AGGREGATE,
    aggregate_id: property.id,
    occurred_at: source.transition.versionRead === null ? property.createdAt : property.updatedAt,
    actor_type: source.transition.actor.type,
    actor_id: source.transition.actor.id,
    market_id: source.geography.marketId,
    causation_id: null,
    payload,
  });
}

/** The one fact a transition created (`from` null), or a `TypeError`. */
function createdFact(transition: TransitionRecord, constant: string): FactTransition {
  const created = transition.facts.filter((fact) => fact.from === null);
  const [fact] = created;
  if (fact === undefined || created.length !== 1) {
    throw new TypeError(`${constant}: the transition must create exactly one fact`);
  }
  return fact;
}

/** The one stored fact a transition moved (`from` set), or `undefined`. */
function movedFact(transition: TransitionRecord): FactTransition | undefined {
  return transition.facts.find((fact) => fact.from !== null);
}

function sourceTypeOf(transition: TransitionRecord, constant: string): SourceType {
  if (transition.sourceType === null) {
    throw new TypeError(`${constant}: the transition records no source type`);
  }
  return transition.sourceType;
}

function storedFact(saved: PropertyAggregate, factId: string, constant: string): Fact {
  const fact = saved.facts.find((item) => item.id === factId);
  if (fact === undefined)
    throw new TypeError(`${constant}: the saved aggregate lacks fact ${factId}`);
  return fact;
}

function subjectOf(fact: Fact): FactSubjectV1 {
  const { subject } = fact;
  if (subject.type === 'property') return { type: 'property', id: null };
  if (subject.type === 'system') return { type: 'system', id: subject.systemId };
  return { type: 'equipment', id: subject.equipmentId };
}

export function propertyCreatedEvent(source: HomeEventSource): OutboxEventInput {
  checkSource(source, PROPERTY_CREATED, ['createProperty']);
  const { property } = source.saved;
  if (property.householdId === null) {
    throw new TypeError('PROPERTY_CREATED: a created property names its household');
  }
  if (property.status !== 'DRAFT') {
    throw new TypeError('PROPERTY_CREATED: a property is created DRAFT');
  }
  const payload: PropertyCreatedPayloadV1 = {
    property_id: property.id,
    property_version: property.version,
    household_id: property.householdId,
    created_by_user_id: source.transition.actor.id,
    status: 'DRAFT',
  };
  return envelope(source, PROPERTY_CREATED, { ...payload });
}

/** The address command names `address`; the activation and archive operations name `status`. */
export function propertyUpdatedEvent(source: HomeEventSource): OutboxEventInput {
  checkSource(source, PROPERTY_UPDATED, [
    'updatePropertyAddress',
    'activateProperty',
    'archiveProperty',
  ]);
  const { propertyStatus, operation } = source.transition;
  if (propertyStatus.from === null) {
    throw new TypeError('PROPERTY_UPDATED: the transition must leave a stored property');
  }
  const payload: PropertyUpdatedPayloadV1 = {
    property_id: source.saved.property.id,
    property_version: source.saved.property.version,
    changed: operation === 'updatePropertyAddress' ? ['address'] : ['status'],
    status: { from: propertyStatus.from, to: propertyStatus.to },
  };
  return envelope(source, PROPERTY_UPDATED, { ...payload });
}

export function propertySystemAddedEvent(
  source: HomeEventSource,
  ids: { readonly systemId: string },
): OutboxEventInput {
  checkSource(source, PROPERTY_SYSTEM_ADDED, ['addPropertySystem']);
  const fact = createdFact(source.transition, PROPERTY_SYSTEM_ADDED.constant);
  const payload: PropertySystemAddedPayloadV1 = {
    property_id: source.saved.property.id,
    property_version: source.saved.property.version,
    system_id: ids.systemId,
    fact_id: fact.factId,
    fact_status: fact.to,
    source_type: sourceTypeOf(source.transition, PROPERTY_SYSTEM_ADDED.constant),
  };
  return envelope(source, PROPERTY_SYSTEM_ADDED, { ...payload });
}

export function equipmentAddedEvent(
  source: HomeEventSource,
  ids: { readonly systemId: string; readonly equipmentId: string },
): OutboxEventInput {
  checkSource(source, EQUIPMENT_ADDED, ['addEquipment']);
  const fact = createdFact(source.transition, EQUIPMENT_ADDED.constant);
  const payload: EquipmentAddedPayloadV1 = {
    property_id: source.saved.property.id,
    property_version: source.saved.property.version,
    system_id: ids.systemId,
    equipment_id: ids.equipmentId,
    fact_id: fact.factId,
    fact_status: fact.to,
    source_type: sourceTypeOf(source.transition, EQUIPMENT_ADDED.constant),
  };
  return envelope(source, EQUIPMENT_ADDED, { ...payload });
}

/** Rule 6: the identifier type, never its value; the superseded identifier fact when one existed. */
export function equipmentIdentifiedEvent(
  source: HomeEventSource,
  ids: { readonly equipmentId: string; readonly identifierType: IdentifierType },
): OutboxEventInput {
  checkSource(source, EQUIPMENT_IDENTIFIED, ['identifyEquipment']);
  const fact = createdFact(source.transition, EQUIPMENT_IDENTIFIED.constant);
  const payload: EquipmentIdentifiedPayloadV1 = {
    property_id: source.saved.property.id,
    property_version: source.saved.property.version,
    equipment_id: ids.equipmentId,
    identifier_type: ids.identifierType,
    fact_id: fact.factId,
    fact_status: fact.to,
    source_type: sourceTypeOf(source.transition, EQUIPMENT_IDENTIFIED.constant),
    superseded_fact_id: movedFact(source.transition)?.factId ?? null,
  };
  return envelope(source, EQUIPMENT_IDENTIFIED, { ...payload });
}

export function propertyFactDisputedEvent(source: HomeEventSource): OutboxEventInput {
  checkSource(source, PROPERTY_FACT_DISPUTED, ['disputeFact']);
  const moved = movedFact(source.transition);
  if (moved === undefined) {
    throw new TypeError('PROPERTY_FACT_DISPUTED: the transition must dispute one stored fact');
  }
  if (moved.from === null || moved.to !== 'DISPUTED') {
    throw new TypeError(
      'PROPERTY_FACT_DISPUTED: the moved fact must go from a stored status to DISPUTED',
    );
  }
  const fact = storedFact(source.saved, moved.factId, PROPERTY_FACT_DISPUTED.constant);
  const payload: PropertyFactDisputedPayloadV1 = {
    property_id: source.saved.property.id,
    property_version: source.saved.property.version,
    fact_id: fact.id,
    subject: subjectOf(fact),
    attribute: fact.attribute,
    previous_status: moved.from,
    fact_status: 'DISPUTED',
  };
  return envelope(source, PROPERTY_FACT_DISPUTED, { ...payload });
}

export function propertyFactSupersededEvent(source: HomeEventSource): OutboxEventInput {
  checkSource(source, PROPERTY_FACT_SUPERSEDED, ['supersedeFact']);
  const moved = movedFact(source.transition);
  const successor = createdFact(source.transition, PROPERTY_FACT_SUPERSEDED.constant);
  if (moved === undefined) {
    throw new TypeError('PROPERTY_FACT_SUPERSEDED: the transition must supersede one stored fact');
  }
  if (moved.from === null || moved.to !== 'SUPERSEDED') {
    throw new TypeError(
      'PROPERTY_FACT_SUPERSEDED: the moved fact must go from a stored status to SUPERSEDED',
    );
  }
  const superseded = storedFact(source.saved, moved.factId, PROPERTY_FACT_SUPERSEDED.constant);
  const payload: PropertyFactSupersededPayloadV1 = {
    property_id: source.saved.property.id,
    property_version: source.saved.property.version,
    superseded_fact_id: superseded.id,
    previous_status: moved.from,
    successor_fact_id: successor.factId,
    successor_status: successor.to,
    source_type: sourceTypeOf(source.transition, PROPERTY_FACT_SUPERSEDED.constant),
    subject: subjectOf(superseded),
    attribute: superseded.attribute,
  };
  return envelope(source, PROPERTY_FACT_SUPERSEDED, { ...payload });
}

/**
 * FIX-SVC-008 D-13: a confirmed fact was recorded, by `recordFact` or `identifyEquipment` with a
 * confirming source and no current fact, or by `confirmFact` superseding the current one. The new
 * fact's status and source, its subject and attribute key, the superseded fact and its status
 * before; never a value or an identifier.
 */
export function propertyFactConfirmedEvent(source: HomeEventSource): OutboxEventInput {
  checkSource(source, PROPERTY_FACT_CONFIRMED, ['recordFact', 'identifyEquipment', 'confirmFact']);
  const created = createdFact(source.transition, PROPERTY_FACT_CONFIRMED.constant);
  const sourceType = sourceTypeOf(source.transition, PROPERTY_FACT_CONFIRMED.constant);
  if (
    (sourceType !== 'HUMAN_REVIEWED' && sourceType !== 'TECHNICIAN_CONFIRMED') ||
    created.to !== sourceType
  ) {
    throw new TypeError('PROPERTY_FACT_CONFIRMED: the created fact is not a confirmed fact');
  }
  const moved = movedFact(source.transition);
  if (moved !== undefined && (moved.from === null || moved.to !== 'SUPERSEDED')) {
    throw new TypeError(
      'PROPERTY_FACT_CONFIRMED: the moved fact must go from a stored status to SUPERSEDED',
    );
  }
  const fact = storedFact(source.saved, created.factId, PROPERTY_FACT_CONFIRMED.constant);
  const payload: PropertyFactConfirmedPayloadV1 = {
    property_id: source.saved.property.id,
    property_version: source.saved.property.version,
    fact_id: fact.id,
    fact_status: sourceType,
    source_type: sourceType,
    subject: subjectOf(fact),
    attribute: fact.attribute,
    superseded_fact_id: moved?.factId ?? null,
    previous_status: moved?.from ?? null,
  };
  return envelope(source, PROPERTY_FACT_CONFIRMED, { ...payload });
}
