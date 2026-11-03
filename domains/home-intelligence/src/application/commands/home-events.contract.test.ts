import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { findRepositoryRoot, loadEventContracts, validateEvent } from '@fixora/platform-events';
import { runWithContext } from '@fixora/platform-observability';
import { type OutboxEventInput, createOutbox } from '@fixora/platform-outbox';
import { createRecordingTransaction } from '@fixora/platform-outbox/testing';
import { describe, expect, test } from 'vitest';

import { HOME_INTELLIGENCE_EVENTS } from '../../contracts/events.js';
import type { PropertyAggregate } from '../../domain/aggregates/property.js';
import {
  disputeFact,
  identifyEquipment,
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
  updatePropertyAddress,
} from '../../domain/state-machines/property-operations.js';
import { NO_GEOGRAPHY } from '../../infrastructure/repositories/geography-repository.js';
import {
  type HomeEventSource,
  equipmentAddedEvent,
  equipmentIdentifiedEvent,
  propertyCreatedEvent,
  propertyFactDisputedEvent,
  propertyFactSupersededEvent,
  propertySystemAddedEvent,
  propertyUpdatedEvent,
} from './home-events.js';

/*
 * FIX-HOME-004 AC-01, AC-05, AC-06 and AC-09 (decisions D2, D4, D11): the seven registered Home
 * Intelligence contracts load with the repository's tree; every example validates and an example
 * missing a required field or carrying an unknown one does not; the producer's builders, over real
 * operations on the fixture aggregate, pass the real outbox's validation (the same `assertValidEvent`
 * it runs before any statement); no payload schema admits a free-form string, so no address line,
 * serial number, fact value, name, e-mail or phone can enter an event; and exactly the seven Wave 1
 * events are registered. Runs under `pnpm test:contract` and `pnpm test`.
 */

const root = findRepositoryRoot(process.cwd());
if (root === undefined) throw new Error('the repository root was not found');
const contracts = loadEventContracts({ repositoryRoot: root });
const contractsDir = join(root, 'contracts/events');
const registry = JSON.parse(readFileSync(join(contractsDir, 'registry.json'), 'utf8')) as {
  events: {
    constant: string;
    owner: string;
    status: string;
    payload_schema?: string;
    examples?: string;
    pii_classification?: string;
    retention_class?: string;
  }[];
};
const homeEntries = registry.events.filter((entry) => entry.owner === 'home-intelligence');
const registered = homeEntries.filter((entry) => entry.status === 'registered');
const readJson = (file: string): unknown =>
  JSON.parse(readFileSync(join(contractsDir, file), 'utf8'));

const user = userActor();
const assertion = { sourceType: 'USER_PROVIDED', observedAt: T1 } as const;

function applied(aggregate: PropertyAggregate, result: OperationResult): HomeEventSource {
  return {
    saved: reload(aggregate, result.state),
    transition: result.transition,
    geography: NO_GEOGRAPHY,
  };
}

/** The seven builders over real operations, as the commands call them (D1). */
function producerEvents(): readonly OutboxEventInput[] {
  const { aggregate, ids } = fixture();
  const draft = fixture({ status: 'DRAFT' }).aggregate;
  const systemId = newId();
  const equipmentId = newId();
  const identifierFactId = newId();
  const successorId = newId();
  return [
    propertyCreatedEvent(createdSource()),
    propertyUpdatedEvent(
      applied(aggregate, updatePropertyAddress(aggregate, { address: MARKER_ADDRESS }, user)),
    ),
    propertyUpdatedEvent(applied(draft, activateProperty(draft, user))),
    propertyUpdatedEvent(applied(aggregate, archiveProperty(aggregate, user))),
    propertySystemAddedEvent(
      applied(
        aggregate,
        addPropertySystem(
          aggregate,
          { systemId, categoryKey: 'heating_cooling', categoryFactId: newId(), assertion },
          user,
        ),
      ),
      { systemId },
    ),
    equipmentAddedEvent(
      applied(
        aggregate,
        addEquipment(
          aggregate,
          {
            equipmentId,
            systemId: ids.systemId,
            categoryKey: 'tankless_water_heater',
            categoryFactId: newId(),
            assertion,
          },
          user,
        ),
      ),
      { systemId: ids.systemId, equipmentId },
    ),
    equipmentIdentifiedEvent(
      applied(
        aggregate,
        identifyEquipment(
          aggregate,
          {
            equipmentId: ids.equipmentId,
            identifierType: 'serial',
            value: MARKERS.serial,
            factId: identifierFactId,
            assertion,
          },
          user,
        ),
      ),
      { equipmentId: ids.equipmentId, identifierType: 'serial' },
    ),
    propertyFactDisputedEvent(
      applied(
        aggregate,
        disputeFact(aggregate, { factId: ids.roofFactId, disputedAt: T1, reasonCode: null }, user),
      ),
    ),
    propertyFactSupersededEvent(
      applied(
        aggregate,
        supersedeFact(
          aggregate,
          {
            factId: ids.roofFactId,
            successor: { factId: successorId, value: 'fixture-metal', assertion },
          },
          user,
        ),
      ),
    ),
  ];
}

