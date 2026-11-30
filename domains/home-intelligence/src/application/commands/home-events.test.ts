import { describe, expect, test } from 'vitest';

import type { PropertyAggregate } from '../../domain/aggregates/property.js';
import {
  confirmFact,
  disputeFact,
  identifyEquipment,
  recordFact,
  supersedeFact,
} from '../../domain/state-machines/fact-operations.js';
import type { OperationResult } from '../../domain/state-machines/operation-support.js';
import {
  MARKERS,
  MARKER_ADDRESS,
  T1,
  fixture,
  newId,
  reload,
  userActor,
} from '../../domain/state-machines/operations.test-support.js';
import {
  activateProperty,
  addEquipment,
  addPropertySystem,
  archiveProperty,
  createProperty,
  updatePropertyAddress,
} from '../../domain/state-machines/property-operations.js';
import {
  NO_GEOGRAPHY,
  type PropertyGeography,
} from '../../infrastructure/repositories/geography-repository.js';
import {
  type HomeEventSource,
  equipmentAddedEvent,
  equipmentIdentifiedEvent,
  propertyCreatedEvent,
  propertyFactConfirmedEvent,
  propertyFactDisputedEvent,
  propertyFactSupersededEvent,
  propertySystemAddedEvent,
  propertyUpdatedEvent,
} from './home-events.js';

/**
 * FIX-HOME-004 decisions D1 to D3 in memory: each builder's envelope and payload from a real
 * operation on the fixture aggregate and the aggregate `saveProperty` would return, with and without
 * a market; a builder refuses the record of another operation or property. The contract suite
 * validates the same outputs against the registered schemas; the integration suites run them
 * through the real outbox.
 */

const MARKET = 'acd061c7-60c3-4619-b6e2-c138cbb34abe';
const IN_MARKET: PropertyGeography = Object.freeze({ ...NO_GEOGRAPHY, marketId: MARKET });
const user = userActor();
const assertion = { sourceType: 'USER_PROVIDED', observedAt: T1 } as const;

/** The saved aggregate and transition of one operation on the fixture, as a command sees them. */
function applied(
  aggregate: PropertyAggregate,
  result: OperationResult,
  geography: PropertyGeography = NO_GEOGRAPHY,
): HomeEventSource {
  return { saved: reload(aggregate, result.state), transition: result.transition, geography };
}

/** A created property as `createProperty` of the repository returns it (version 1, `T1`). */
function created(householdId: string): HomeEventSource {
  const id = newId();
  const result = createProperty({ id, householdId, address: null }, user);
  const base: PropertyAggregate = {
    property: {
      id,
      householdId,
      status: 'DRAFT',
      statusChangedAt: T1,
      version: 0,
      createdAt: T1,
      updatedAt: T1,
    },
    address: null,
    systems: [],
    equipment: [],
    identifiers: [],
    facts: [],
    disputes: [],
  };
  const saved = reload(base, {
    property: { id, version: 0, status: 'DRAFT' },
    address: null,
    systems: [],
    equipment: [],
    identifiers: [],
    facts: [],
  });
  return { saved, transition: result.transition, geography: IN_MARKET };
}

describe('the envelope (D3)', () => {
  test('aggregate Property, the saved instant, the user actor, the market or null, no causation', () => {
    const { aggregate } = fixture();
    const source = applied(aggregate, archiveProperty(aggregate, user), IN_MARKET);
    const event = propertyUpdatedEvent(source);
    expect(event).toMatchObject({
      event_type: 'fixora.home_intelligence.property_updated',
      event_version: 1,
      producer: 'home-intelligence',
      aggregate_type: 'Property',
      aggregate_id: aggregate.property.id,
      occurred_at: source.saved.property.updatedAt,
      actor_type: 'user',
      actor_id: user.id,
      market_id: MARKET,
      causation_id: null,
    });
    expect(Object.keys(event).sort()).toEqual([
      'actor_id',
      'actor_type',
      'aggregate_id',
      'aggregate_type',
      'causation_id',
      'event_type',
      'event_version',
      'market_id',
      'occurred_at',
      'payload',
      'producer',
    ]);
    expect(propertyUpdatedEvent({ ...source, geography: NO_GEOGRAPHY }).market_id).toBeNull();
  });

  test('a created property takes its creation instant', () => {
    const source = created(newId());
    expect(propertyCreatedEvent(source).occurred_at).toBe(source.saved.property.createdAt);
  });
});

