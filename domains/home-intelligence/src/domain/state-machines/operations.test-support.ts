import { randomUUID } from 'node:crypto';

import { type AppError, isAppError } from '@fixora/platform-errors';
import { SYSTEM_ACTORS, type SystemActorRegistry, systemActorId } from '@fixora/platform-events';

import type {
  Fact,
  FactDispute,
  PropertyAggregate,
  PropertyState,
  PropertyStatus,
} from '../aggregates/property.js';
import type { AddressValue } from '../value-objects/address.js';
import type { ProvenanceActor } from '../value-objects/actor.js';
import type { FactSubject, FactValue } from '../value-objects/fact.js';
import type { FactStatus, SourceType } from '../value-objects/provenance.js';
import {
  confirmFact,
  disputeFact,
  identifyEquipment,
  recordFact,
  supersedeFact,
} from './fact-operations.js';
import {
  type HomeOperation,
  type OperationOptions,
  type OperationResult,
  freezeDeep,
} from './operation-support.js';
import {
  activateProperty,
  addEquipment,
  addPropertySystem,
  archiveProperty,
  updatePropertyAddress,
} from './property-operations.js';

/**
 * Fixtures of the FIX-HOME-003 operation unit suites (decision D12): frozen `PropertyAggregate`
 * values built in memory, as `loadProperty` returns them, with unique marker strings in every
 * address line, identifier and value so the AC-12 suite can prove none reaches an error. Test-only:
 * excluded from the build by `tsconfig.build.json`.
 */

/** A fresh lowercase uuid. */
export function newId(): string {
  return randomUUID();
}

/** A fixed time: operations read no clock, so every time is an input. */
export const T0 = new Date('2026-10-01T09:00:00.000Z');
export const T1 = new Date('2026-10-15T09:00:00.000Z');

/** Unique needles; none may appear in a serialised error (AC-12). */
export const MARKERS = Object.freeze({
  line1: 'Line1-Marker-7f3a19',
  line2: 'Line2-Marker-c2e804',
  city: 'City-Marker-5b9d22',
  model: 'MODEL-MARKER-91c2aa',
  serial: 'SERIAL-MARKER-4d8e61',
  value: 'value-marker-2b6f03',
});

export const MARKER_ADDRESS: AddressValue = Object.freeze({
  line1: MARKERS.line1,
  line2: MARKERS.line2,
  city: MARKERS.city,
  regionCode: 'TX',
  postalCode: '77036',
  countryCode: 'US',
});

const JOB_ACTOR_ID = '8a3f6c21-0d4e-4b7a-9e15-6c2d8f0a4b93';

/** The real registry plus one registered `system` job, `home.test-job` (on no operation's list). */
export const TEST_REGISTRY: SystemActorRegistry = Object.freeze({
  version: SYSTEM_ACTORS.version,
  entries: Object.freeze([
    ...SYSTEM_ACTORS.entries,
    Object.freeze({
      key: 'home.test-job',
      actor_id: JOB_ACTOR_ID,
      kind: 'job' as const,
      owner: 'FIX-HOME-003',
      since: SYSTEM_ACTORS.version,
      description: 'Test only.',
    }),
  ]),
});

export function userActor(): ProvenanceActor {
  return Object.freeze({ type: 'user', id: newId() });
}

/** Registered in `TEST_REGISTRY` only. */
export const TEST_JOB_ACTOR: ProvenanceActor = Object.freeze({ type: 'system', id: JOB_ACTOR_ID });

/** Registered in the real registry, listed by no Home Intelligence operation. */
export const RETENTION_ACTOR: ProvenanceActor = Object.freeze({
  type: 'system',
  id: systemActorId('retention-expiry'),
});

/** A `system` actor no registry holds. */
export const UNREGISTERED_SYSTEM_ACTOR: ProvenanceActor = Object.freeze({
  type: 'system',
  id: 'b7e4d2c1-3f5a-4e6b-8c9d-0a1b2c3d4e5f',
});

/** ADR-0012 R5's anonymous actor, refused by every Home Intelligence operation. */
export const ANONYMOUS_ACTOR = Object.freeze({
  type: 'anonymous',
  id: systemActorId('anonymous'),
}) as unknown as ProvenanceActor;