function createdSource(): HomeEventSource {
  const { aggregate } = fixture({ status: 'DRAFT', address: false });
  // the fixture at version 3 stands in for a created property: the builder reads the household,
  // the status and the version, and the transition says the version read was null
  const transition = {
    operation: 'createProperty' as const,
    propertyId: aggregate.property.id,
    versionRead: null,
    propertyStatus: { from: null, to: 'DRAFT' as const },
    facts: [],
    sourceType: null,
    actor: user,
  };
  return { saved: aggregate, transition, geography: NO_GEOGRAPHY };
}

describe('the registered contracts (AC-01, AC-09)', () => {
  test('exactly the seven Wave 1 events are registered with both metadata fields; the other seven stay pending', () => {
    expect(registered.map((entry) => entry.constant)).toEqual(
      HOME_INTELLIGENCE_EVENTS.map((event) => event.constant),
    );
    for (const entry of registered) {
      expect(entry.pii_classification).toBe('INTERNAL');
      expect(entry.retention_class).toBe('delivered-outbox-event');
    }
    expect(
      homeEntries.filter((entry) => entry.status === 'pending').map((e) => e.constant),
    ).toEqual([
      'PROPERTY_FACT_INFERRED',
      'PROPERTY_FACT_CONFIRMED',
      'WARRANTY_RECORDED',
      'WARRANTY_EXPIRING',
      'MAINTENANCE_DUE',
      'MAINTENANCE_COMPLETED',
      'PROPERTY_DOCUMENT_ATTACHED',
    ]);
  });

  test('every example validates; one missing a required payload field or carrying an unknown one does not', () => {
    for (const entry of registered) {
      const examples = readJson(entry.examples ?? '') as Record<string, unknown>[];
      const schema = readJson(entry.payload_schema ?? '') as { required: string[] };
      expect(examples.length, entry.constant).toBeGreaterThanOrEqual(1);
      for (const example of examples) {
        expect(validateEvent(contracts, example).ok, entry.constant).toBe(true);
        const payload = example.payload as Record<string, unknown>;
        for (const field of schema.required) {
          const rest = Object.fromEntries(Object.entries(payload).filter(([key]) => key !== field));
          expect(validateEvent(contracts, { ...example, payload: rest }).ok, field).toBe(false);
        }
        expect(
          validateEvent(contracts, { ...example, payload: { ...payload, address_line1: 'x' } }).ok,
        ).toBe(false);
      }
    }
  });
});

