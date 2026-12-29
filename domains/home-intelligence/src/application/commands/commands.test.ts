import { INSERT_AUDIT_EVENT_SQL } from '@fixora/platform-audit';
import type { Transaction } from '@fixora/platform-database';
import { AppError, isAppError } from '@fixora/platform-errors';
import type { EventEnvelope } from '@fixora/event-types';
import type { Outbox, OutboxEventInput } from '@fixora/platform-outbox';
import {
  NOOP_TELEMETRY,
  createLogger,
  createMemorySink,
  runWithContext,
} from '@fixora/platform-observability';
import { describe, expect, test } from 'vitest';

import * as applicationEntry from '../../contracts/application.js';
import {
  HOME_PERMISSIONS,
  createHomeIntelligenceApplication,
} from '../../contracts/application.js';
import type {
  PropertyAggregate,
  PropertyRepository,
  PropertyState,
} from '../../domain/aggregates/property.js';
import { supersedeFact } from '../../domain/state-machines/fact-operations.js';
import {
  MARKERS,
  T1,
  fixture,
  newId,
  reload,
  storedFact,
  withStored,
} from '../../domain/state-machines/operations.test-support.js';
import { toFactResponse } from '../queries/mapping.js';
import type { GeographyRepository } from '../../infrastructure/repositories/geography-repository.js';
import {
  type CommandRuntime,
  assertLockedZip,
  createCommandRuntime,
  readBody,
} from './command-support.js';
import { addEquipment, addPropertySystem, identifyEquipment } from './equipment-commands.js';
import { checkCorrection, disputePropertyFact, supersedePropertyFact } from './fact-commands.js';
import {
  activateProperty,
  archiveProperty,
  createProperty,
  readAddress,
  updatePropertyAddress,
} from './property-commands.js';

/**
 * FIX-HOME-002 command unit tests (plan section 1.5): request validation and stable codes, the
 * handler order of specification section 7 (body before load, load and version before the
 * operation, save before audit), each command's state coming from its FIX-HOME-003 operation, the
 * homeowner's assertion fixed to `USER_PROVIDED`, the DTO categories, the permission declarations
 * and the application entry's surface. A fake repository and transaction record what runs.
 */

const USER = '0d6e4c1a-5b7f-4c2e-9a8d-1f3b5c7e9a20';
const actor = { type: 'user', userId: USER } as const;

interface Harness {
  readonly runtime: CommandRuntime;
  readonly tx: Transaction;
  readonly events: string[];
  readonly saved: PropertyState[];
  readonly audits: unknown[][];
  /** FIX-HOME-004: every outbox input the commands appended, in order. */
  readonly appended: OutboxEventInput[];
}

/**
 * FIX-HOME-004 D11: a recording fake outbox. A real one cannot run here: the harness correlation is
 * not a uuid and the fake transaction accepts only the audit statement; the integration suites run
 * the real outbox over the loaded contracts.
 */
function recordingOutbox(events: string[], appended: OutboxEventInput[]): Outbox {
  return {
    append(_tx: Transaction, input: OutboxEventInput): Promise<EventEnvelope> {
      events.push('append');
      appended.push(input);
      return Promise.resolve(input as unknown as EventEnvelope);
    },
  };
}