export interface StoredFactSpec {
  readonly id?: string;
  readonly subject: FactSubject;
  readonly attribute: string;
  readonly value: FactValue;
  readonly sourceType: SourceType;
  /** The asserted (provenance) status; defaults per the source's usual initial status. */
  readonly asserted?: FactStatus;
  /** The lifecycle status; defaults to `asserted`. */
  readonly status?: FactStatus;
  readonly createdBy?: ProvenanceActor;
  readonly supersedesFactId?: string | null;
}

const USUAL: Readonly<Record<SourceType, FactStatus>> = {
  USER_PROVIDED: 'REPORTED',
  DOCUMENT_EXTRACTED: 'INFERRED',
  BUILDER_TEMPLATE: 'EXPECTED_TEMPLATE',
  MANUFACTURER_DATA: 'INFERRED',
  PARTNER_DATA: 'INFERRED',
  AI_INFERRED: 'INFERRED',
  HUMAN_REVIEWED: 'HUMAN_REVIEWED',
  TECHNICIAN_CONFIRMED: 'TECHNICIAN_CONFIRMED',
  SYSTEM_DERIVED: 'INFERRED',
};

/** A stored fact of `propertyId`, as `loadProperty` returns it. */
export function storedFact(propertyId: string, spec: StoredFactSpec): Fact {
  const asserted = spec.asserted ?? USUAL[spec.sourceType];
  return {
    id: spec.id ?? newId(),
    propertyId,
    subject: spec.subject,
    attribute: spec.attribute,
    value: spec.value,
    status: spec.status ?? asserted,
    provenance: {
      sourceType: spec.sourceType,
      sourceReference: null,
      observedAt: T0,
      recordedAt: T0,
      confidence: null,
      status: asserted,
      createdBy: spec.createdBy ?? userActor(),
      supersedesFactId: spec.supersedesFactId ?? null,
    },
    createdAt: T0,
    updatedAt: T0,
  };
}

export interface FixtureIds {
  readonly propertyId: string;
  readonly systemId: string;
  readonly equipmentId: string;
  readonly modelFactId: string;
  readonly serialFactId: string;
  /** `roof_material`, USER_PROVIDED, `REPORTED`, valued `MARKERS.value`. */
  readonly roofFactId: string;
  /** `year_built`, AI_INFERRED, `INFERRED`. */
  readonly yearFactId: string;
}

export interface Fixture {
  readonly aggregate: PropertyAggregate;
  readonly ids: FixtureIds;
}

/**
 * A stored property at version 3: the marker address (unless `address: false`), a water-heating
 * system and a tank water heater with their origin category facts, a model (DOCUMENT_EXTRACTED)
 * and a serial (USER_PROVIDED) identifier with marker values, a user `roof_material` fact with the
 * marker value and an AI `year_built` fact. Deeply frozen.
 */
export function fixture(
  options: { readonly status?: PropertyStatus; readonly address?: boolean } = {},
): Fixture {
  const propertyId = newId();
  const systemId = newId();
  const equipmentId = newId();
  const equipment = { type: 'equipment', equipmentId } as const;
  const systemCategory = storedFact(propertyId, {
    subject: { type: 'system', systemId },
    attribute: 'category',
    value: 'water_heating',
    sourceType: 'USER_PROVIDED',
  });
  const equipmentCategory = storedFact(propertyId, {
    subject: equipment,
    attribute: 'category',
    value: 'tank_water_heater',
    sourceType: 'USER_PROVIDED',
  });
  const model = storedFact(propertyId, {
    subject: equipment,
    attribute: 'identifier.model',
    value: null,
    sourceType: 'DOCUMENT_EXTRACTED',
  });
  const serial = storedFact(propertyId, {
    subject: equipment,
    attribute: 'identifier.serial',
    value: null,
    sourceType: 'USER_PROVIDED',
  });
  const roof = storedFact(propertyId, {
    subject: { type: 'property' },
    attribute: 'roof_material',
    value: MARKERS.value,
    sourceType: 'USER_PROVIDED',
  });
  const year = storedFact(propertyId, {
    subject: { type: 'property' },
    attribute: 'year_built',
    value: 1998,
    sourceType: 'AI_INFERRED',
  });
  const aggregate: PropertyAggregate = {
    property: {
      id: propertyId,
      householdId: newId(),
      status: options.status ?? 'ACTIVE',
      statusChangedAt: T0,
      version: 3,
      createdAt: T0,
      updatedAt: T0,
    },
    address: options.address === false ? null : { ...MARKER_ADDRESS, createdAt: T0, updatedAt: T0 },
    systems: [
      { id: systemId, propertyId, categoryKey: 'water_heating', createdAt: T0, updatedAt: T0 },
    ],
    equipment: [
      {
        id: equipmentId,
        propertyId,
        systemId,
        categoryKey: 'tank_water_heater',
        createdAt: T0,
        updatedAt: T0,
      },
    ],
    identifiers: [
      {
        factId: model.id,
        propertyId,
        equipmentId,
        identifierType: 'model',
        value: MARKERS.model,
        createdAt: T0,
      },
      {
        factId: serial.id,
        propertyId,
        equipmentId,
        identifierType: 'serial',
        value: MARKERS.serial,
        createdAt: T0,
      },
    ],
    facts: [systemCategory, equipmentCategory, model, serial, roof, year],
    disputes: [],
  };
  return {
    aggregate: freezeDeep(aggregate),
    ids: {
      propertyId,
      systemId,
      equipmentId,
      modelFactId: model.id,
      serialFactId: serial.id,
      roofFactId: roof.id,
      yearFactId: year.id,
    },
  };
}