describe('the producer (AC-05)', () => {
  test('every builder output passes the real outbox validation as a full envelope', async () => {
    const outbox = createOutbox({ contracts });
    const events = producerEvents();
    expect(events.map((event) => event.event_type)).toEqual([
      'fixora.home_intelligence.property_created',
      'fixora.home_intelligence.property_updated',
      'fixora.home_intelligence.property_updated',
      'fixora.home_intelligence.property_updated',
      'fixora.home_intelligence.property_system_added',
      'fixora.home_intelligence.equipment_added',
      'fixora.home_intelligence.equipment_identified',
      'fixora.home_intelligence.property_fact_disputed',
      'fixora.home_intelligence.property_fact_superseded',
    ]);
    await runWithContext({ correlation_id: randomUUID() }, async () => {
      for (const event of events) {
        const { tx, calls } = createRecordingTransaction({ rowCount: 1 });
        const envelope = await outbox.append(tx, event);
        expect(envelope.event_type).toBe(event.event_type);
        expect(envelope.metadata).toEqual({
          producer: 'home-intelligence',
          schema: `${event.event_type}.v1`,
        });
        expect(calls).toHaveLength(1);
      }
    });
  });

  test('a payload the builders never produce is refused before any statement', async () => {
    const outbox = createOutbox({ contracts });
    const [event] = producerEvents();
    if (event === undefined) throw new Error('no event');
    const { tx, calls } = createRecordingTransaction();
    await runWithContext({ correlation_id: randomUUID() }, async () => {
      await expect(
        outbox.append(tx, { ...event, payload: { ...event.payload, serial: 'SN-1' } }),
      ).rejects.toMatchObject({ code: 'EVENT_CONTRACT_VIOLATION' });
    });
    expect(calls).toHaveLength(0);
  });
});

/** Property names a payload may never carry (requirement rule 3, AC-06). */
const FORBIDDEN_NAMES = [
  'address',
  'line1',
  'line2',
  'city',
  'postal_code',
  'region_code',
  'country_code',
  'value',
  'serial',
  'model',
  'name',
  'display_name',
  'email',
  'phone',
  'category_key',
];
const ATTRIBUTE_PATTERN = '^[a-z][a-z0-9]*(?:_[a-z0-9]+)*(?:\\.[a-z][a-z0-9]*(?:_[a-z0-9]+)*)*$';

interface SchemaNode {
  type?: string | string[];
  format?: string;
  enum?: unknown[];
  pattern?: string;
  maxLength?: number;
  additionalProperties?: boolean;
  properties?: Record<string, SchemaNode>;
  items?: SchemaNode;
}

function walk(node: SchemaNode, path: string, visit: (node: SchemaNode, path: string) => void) {
  visit(node, path);
  for (const [name, child] of Object.entries(node.properties ?? {}))
    walk(child, `${path}/${name}`, visit);
  if (node.items !== undefined) walk(node.items, `${path}/items`, visit);
}

describe('redaction (AC-06; rule 3)', () => {
  test('every string in a payload schema is a uuid, a closed enum or the attribute key pattern; no forbidden property name', () => {
    for (const entry of registered) {
      const schema = readJson(entry.payload_schema ?? '') as SchemaNode;
      walk(schema, entry.constant, (node, path) => {
        const types = Array.isArray(node.type) ? node.type : [node.type];
        if (node.type === 'object') {
          expect(node.additionalProperties, path).toBe(false);
          for (const name of Object.keys(node.properties ?? {})) {
            expect(FORBIDDEN_NAMES, `${path}/${name}`).not.toContain(name);
          }
        }
        if (types.includes('string')) {
          const closed =
            node.format === 'uuid' ||
            Array.isArray(node.enum) ||
            (node.pattern === ATTRIBUTE_PATTERN && node.maxLength === 64);
          expect(closed, path).toBe(true);
        }
      });
    }
  });

  test('no example string holds whitespace, an at sign or more than 64 characters', () => {
    const strings: string[] = [];
    const collect = (value: unknown): void => {
      if (typeof value === 'string') strings.push(value);
      else if (Array.isArray(value)) value.forEach(collect);
      else if (value !== null && typeof value === 'object') Object.values(value).forEach(collect);
    };
    for (const entry of registered) {
      for (const example of readJson(entry.examples ?? '') as { payload: unknown }[]) {
        collect(example.payload);
      }
    }
    expect(strings.length).toBeGreaterThan(0);
    for (const value of strings) {
      expect(value, value).not.toMatch(/[\s@]/);
      expect(value.length, value).toBeLessThanOrEqual(64);
    }
  });
});