function harness(
  aggregate: PropertyAggregate | undefined,
  ids: string[] = [],
  options: { readonly savedPostalCode?: string } = {},
): Harness {
  const events: string[] = [];
  const saved: PropertyState[] = [];
  const audits: unknown[][] = [];
  const appended: OutboxEventInput[] = [];
  const repository: PropertyRepository = {
    createProperty: (_tx, input) => {
      events.push('create');
      const id = input.id ?? newId();
      return Promise.resolve(
        reload(
          {
            property: {
              id,
              householdId: input.householdId,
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
          },
          {
            property: { id, version: 0, status: 'DRAFT' },
            address: input.address ?? null,
            systems: [],
            equipment: [],
            identifiers: [],
            facts: [],
          },
        ),
      );
    },
    loadProperty: () => {
      events.push('load');
      return Promise.resolve(aggregate);
    },
    saveProperty: (_tx, next) => {
      events.push('save');
      saved.push(next);
      if (aggregate === undefined) throw new Error('nothing loaded');
      const stored = reload(aggregate, next);
      // re-review N3: a save that changed the ZIP (no code path does today)
      return Promise.resolve(
        options.savedPostalCode === undefined || stored.address === null
          ? stored
          : { ...stored, address: { ...stored.address, postalCode: options.savedPostalCode } },
      );
    },
    listFacts: () => Promise.resolve([]),
    listProperties: () => Promise.resolve([]),
  };
  const queue = [...ids];
  // FIX-HOME-006: no market is known to the unit harness (the geography integration suites cover it)
  const geography = {
    // review finding 2: the shared ZIP lock is a statement the PostgreSQL suites cover
    lockZipCodes: (_tx: Transaction, zipCodes: readonly string[]) => {
      events.push(`lock:${zipCodes.join(',')}`);
      return Promise.resolve();
    },
    resolveMarketId: () => Promise.resolve(null),
    setPropertyMarket: () => {
      events.push('market');
      return Promise.resolve();
    },
    readPropertyGeography: () => Promise.resolve(new Map()),
  } as unknown as GeographyRepository;
  const runtime = createCommandRuntime({
    repository,
    outbox: recordingOutbox(events, appended),
    geography,
    logger: createLogger({
      identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
      sink: createMemorySink(),
    }),
    telemetry: NOOP_TELEMETRY,
    clock: () => T1,
    newId: () => queue.shift() ?? newId(),
  });
  const tx = {
    query: (sql: string, params?: readonly unknown[]) => {
      if (sql === INSERT_AUDIT_EVENT_SQL) {
        events.push('audit');
        audits.push([...(params ?? [])]);
        return Promise.resolve({ rows: [{ audit_id: newId() }], rowCount: 1 });
      }
      throw new Error(`unexpected statement: ${sql}`);
    },
  } as unknown as Transaction;
  return { runtime, tx, events, saved, audits, appended };
}

const inRequest = <T>(work: () => Promise<T>): Promise<T> =>
  runWithContext({ correlation_id: 'unit-correlation', request_id: 'unit-request' }, work);

async function refusalOf(work: () => Promise<unknown>): Promise<AppError> {
  try {
    await inRequest(work);
  } catch (error) {
    if (isAppError(error)) return error;
    throw error;
  }
  throw new Error('expected a refusal');
}

describe('FIX-HOME-002 D6: request validation', () => {
  test('a closed body: an unknown field is refused as body, never by the key sent', () => {
    for (const body of [{ source_type: 'TECHNICIAN_CONFIRMED' }, [], 'text', null]) {
      try {
        readBody(body, ['expected_version']);
        throw new Error('accepted');
      } catch (error) {
        expect(isAppError(error) && error.code).toBe('HOME_REQUEST_INVALID');
        expect((error as AppError).details).toEqual({ fields: ['body'] });
        expect(JSON.stringify(error)).not.toContain('source_type');
      }
    }
    expect(readBody(undefined, [])).toEqual({});
  });

  test('an address names the snake-case field it breaks and never its value', () => {
    const valid = {
      line1: MARKERS.line1,
      line2: null,
      city: MARKERS.city,
      region_code: 'TX',
      postal_code: '77036',
      country_code: 'US',
    };
    expect(readAddress(valid)).toEqual({
      line1: MARKERS.line1,
      line2: null,
      city: MARKERS.city,
      regionCode: 'TX',
      postalCode: '77036',
      countryCode: 'US',
    });
    const cases: [Record<string, unknown>, string][] = [
      [{ ...valid, line1: ' ' }, 'address.line1'],
      [{ ...valid, city: 'x'.repeat(201) }, 'address.city'],
      [{ ...valid, region_code: 'texas' }, 'address.region_code'],
      [{ ...valid, postal_code: '7703' }, 'address.postal_code'],
      [{ ...valid, country_code: 'usa' }, 'address.country_code'],
      [{ ...valid, street: MARKERS.line2 }, 'address'],
    ];
    for (const [value, field] of cases) {
      try {
        readAddress(value);
        throw new Error('accepted');
      } catch (error) {
        expect((error as AppError).details).toEqual({ fields: [field] });
        expect(JSON.stringify(error)).not.toContain(MARKERS.line1);
        expect(JSON.stringify(error)).not.toContain(MARKERS.line2);
      }
    }
  });

  test('every field rule answers HOME_REQUEST_INVALID before anything is loaded', async () => {
    const { aggregate, ids } = fixture();
    const cases: [string, (h: Harness) => Promise<unknown>, string][] = [
      [
        'missing version',
        (h) => activateProperty(h.runtime, h.tx, { actor, propertyId: ids.propertyId, body: {} }),
        'expected_version',
      ],
      [
        'bad path id',
        (h) =>
          archiveProperty(h.runtime, h.tx, {
            actor,
            propertyId: 'P-1',
            body: { expected_version: 3 },
          }),
        'property_id',
      ],
      [
        'system category',
        (h) =>
          addPropertySystem(h.runtime, h.tx, {
            actor,
            propertyId: ids.propertyId,
            body: { expected_version: 3, category_key: 'pool' },
          }),
        'category_key',
      ],
      [
        'equipment system id',
        (h) =>
          addEquipment(h.runtime, h.tx, {
            actor,
            propertyId: ids.propertyId,
            body: { expected_version: 3, system_id: 'x', category_key: 'furnace' },
          }),
        'system_id',
      ],
      [
        'equipment category',
        (h) =>
          addEquipment(h.runtime, h.tx, {
            actor,
            propertyId: ids.propertyId,
            body: { expected_version: 3, system_id: ids.systemId, category_key: 'heating_cooling' },
          }),
        'category_key',
      ],
      [
        'identifier type',
        (h) =>
          identifyEquipment(h.runtime, h.tx, {
            actor,
            propertyId: ids.propertyId,
            equipmentId: ids.equipmentId,
            body: { expected_version: 3, identifier_type: 'barcode', value: 'V' },
          }),
        'identifier_type',
      ],
      [
        'identifier value',
        (h) =>
          identifyEquipment(h.runtime, h.tx, {
            actor,
            propertyId: ids.propertyId,
            equipmentId: ids.equipmentId,
            body: {
              expected_version: 3,
              identifier_type: 'serial',
              value: `${MARKERS.serial}\u0007`,
            },
          }),
        'value',
      ],
      [
        'equipment path id',
        (h) =>
          identifyEquipment(h.runtime, h.tx, {
            actor,
            propertyId: ids.propertyId,
            equipmentId: 'E',
            body: { expected_version: 3, identifier_type: 'serial', value: 'V' },
          }),
        'equipment_id',
      ],
      [
        'fact path id',
        (h) =>
          disputePropertyFact(h.runtime, h.tx, {
            actor,
            propertyId: ids.propertyId,
            factId: 'F',
            body: { expected_version: 3 },
          }),
        'fact_id',
      ],
      [
        'corrected value',
        (h) =>
          supersedePropertyFact(h.runtime, h.tx, {
            actor,
            propertyId: ids.propertyId,
            factId: ids.roofFactId,
            body: { expected_version: 3, value: null },
          }),
        'value',
      ],
      [
        'household',
        (h) => createProperty(h.runtime, h.tx, { actor, body: { household_id: 'H' } }),
        'household_id',
      ],
    ];
    for (const [label, run, field] of cases) {
      const h = harness(aggregate);
      const error = await refusalOf(() => run(h));
      expect([label, error.code, error.details]).toEqual([
        label,
        'HOME_REQUEST_INVALID',
        { fields: [field] },
      ]);
      expect(h.events).toEqual([]);
      expect(JSON.stringify(error)).not.toContain(MARKERS.serial);
    }
  });

  test('state-dependent rules are checked on the loaded aggregate (D6): identifier facts and category kinds', () => {
    const { aggregate, ids } = fixture();
    const fail = (factId: string, value: string): unknown => {
      try {
        checkCorrection(aggregate, factId, value);
        return undefined;
      } catch (error) {
        return (error as AppError).details;
      }
    };
    expect(fail(ids.serialFactId, 'S')).toEqual({ fields: ['fact_id'] });
    expect(fail(ids.modelFactId, 'M')).toEqual({ fields: ['fact_id'] });
    const systemCategory = aggregate.facts.find(
      (fact) => fact.attribute === 'category' && fact.subject.type === 'system',
    );
    const equipmentCategory = aggregate.facts.find(
      (fact) => fact.attribute === 'category' && fact.subject.type === 'equipment',
    );
    expect(fail(systemCategory?.id ?? '', 'furnace')).toEqual({ fields: ['value'] });
    expect(fail(systemCategory?.id ?? '', 'plumbing')).toBeUndefined();
    expect(fail(equipmentCategory?.id ?? '', 'plumbing')).toEqual({ fields: ['value'] });
    expect(fail(equipmentCategory?.id ?? '', 'tankless_water_heater')).toBeUndefined();
    expect(fail(ids.roofFactId, 'slate')).toBeUndefined();
    expect(fail(newId(), 'x')).toBeUndefined(); // an unknown fact is the operation's HOME_FACT_NOT_FOUND
  });
});

describe('FIX-HOME-002 handler order (specification section 7)', () => {
  test("load, then the operation, then save, then one audit row; the saved state is the operation's", async () => {
    const { aggregate, ids } = fixture();
    const successor = newId();
    const h = harness(aggregate, [successor]);
    const result = await inRequest(() =>
      supersedePropertyFact(h.runtime, h.tx, {
        actor,
        propertyId: ids.propertyId,
        factId: ids.roofFactId,
        body: { expected_version: 3, value: 'slate' },
      }),
    );
    // FIX-HOME-004 D5: the event is the last write, after the audit row
    expect(h.events).toEqual(['load', 'save', 'audit', 'append']);
    const expected = supersedeFact(
      aggregate,
      {
        factId: ids.roofFactId,
        successor: {
          factId: successor,
          value: 'slate',
          assertion: { sourceType: 'USER_PROVIDED', observedAt: T1 },
        },
      },
      { type: 'user', id: USER },
    );
    expect(h.saved).toEqual([expected.state]);
    expect(result.transition).toEqual(expected.transition);
    expect(result.outcome).toBe('created');
    expect(result.data).toMatchObject({
      superseded_fact_id: ids.roofFactId,
      version: 4,
      fact: { fact_id: successor, value: 'slate', status: 'REPORTED', category: 'USER_PROVIDED' },
    });
    // the audit row: user actor, property resource, ids and statuses only
    const [params] = h.audits;
    expect(params?.slice(0, 5)).toEqual([
      'user',
      USER,
      'home.fact.supersede',
      'property',
      ids.propertyId,
    ]);
    expect(JSON.stringify(h.audits)).not.toContain('slate');
    expect(JSON.stringify(h.audits)).not.toContain(MARKERS.value);
  });

  test('a stale version is refused after the load and before the operation: nothing saved or audited', async () => {
    const { aggregate, ids } = fixture();
    const h = harness(aggregate);
    const error = await refusalOf(() =>
      archiveProperty(h.runtime, h.tx, {
        actor,
        propertyId: ids.propertyId,
        body: { expected_version: 2 },
      }),
    );
    expect([error.code, error.details]).toEqual(['VERSION_CONFLICT', { current_version: 3 }]);
    expect(h.events).toEqual(['load']);
  });

  test('an unknown property is HOME_PROPERTY_NOT_FOUND; an archived one HOME_PROPERTY_ARCHIVED, nothing saved', async () => {
    const missing = harness(undefined);
    expect(
      (
        await refusalOf(() =>
          activateProperty(missing.runtime, missing.tx, {
            actor,
            propertyId: newId(),
            body: { expected_version: 1 },
          }),
        )
      ).code,
    ).toBe('HOME_PROPERTY_NOT_FOUND');
    const { aggregate, ids } = fixture({ status: 'ARCHIVED' });
    const h = harness(aggregate);
    const error = await refusalOf(() =>
      updatePropertyAddress(h.runtime, h.tx, {
        actor,
        propertyId: ids.propertyId,
        body: {
          expected_version: 3,
          address: {
            line1: 'A',
            city: 'B',
            region_code: 'TX',
            postal_code: '77036',
            country_code: 'US',
          },
        },
      }),
    );
    expect(error.code).toBe('HOME_PROPERTY_ARCHIVED');
    // review finding 2: the shared ZIP lock comes before the load (plan M2)
    expect(h.events).toEqual(['lock:77036', 'load']);
  });

  test('review R1: on an ARCHIVED property a supersede answers HOME_PROPERTY_ARCHIVED before any correction rule', async () => {
    const { aggregate, ids } = fixture({ status: 'ARCHIVED' });
    const systemCategory = aggregate.facts.find(
      (fact) => fact.attribute === 'category' && fact.subject.type === 'system',
    );
    const cases: [string, unknown][] = [
      [ids.serialFactId, 'NEW-SERIAL'],
      [systemCategory?.id ?? '', 'furnace'],
      [ids.roofFactId, 'slate'],
    ];
    for (const [factId, value] of cases) {
      const h = harness(aggregate);
      const error = await refusalOf(() =>
        supersedePropertyFact(h.runtime, h.tx, {
          actor,
          propertyId: ids.propertyId,
          factId,
          body: { expected_version: 3, value },
        }),
      );
      expect(error.code).toBe('HOME_PROPERTY_ARCHIVED');
      expect(h.events).toEqual(['load']);
    }
  });

  test('CreateProperty creates DRAFT through the operation, then audits; no version is read', async () => {
    const propertyId = newId();
    const h = harness(undefined, [propertyId]);
    const household = newId();
    const result = await inRequest(() =>
      createProperty(h.runtime, h.tx, { actor, body: { household_id: household } }),
    );
    // FIX-HOME-004 D5: PROPERTY_CREATED is the last write, after the audit row
    expect(h.events).toEqual(['create', 'market', 'audit', 'append']);
    expect(result.data).toMatchObject({
      property_id: propertyId,
      household_id: household,
      status: 'DRAFT',
      address: null,
    });
    expect(result.transition).toMatchObject({
      operation: 'createProperty',
      versionRead: null,
      propertyStatus: { from: null, to: 'DRAFT' },
    });
  });

  test('AC-11: every fact a command records is USER_PROVIDED, REPORTED, by the acting user', async () => {
    const { aggregate, ids } = fixture();
    const runs: ((h: Harness) => Promise<unknown>)[] = [
      (h) =>
        addPropertySystem(h.runtime, h.tx, {
          actor,
          propertyId: ids.propertyId,
          body: { expected_version: 3, category_key: 'roofing' },
        }),
      (h) =>
        addEquipment(h.runtime, h.tx, {
          actor,
          propertyId: ids.propertyId,
          body: {
            expected_version: 3,
            system_id: ids.systemId,
            category_key: 'tankless_water_heater',
          },
        }),
      (h) =>
        identifyEquipment(h.runtime, h.tx, {
          actor,
          propertyId: ids.propertyId,
          equipmentId: ids.equipmentId,
          body: { expected_version: 3, identifier_type: 'serial', value: 'NEW-SERIAL' },
        }),
      (h) =>
        supersedePropertyFact(h.runtime, h.tx, {
          actor,
          propertyId: ids.propertyId,
          factId: ids.yearFactId,
          body: { expected_version: 3, value: 2004 },
        }),
    ];
    for (const run of runs) {
      const h = harness(aggregate);
      await inRequest(() => run(h));
      const [state] = h.saved;
      const known = new Set(aggregate.facts.map((fact) => fact.id));
      const created = (state?.facts ?? []).filter((fact) => !known.has(fact.id));
      expect(created).toHaveLength(1);
      expect(created[0]?.provenance).toMatchObject({
        sourceType: 'USER_PROVIDED',
        status: 'REPORTED',
        observedAt: T1,
        createdBy: { type: 'user', id: USER },
      });
    }
  });

  test('a dispute records the acting user, the request time and no reason', async () => {
    const { aggregate, ids } = fixture();
    const h = harness(aggregate);
    const result = await inRequest(() =>
      disputePropertyFact(h.runtime, h.tx, {
        actor,
        propertyId: ids.propertyId,
        factId: ids.yearFactId,
        body: { expected_version: 3 },
      }),
    );
    expect(h.saved[0]?.disputes?.at(-1)).toEqual({
      factId: ids.yearFactId,
      disputedBy: { type: 'user', id: USER },
      disputedAt: T1,
      reasonCode: null,
    });
    expect(result.data).toMatchObject({ fact: { status: 'DISPUTED', category: 'INFERRED' } });
  });
});

describe('re-review N3: the ZIP locked before the row is the ZIP saved', () => {
  const moved = {
    line1: 'A',
    city: 'B',
    region_code: 'TX',
    postal_code: '77036',
    country_code: 'US',
  };

  test('UpdatePropertyAddress locks the address ZIP before it loads the property, and records the market under it', async () => {
    const { aggregate, ids } = fixture();
    const h = harness(aggregate);
    await inRequest(() =>
      updatePropertyAddress(h.runtime, h.tx, {
        actor,
        propertyId: ids.propertyId,
        body: { expected_version: 3, address: moved },
      }),
    );
    expect(h.events.slice(0, 4)).toEqual(['lock:77036', 'load', 'save', 'lock:77036']);
    expect(h.events).toContain('market');
  });

  test('a saved ZIP other than the locked one is an internal error before any second lock or market write', async () => {
    const { aggregate, ids } = fixture();
    const h = harness(aggregate, [], { savedPostalCode: '77037' });
    let failure: unknown;
    try {
      await inRequest(() =>
        updatePropertyAddress(h.runtime, h.tx, {
          actor,
          propertyId: ids.propertyId,
          body: { expected_version: 3, address: moved },
        }),
      );
    } catch (error) {
      failure = error;
    }
    expect(isAppError(failure)).toBe(false);
    expect((failure as Error).message).toMatch(/invariant, plan M2/);
    expect(h.events).toEqual(['lock:77036', 'load', 'save']);
  });

  test('assertLockedZip compares ZIPs: a ZIP+4 of the same ZIP and two addresses with no ZIP pass', () => {
    const us = (postalCode: string) => ({ countryCode: 'US', postalCode });
    expect(() => {
      assertLockedZip('X', us('77036'), us('77036-1234'));
    }).not.toThrow();
    expect(() => {
      assertLockedZip('X', null, { countryCode: 'CA', postalCode: '77036' });
    }).not.toThrow();
    expect(() => {
      assertLockedZip('X', us('77036'), null);
    }).toThrow(/invariant/);
  });
});

describe('FIX-HOME-002 D7: DTOs', () => {
  test('each fact carries its category, computed from its provenance', () => {
    const { aggregate } = fixture();
    const propertyId = aggregate.property.id;
    const cases = [
      ['USER_PROVIDED', 'USER_PROVIDED'],
      ['AI_INFERRED', 'INFERRED'],
      ['BUILDER_TEMPLATE', 'TEMPLATE_DERIVED'],
      ['HUMAN_REVIEWED', 'CONFIRMED'],
      ['TECHNICIAN_CONFIRMED', 'CONFIRMED'],
    ] as const;
    for (const [sourceType, category] of cases) {
      const fact = storedFact(propertyId, {
        subject: { type: 'property' },
        attribute: 'probe',
        value: 1,
        sourceType,
      });
      const dto = toFactResponse(fact, undefined);
      expect([sourceType, dto.category, dto.provenance.source_type, dto.dispute]).toEqual([
        sourceType,
        category,
        sourceType,
        null,
      ]);
    }
    expect(withStored(aggregate, []).facts).toHaveLength(aggregate.facts.length);
  });
});

describe('FIX-HOME-002 D1, D2: the application entry and the permissions', () => {
  test('the eight permissions: keys, resource types, owner; no recovery mark exists', () => {
    expect(
      HOME_PERMISSIONS.map((declared) => [declared.permission.key, declared.resourceType]),
    ).toEqual([
      ['property.list', null],
      ['property.create', 'household'],
      ['property.read', 'property'],
      ['property.update', 'property'],
      ['property.activate', 'property'],
      ['property.archive', 'property'],
      ['equipment.write', 'property'],
      ['fact.dispute', 'property'],
    ]);
    for (const declared of HOME_PERMISSIONS) {
      expect(declared.permission.owner).toBe('home-intelligence');
      expect(Object.keys(declared).sort()).toEqual(['permission', 'resourceType']);
    }
  });

  test('the entry exports operations, declarations and errors, never a repository; no confirmation command exists (AC-11, AC-12)', () => {
    const names = Object.keys(applicationEntry);
    expect(names.filter((name) => /repositor/i.test(name))).toEqual([]);
    const application = createHomeIntelligenceApplication({
      database: { transaction: () => Promise.reject(new Error('none')) } as never,
      outbox: { append: () => Promise.reject(new Error('none')) },
      logger: createLogger({
        identity: { service_name: 'x', service_version: 'x', environment: 'development' },
        sink: createMemorySink(),
      }),
      telemetry: NOOP_TELEMETRY,
    });
    expect(Object.keys(application.commands).sort()).toEqual([
      'activateProperty',
      'addEquipment',
      'addPropertySystem',
      'archiveProperty',
      'closeServiceRegion',
      'createProperty',
      'disputePropertyFact',
      'identifyEquipment',
      'joinWaitlist',
      'leaveWaitlist',
      'openServiceRegion',
      'recordMaintenanceCompletion', // FIX-HOME-009
      'recordWarranty', // FIX-HOME-009
      'removeUserWaitlistEntries',
      'renameCommunity',
      'renameServiceRegion',
      'supersedePropertyFact',
      'updateMarket',
      'updatePropertyAddress',
      'updateServiceRegionCoverage',
    ]);
    expect(Object.keys(application.queries).sort()).toEqual([
      'checkServiceability',
      'getEquipment',
      'getProperty',
      'getPropertyContextForTechnician',
      'getPropertyTwin',
      'getProvenanceHistory',
      'getServiceAddressForTechnician', // OD-W4-09
      'getWaitlistDemand',
      'listEquipment',
      'listEquipmentForTechnician', // FIX-SVC-008 D-11
      'listMaintenanceRecords', // FIX-HOME-009 D-13
      'listMarkets',
      'listMyWaitlistEntries',
      'listPropertiesByIds',
      'listServiceHistory', // FIX-HOME-008 D-10
      'listWarranties', // FIX-HOME-009 D-13
    ]);
    expect(() =>
      createHomeIntelligenceApplication({
        database: {} as never,
        outbox: { append: () => Promise.reject(new Error('none')) },
        logger: {} as never,
        telemetry: NOOP_TELEMETRY,
      }),
    ).toThrow(TypeError);
    // FIX-HOME-004 D5: no outbox, no application (a composition can never drop events silently)
    expect(() =>
      createHomeIntelligenceApplication({
        database: { transaction: () => Promise.reject(new Error('none')) } as never,
        logger: createLogger({
          identity: { service_name: 'x', service_version: 'x', environment: 'development' },
          sink: createMemorySink(),
        }),
        telemetry: NOOP_TELEMETRY,
      } as never),
    ).toThrow(/outbox must be an Outbox/);
    expect(new AppError(applicationEntry.HOME_ERRORS[0]).code).toBe('HOME_PROPERTY_NOT_FOUND');
  });
});