describe('PROPERTY_CREATED (D2; ADR-0011 P-a)', () => {
  test('property, version 1, household, creator and DRAFT; nothing else', () => {
    const householdId = newId();
    const source = created(householdId);
    expect(propertyCreatedEvent(source).payload).toEqual({
      property_id: source.saved.property.id,
      property_version: 1,
      household_id: householdId,
      created_by_user_id: user.id,
      status: 'DRAFT',
    });
  });

  test('refuses the record of another operation', () => {
    const { aggregate } = fixture();
    const source = applied(aggregate, archiveProperty(aggregate, user));
    expect(() => propertyCreatedEvent(source)).toThrow(TypeError);
  });
});

describe('PROPERTY_UPDATED (D1, D2; rule 5)', () => {
  test('the address command names address and keeps the status', () => {
    const { aggregate } = fixture();
    const source = applied(
      aggregate,
      updatePropertyAddress(aggregate, { address: MARKER_ADDRESS }, user),
    );
    const { payload } = propertyUpdatedEvent(source);
    expect(payload).toEqual({
      property_id: aggregate.property.id,
      property_version: aggregate.property.version + 1,
      changed: ['address'],
      status: { from: 'ACTIVE', to: 'ACTIVE' },
    });
    expect(JSON.stringify(payload)).not.toContain(MARKER_ADDRESS.line1);
  });

  test('activation and archive name status with the move', () => {
    const draft = fixture({ status: 'DRAFT' }).aggregate;
    expect(
      propertyUpdatedEvent(applied(draft, activateProperty(draft, user))).payload,
    ).toMatchObject({ changed: ['status'], status: { from: 'DRAFT', to: 'ACTIVE' } });
    const active = fixture().aggregate;
    expect(
      propertyUpdatedEvent(applied(active, archiveProperty(active, user))).payload,
    ).toMatchObject({ changed: ['status'], status: { from: 'ACTIVE', to: 'ARCHIVED' } });
  });

  test("refuses another property's transition", () => {
    const { aggregate } = fixture();
    const other = fixture().aggregate;
    const result = archiveProperty(aggregate, user);
    expect(() =>
      propertyUpdatedEvent({
        saved: other,
        transition: result.transition,
        geography: NO_GEOGRAPHY,
      }),
    ).toThrow(TypeError);
  });
});

describe('PROPERTY_SYSTEM_ADDED and EQUIPMENT_ADDED (D2; Catalog section 13)', () => {
  test('the system, its category fact as the provenance reference, status and source; no category key', () => {
    const { aggregate } = fixture();
    const systemId = newId();
    const factId = newId();
    const source = applied(
      aggregate,
      addPropertySystem(
        aggregate,
        { systemId, categoryKey: 'heating_cooling', categoryFactId: factId, assertion },
        user,
      ),
    );
    const { payload } = propertySystemAddedEvent(source, { systemId });
    expect(payload).toEqual({
      property_id: aggregate.property.id,
      property_version: aggregate.property.version + 1,
      system_id: systemId,
      fact_id: factId,
      fact_status: 'REPORTED',
      source_type: 'USER_PROVIDED',
    });
    expect(JSON.stringify(payload)).not.toContain('heating_cooling');
  });

  test('the equipment item with its system and category fact', () => {
    const { aggregate, ids } = fixture();
    const equipmentId = newId();
    const factId = newId();
    const source = applied(
      aggregate,
      addEquipment(
        aggregate,
        {
          equipmentId,
          systemId: ids.systemId,
          categoryKey: 'tankless_water_heater',
          categoryFactId: factId,
          assertion,
        },
        user,
      ),
    );
    expect(equipmentAddedEvent(source, { systemId: ids.systemId, equipmentId }).payload).toEqual({
      property_id: aggregate.property.id,
      property_version: aggregate.property.version + 1,
      system_id: ids.systemId,
      equipment_id: equipmentId,
      fact_id: factId,
      fact_status: 'REPORTED',
      source_type: 'USER_PROVIDED',
    });
  });
});