/** `aggregate` with more stored facts and disputes, deeply frozen. */
export function withStored(
  aggregate: PropertyAggregate,
  facts: readonly Fact[],
  disputes: readonly FactDispute[] = [],
): PropertyAggregate {
  return freezeDeep({
    ...aggregate,
    facts: [...aggregate.facts, ...facts],
    disputes: [...aggregate.disputes, ...disputes],
  });
}

/** The source that asserts each status a stored fact can hold first (D4). */
const SOURCE_OF: Readonly<Record<FactStatus, SourceType>> = {
  EXPECTED_TEMPLATE: 'BUILDER_TEMPLATE',
  INFERRED: 'AI_INFERRED',
  REPORTED: 'USER_PROVIDED',
  HUMAN_REVIEWED: 'HUMAN_REVIEWED',
  TECHNICIAN_CONFIRMED: 'TECHNICIAN_CONFIRMED',
  DISPUTED: 'AI_INFERRED',
  SUPERSEDED: 'AI_INFERRED',
};

/**
 * `aggregate` with a stored property fact (attribute `probe_<n>`, a marker value) in lifecycle
 * status `status`, valid as storage holds it: `DISPUTED` with its dispute record, `SUPERSEDED`
 * with its current successor.
 */
export function withFactAt(
  aggregate: PropertyAggregate,
  status: FactStatus,
  attribute = `probe_${status.toLowerCase()}`,
): { readonly aggregate: PropertyAggregate; readonly fact: Fact } {
  const propertyId = aggregate.property.id;
  const fact = storedFact(propertyId, {
    subject: { type: 'property' },
    attribute,
    value: MARKERS.value,
    sourceType: SOURCE_OF[status],
    status,
  });
  if (status === 'DISPUTED') {
    const dispute: FactDispute = {
      factId: fact.id,
      propertyId,
      disputedBy: userActor(),
      disputedAt: T0,
      reasonCode: null,
      recordedAt: T0,
    };
    return { aggregate: withStored(aggregate, [fact], [dispute]), fact };
  }
  if (status === 'SUPERSEDED') {
    const successor = storedFact(propertyId, {
      subject: { type: 'property' },
      attribute,
      value: 'successor',
      sourceType: 'AI_INFERRED',
      supersedesFactId: fact.id,
    });
    return { aggregate: withStored(aggregate, [fact, successor]), fact };
  }
  return { aggregate: withStored(aggregate, [fact]), fact };
}

/** The error `work` throws; fails the test when it returns. */
export function thrown(work: () => unknown): unknown {
  try {
    work();
  } catch (error) {
    return error;
  }
  throw new Error('expected the operation to throw');
}

/** The `AppError` `work` throws. */
export function refusal(work: () => unknown): AppError {
  const error = thrown(work);
  if (isAppError(error)) return error;
  throw new Error(`expected an AppError, got ${String(error)}`, { cause: error });
}