describe('EQUIPMENT_IDENTIFIED (D2; rule 6)', () => {
  test('the identifier type and the superseded identifier fact, never the value', () => {
    const { aggregate, ids } = fixture();
    const factId = newId();
    const source = applied(
      aggregate,
      identifyEquipment(
        aggregate,
        {
          equipmentId: ids.equipmentId,
          identifierType: 'serial',
          value: MARKERS.serial,
          factId,
          assertion,
        },
        user,
      ),
    );
    const event = equipmentIdentifiedEvent(source, {
      equipmentId: ids.equipmentId,
      identifierType: 'serial',
    });
    expect(event.payload).toEqual({
      property_id: aggregate.property.id,
      property_version: aggregate.property.version + 1,
      equipment_id: ids.equipmentId,
      identifier_type: 'serial',
      fact_id: factId,
      fact_status: 'REPORTED',
      source_type: 'USER_PROVIDED',
      superseded_fact_id: ids.serialFactId,
    });
    expect(JSON.stringify(event)).not.toContain(MARKERS.serial);
  });

  test('a first identifier supersedes nothing', () => {
    const { aggregate, ids } = fixture();
    const withoutModel: PropertyAggregate = {
      ...aggregate,
      identifiers: aggregate.identifiers.filter((item) => item.identifierType !== 'model'),
      facts: aggregate.facts.filter((fact) => fact.id !== ids.modelFactId),
    };
    const factId = newId();
    const source = applied(
      withoutModel,
      identifyEquipment(
        withoutModel,
        { equipmentId: ids.equipmentId, identifierType: 'model', value: 'M-1', factId, assertion },
        user,
      ),
    );
    expect(
      equipmentIdentifiedEvent(source, { equipmentId: ids.equipmentId, identifierType: 'model' })
        .payload,
    ).toMatchObject({ identifier_type: 'model', superseded_fact_id: null });
  });
});

describe('PROPERTY_FACT_DISPUTED and PROPERTY_FACT_SUPERSEDED (D2)', () => {
  test('the disputed fact, its subject and attribute key, the move to DISPUTED', () => {
    const { aggregate, ids } = fixture();
    const source = applied(
      aggregate,
      disputeFact(aggregate, { factId: ids.roofFactId, disputedAt: T1, reasonCode: null }, user),
    );
    const { payload } = propertyFactDisputedEvent(source);
    expect(payload).toEqual({
      property_id: aggregate.property.id,
      property_version: aggregate.property.version + 1,
      fact_id: ids.roofFactId,
      subject: { type: 'property', id: null },
      attribute: 'roof_material',
      previous_status: 'REPORTED',
      fact_status: 'DISPUTED',
    });
    expect(JSON.stringify(payload)).not.toContain(MARKERS.value);
  });

  test('the superseded fact, the successor with its status and source, the shared subject', () => {
    const { aggregate, ids } = fixture();
    const successorId = newId();
    const source = applied(
      aggregate,
      supersedeFact(
        aggregate,
        {
          factId: ids.roofFactId,
          successor: { factId: successorId, value: 'fixture-metal', assertion },
        },
        user,
      ),
    );
    const { payload } = propertyFactSupersededEvent(source);
    expect(payload).toEqual({
      property_id: aggregate.property.id,
      property_version: aggregate.property.version + 1,
      superseded_fact_id: ids.roofFactId,
      previous_status: 'REPORTED',
      successor_fact_id: successorId,
      successor_status: 'REPORTED',
      source_type: 'USER_PROVIDED',
      subject: { type: 'property', id: null },
      attribute: 'roof_material',
    });
    expect(JSON.stringify(payload)).not.toContain('fixture-metal');
  });

  test('a system or equipment subject carries its id', () => {
    const { aggregate, ids } = fixture();
    const systemCategory = aggregate.facts.find(
      (fact) => fact.subject.type === 'system' && fact.attribute === 'category',
    );
    if (systemCategory === undefined) throw new Error('fixture: no system category fact');
    const source = applied(
      aggregate,
      disputeFact(aggregate, { factId: systemCategory.id, disputedAt: T1, reasonCode: null }, user),
    );
    expect(propertyFactDisputedEvent(source).payload).toMatchObject({
      subject: { type: 'system', id: ids.systemId },
      attribute: 'category',
    });
  });

  test("each fact builder refuses the other fact operation's record", () => {
    const { aggregate, ids } = fixture();
    const disputed = applied(
      aggregate,
      disputeFact(aggregate, { factId: ids.roofFactId, disputedAt: T1, reasonCode: null }, user),
    );
    expect(() => propertyFactSupersededEvent(disputed)).toThrow(TypeError);
    expect(() => propertySystemAddedEvent(disputed, { systemId: ids.systemId })).toThrow(TypeError);
  });
});