/** Every string an error exposes: message, name, stack, JSON, details and the cause chain. */
export function serialised(error: unknown): string {
  const parts: string[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 6 && current !== undefined && current !== null; depth += 1) {
    if (current instanceof Error) {
      parts.push(current.name, current.message, current.stack ?? '', String(current));
      if (isAppError(current)) parts.push(JSON.stringify(current), JSON.stringify(current.details));
      current = current.cause;
    } else {
      parts.push(JSON.stringify(current));
      current = undefined;
    }
  }
  return parts.join('\n');
}

/** One valid call of an operation on a loaded aggregate. */
export type OperationCall = (
  aggregate: PropertyAggregate,
  actor: unknown,
  options?: OperationOptions,
) => OperationResult;

/**
 * A valid call of each operation but `createProperty` on a `fixture()` aggregate: each succeeds
 * on a `DRAFT` fixture with an address and a `user` actor. Fresh ids per call.
 */
export function operationCalls(
  ids: FixtureIds,
): Readonly<Record<Exclude<HomeOperation, 'createProperty'>, OperationCall>> {
  const assertion = { sourceType: 'USER_PROVIDED', observedAt: T1 } as const;
  return {
    updatePropertyAddress: (aggregate, actor, options) =>
      updatePropertyAddress(aggregate, { address: MARKER_ADDRESS }, actor, options),
    activateProperty: (aggregate, actor, options) => activateProperty(aggregate, actor, options),
    archiveProperty: (aggregate, actor, options) => archiveProperty(aggregate, actor, options),
    addPropertySystem: (aggregate, actor, options) =>
      addPropertySystem(
        aggregate,
        { systemId: newId(), categoryKey: 'plumbing', categoryFactId: newId(), assertion },
        actor,
        options,
      ),
    addEquipment: (aggregate, actor, options) =>
      addEquipment(
        aggregate,
        {
          equipmentId: newId(),
          systemId: ids.systemId,
          categoryKey: 'tankless_water_heater',
          categoryFactId: newId(),
          assertion,
        },
        actor,
        options,
      ),
    identifyEquipment: (aggregate, actor, options) =>
      identifyEquipment(
        aggregate,
        {
          equipmentId: ids.equipmentId,
          identifierType: 'serial',
          value: `${MARKERS.serial}-2`,
          factId: newId(),
          assertion,
        },
        actor,
        options,
      ),
    recordFact: (aggregate, actor, options) =>
      recordFact(
        aggregate,
        {
          factId: newId(),
          subject: { type: 'property' },
          attribute: 'has_basement',
          value: false,
          assertion,
        },
        actor,
        options,
      ),
    disputeFact: (aggregate, actor, options) =>
      disputeFact(aggregate, { factId: ids.roofFactId, disputedAt: T1 }, actor, options),
    supersedeFact: (aggregate, actor, options) =>
      supersedeFact(
        aggregate,
        {
          factId: ids.roofFactId,
          successor: { factId: newId(), value: `${MARKERS.value}-2`, assertion },
        },
        actor,
        options,
      ),
    confirmFact: (aggregate, actor, options) =>
      confirmFact(
        aggregate,
        {
          factId: ids.yearFactId,
          successorId: newId(),
          sourceType: 'HUMAN_REVIEWED',
          observedAt: T1,
        },
        actor,
        options,
      ),
  };
}

/**
 * The aggregate `saveProperty` would return for `state`, built in memory so unit suites can chain
 * operations the way a command does (D9: save between steps). Server-set fields take `T1`.
 */
export function reload(previous: PropertyAggregate, state: PropertyState): PropertyAggregate {
  const propertyId = previous.property.id;
  return freezeDeep({
    property: {
      ...previous.property,
      status: state.property.status,
      version: state.property.version + 1,
    },
    address: state.address === null ? null : { ...state.address, createdAt: T1, updatedAt: T1 },
    systems: state.systems.map((item) => ({ ...item, propertyId, createdAt: T1, updatedAt: T1 })),
    equipment: state.equipment.map((item) => ({
      ...item,
      propertyId,
      createdAt: T1,
      updatedAt: T1,
    })),
    identifiers: state.identifiers.map((item) => ({ ...item, propertyId, createdAt: T1 })),
    facts: state.facts.map((fact) => ({
      ...fact,
      propertyId,
      provenance: { ...fact.provenance, recordedAt: T1 },
      createdAt: T1,
      updatedAt: T1,
    })),
    disputes: (state.disputes ?? []).map((item) => ({ ...item, propertyId, recordedAt: T1 })),
  });
}