// FIX-SVC-008 D-13: a confirmed fact, with the current fact it superseded
describe('PROPERTY_FACT_CONFIRMED', () => {
  const technician = userActor();
  const assertion = {
    sourceType: 'TECHNICIAN_CONFIRMED' as const,
    sourceReference: `work_order:${newId()}`,
    observedAt: T1,
  };

  test('a confirmation that supersedes a reported serial names both facts, never the value', () => {
    const { aggregate, ids } = fixture();
    const successorId = newId();
    const source = applied(
      aggregate,
      confirmFact(
        aggregate,
        {
          factId: ids.serialFactId,
          successorId,
          sourceType: 'TECHNICIAN_CONFIRMED',
          observedAt: T1,
          sourceReference: assertion.sourceReference,
          value: 'SN-CONFIRMED-NEEDLE',
        },
        technician,
      ),
    );
    const event = propertyFactConfirmedEvent(source);
    expect(event.event_type).toBe('fixora.home_intelligence.property_fact_confirmed');
    expect(event.actor_type).toBe('user');
    expect(event.actor_id).toBe(technician.id);
    expect(event.payload).toEqual({
      property_id: ids.propertyId,
      property_version: 4,
      fact_id: successorId,
      fact_status: 'TECHNICIAN_CONFIRMED',
      source_type: 'TECHNICIAN_CONFIRMED',
      subject: { type: 'equipment', id: ids.equipmentId },
      attribute: 'identifier.serial',
      superseded_fact_id: ids.serialFactId,
      previous_status: 'REPORTED',
    });
    expect(JSON.stringify(event)).not.toContain('NEEDLE');
    expect(JSON.stringify(event)).not.toContain(MARKERS.serial);
  });

  test('a first confirmed fact supersedes nothing', () => {
    const { aggregate, ids } = fixture();
    const factId = newId();
    const source = applied(
      aggregate,
      recordFact(
        aggregate,
        {
          factId,
          subject: { type: 'equipment', equipmentId: ids.equipmentId },
          attribute: 'manufacturer',
          value: 'Acme',
          assertion,
        },
        technician,
      ),
    );
    expect(propertyFactConfirmedEvent(source).payload).toMatchObject({
      fact_id: factId,
      attribute: 'manufacturer',
      superseded_fact_id: null,
      previous_status: null,
    });
  });

  test('a fact that is not confirmed, or another operation, is refused', () => {
    const { aggregate, ids } = fixture();
    const reported = applied(
      aggregate,
      recordFact(
        aggregate,
        {
          factId: newId(),
          subject: { type: 'equipment', equipmentId: ids.equipmentId },
          attribute: 'manufacturer',
          value: 'Acme',
          assertion: { sourceType: 'USER_PROVIDED', observedAt: T1 },
        },
        technician,
      ),
    );
    expect(() => propertyFactConfirmedEvent(reported)).toThrow(TypeError);
    const disputed = applied(
      aggregate,
      disputeFact(aggregate, { factId: ids.roofFactId, disputedAt: T1, reasonCode: null }, user),
    );
    expect(() => propertyFactConfirmedEvent(disputed)).toThrow(TypeError);
  });
});
