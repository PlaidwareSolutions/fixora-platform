import { afterEach, describe, expect, test, vi } from 'vitest';

import { PROPERTY_STATUSES, type PropertyStatus } from '../aggregates/property.js';
import { propertyTransition } from '../value-objects/property-lifecycle.js';
import {
  HOME_OPERATIONS,
  OPERATION_SYSTEM_ACTORS,
  operationActorViolation,
} from './operation-support.js';
import {
  ANONYMOUS_ACTOR,
  MARKER_ADDRESS,
  RETENTION_ACTOR,
  TEST_JOB_ACTOR,
  TEST_REGISTRY,
  T1,
  UNREGISTERED_SYSTEM_ACTOR,
  fixture,
  newId,
  operationCalls,
  refusal,
  thrown,
  userActor,
} from './operations.test-support.js';
import {
  activateProperty,
  addEquipment,
  addPropertySystem,
  archiveProperty,
  createProperty,
  updatePropertyAddress,
} from './property-operations.js';
import { supersedeFact } from './fact-operations.js';

/**
 * FIX-HOME-003 AC-01, AC-03, AC-04 and D15 over the pure operations (decisions D1, D2, D9, D14,
 * D15): the Property lifecycle over all nine status pairs, activation's address rule, the archived
 * refusal of every operation, the per-operation system-actor lists, and the shape of the result.
 */

const user = userActor();
const assertion = { sourceType: 'USER_PROVIDED', observedAt: T1 } as const;

afterEach(() => {
  vi.useRealTimers();
});

describe('AC-01: the Property lifecycle over all nine status pairs', () => {
  // an unchanged DRAFT or ACTIVE status is an ordinary save, no transition
  const expected: Readonly<Record<`${PropertyStatus}->${PropertyStatus}`, string>> = {
    'DRAFT->DRAFT': 'ok',
    'DRAFT->ACTIVE': 'ok',
    'DRAFT->ARCHIVED': 'ok',
    'ACTIVE->DRAFT': 'HOME_PROPERTY_TRANSITION_INVALID',
    'ACTIVE->ACTIVE': 'ok',
    'ACTIVE->ARCHIVED': 'ok',
    'ARCHIVED->DRAFT': 'HOME_PROPERTY_ARCHIVED',
    'ARCHIVED->ACTIVE': 'HOME_PROPERTY_ARCHIVED',
    'ARCHIVED->ARCHIVED': 'HOME_PROPERTY_ARCHIVED',
  };

  /**
   * The outcome of asking for `from -> to` through the operations: an unchanged status is an
   * ordinary save (`updatePropertyAddress`), `-> ACTIVE` is `activateProperty`, `-> ARCHIVED` is
   * `archiveProperty`; no operation produces `DRAFT` from `ACTIVE`.
   */
  function attempt(from: PropertyStatus, to: PropertyStatus): string {
    const { aggregate, ids } = fixture({ status: from });
    const snapshot = structuredClone(aggregate);
    let outcome: string;
    try {
      let status: PropertyStatus;
      if (from === to) {
        status = updatePropertyAddress(aggregate, { address: MARKER_ADDRESS }, user).state.property
          .status;
      } else if (to === 'ACTIVE') {
        status = activateProperty(aggregate, user).state.property.status;
      } else if (to === 'ARCHIVED') {
        status = archiveProperty(aggregate, user).state.property.status;
      } else if (from === 'ARCHIVED') {
        status = updatePropertyAddress(aggregate, { address: MARKER_ADDRESS }, user).state.property
          .status;
      } else {
        const reached = Object.values(operationCalls(ids)).flatMap((call) => {
          try {
            return [call(aggregate, user).state.property.status];
          } catch {
            return [];
          }
        });
        expect(reached).not.toContain('DRAFT');
        expect(propertyTransition(from, to)).toEqual({ ok: false, refusal: 'invalid' });
        return 'HOME_PROPERTY_TRANSITION_INVALID';
      }
      expect(status).toBe(to);
      outcome = 'ok';
    } catch (error) {
      outcome = refusal(() => {
        throw error;
      }).code;
    }
    expect(aggregate).toEqual(snapshot);
    return outcome;
  }

  for (const from of PROPERTY_STATUSES) {
    for (const to of PROPERTY_STATUSES) {
      test(`${from} -> ${to}`, () => {
        expect(attempt(from, to)).toBe(expected[`${from}->${to}`]);
      });
    }
  }

  test('activateProperty on ACTIVE names both statuses in details, enum values only', () => {
    const { aggregate } = fixture({ status: 'ACTIVE' });
    const error = refusal(() => activateProperty(aggregate, user));
    expect(error.code).toBe('HOME_PROPERTY_TRANSITION_INVALID');
    expect(error.details).toEqual({ current_status: 'ACTIVE', target_status: 'ACTIVE' });
  });

  test('createProperty creates DRAFT with its address, at no version', () => {
    const id = newId();
    const householdId = newId();
    const { state, transition } = createProperty(
      { id, householdId, address: MARKER_ADDRESS },
      user,
    );
    expect(state).toEqual({ id, householdId, status: 'DRAFT', address: MARKER_ADDRESS });
    expect(transition).toEqual({
      operation: 'createProperty',
      propertyId: id,
      versionRead: null,
      propertyStatus: { from: null, to: 'DRAFT' },
      facts: [],
      sourceType: null,
      actor: user,
    });
    expect(Object.isFrozen(state)).toBe(true);
    expect(createProperty({ id, householdId }, user).state.address).toBeNull();
  });

  test('createProperty refuses a malformed id or address with a TypeError naming the field', () => {
    expect(thrown(() => createProperty({ id: 'x', householdId: newId() }, user))).toBeInstanceOf(
      TypeError,
    );
    const error = thrown(() =>
      createProperty(
        { id: newId(), householdId: newId(), address: { ...MARKER_ADDRESS, postalCode: '1' } },
        user,
      ),
    );
    expect(error).toBeInstanceOf(TypeError);
    expect(String(error)).toContain('address.postalCode');
  });
});

describe('AC-03: activation needs an address', () => {
  test('a DRAFT property without an address is HOME_PROPERTY_ADDRESS_REQUIRED, unchanged', () => {
    const { aggregate } = fixture({ status: 'DRAFT', address: false });
    const snapshot = structuredClone(aggregate);
    expect(refusal(() => activateProperty(aggregate, user)).code).toBe(
      'HOME_PROPERTY_ADDRESS_REQUIRED',
    );
    expect(aggregate).toEqual(snapshot);
  });

  test('with an address it moves to ACTIVE, at the version read, and records the move', () => {
    const { aggregate } = fixture({ status: 'DRAFT' });
    const { state, transition } = activateProperty(aggregate, user);
    expect(state.property).toEqual({
      id: aggregate.property.id,
      version: 3,
      status: 'ACTIVE',
      householdId: aggregate.property.householdId,
    });
    expect(transition).toEqual({
      operation: 'activateProperty',
      propertyId: aggregate.property.id,
      versionRead: 3,
      propertyStatus: { from: 'DRAFT', to: 'ACTIVE' },
      facts: [],
      sourceType: null,
      actor: user,
    });
  });

  test('an address set by updatePropertyAddress, then saved, lets the next activation pass', () => {
    const { aggregate } = fixture({ status: 'DRAFT', address: false });
    const { state } = updatePropertyAddress(aggregate, { address: MARKER_ADDRESS }, user);
    expect(state.address).toEqual(MARKER_ADDRESS);
    expect(state.property.status).toBe('DRAFT');
    // operations take the aggregate saveProperty returns (D9); a stored address is enough
    const saved = { ...aggregate, address: { ...MARKER_ADDRESS, createdAt: T1, updatedAt: T1 } };
    expect(activateProperty(saved, user).state.property.status).toBe('ACTIVE');
  });
});

describe('AC-04: every operation refuses an ARCHIVED property first', () => {
  const { aggregate, ids } = fixture({ status: 'ARCHIVED' });
  const calls = operationCalls(ids);
  for (const [operation, call] of Object.entries(calls)) {
    test(`${operation} on ARCHIVED is HOME_PROPERTY_ARCHIVED and leaves the aggregate unchanged`, () => {
      const snapshot = structuredClone(aggregate);
      const error = refusal(() => call(aggregate, user));
      expect(error.code).toBe('HOME_PROPERTY_ARCHIVED');
      expect(error.details).toBeUndefined();
      expect(aggregate).toEqual(snapshot);
      expect(Object.isFrozen(aggregate.facts)).toBe(true);
    });
  }

  test('the archived refusal comes before the actor check, except confirmFact (D7)', () => {
    for (const [operation, call] of Object.entries(calls)) {
      const error = refusal(() => call(aggregate, ANONYMOUS_ACTOR));
      expect(error.code).toBe(
        operation === 'confirmFact'
          ? 'HOME_FACT_CONFIRMATION_ACTOR_INVALID'
          : 'HOME_PROPERTY_ARCHIVED',
      );
    }
  });

  test('ten operations are covered, all but createProperty', () => {
    expect(Object.keys(calls).sort()).toEqual(
      HOME_OPERATIONS.filter((operation) => operation !== 'createProperty').sort(),
    );
  });
});

describe('D15: system actors per operation (ADR-0012)', () => {
  const { aggregate, ids } = fixture({ status: 'DRAFT' });
  const calls = operationCalls(ids);

  test('every list is empty in Wave 1', () => {
    for (const operation of HOME_OPERATIONS) expect(OPERATION_SYSTEM_ACTORS[operation]).toEqual([]);
    expect(Object.isFrozen(OPERATION_SYSTEM_ACTORS)).toBe(true);
  });

  for (const [operation, call] of Object.entries(calls)) {
    test(`${operation}: a valid call by a user succeeds; a registered system actor not on its list is refused`, () => {
      expect(call(aggregate, user).transition.operation).toBe(operation);
      const expectedCode =
        operation === 'confirmFact' ? 'HOME_FACT_CONFIRMATION_ACTOR_INVALID' : 'HOME_ACTOR_INVALID';
      expect(refusal(() => call(aggregate, TEST_JOB_ACTOR, { registry: TEST_REGISTRY })).code).toBe(
        expectedCode,
      );
      expect(refusal(() => call(aggregate, RETENTION_ACTOR)).code).toBe(expectedCode);
      expect(refusal(() => call(aggregate, UNREGISTERED_SYSTEM_ACTOR)).code).toBe(expectedCode);
      expect(refusal(() => call(aggregate, ANONYMOUS_ACTOR)).code).toBe(expectedCode);
      expect(refusal(() => call(aggregate, { type: 'user', id: 'not-a-uuid' })).code).toBe(
        'HOME_ACTOR_INVALID',
      );
    });
  }

  test('createProperty refuses the same actors', () => {
    const input = { id: newId(), householdId: newId() };
    expect(
      refusal(() => createProperty(input, TEST_JOB_ACTOR, { registry: TEST_REGISTRY })).code,
    ).toBe('HOME_ACTOR_INVALID');
    expect(refusal(() => createProperty(input, ANONYMOUS_ACTOR)).code).toBe('HOME_ACTOR_INVALID');
    expect(refusal(() => createProperty(input, null)).code).toBe('HOME_ACTOR_INVALID');
  });

  test('a system actor passes only when its registry key is on the list it is checked against', () => {
    expect(
      operationActorViolation('archiveProperty', TEST_JOB_ACTOR, TEST_REGISTRY, ['home.test-job']),
    ).toBeUndefined();
    expect(operationActorViolation('archiveProperty', TEST_JOB_ACTOR, TEST_REGISTRY)).toBe(
      'ACTOR_SYSTEM_NOT_LISTED',
    );
    expect(
      operationActorViolation('archiveProperty', TEST_JOB_ACTOR, TEST_REGISTRY, [
        'retention-expiry',
      ]),
    ).toBe('ACTOR_SYSTEM_NOT_LISTED');
    // a user registered as a system actor is never a user (R3, R4)
    expect(
      operationActorViolation(
        'archiveProperty',
        { type: 'user', id: TEST_JOB_ACTOR.id },
        TEST_REGISTRY,
      ),
    ).toBe('ACTOR_USER_REGISTERED');
  });
});

describe('systems and equipment (FIX-HOME-001 D6; FIX-HOME-003 D8)', () => {
  test('addPropertySystem adds the system with its origin category fact at the asserted status', () => {
    const { aggregate } = fixture();
    const systemId = newId();
    const categoryFactId = newId();
    const { state, transition } = addPropertySystem(
      aggregate,
      { systemId, categoryKey: 'electrical', categoryFactId, assertion },
      user,
    );
    expect(state.systems.at(-1)).toEqual({ id: systemId, categoryKey: 'electrical' });
    const fact = state.facts.at(-1);
    expect(fact).toMatchObject({
      id: categoryFactId,
      subject: { type: 'system', systemId },
      attribute: 'category',
      value: 'electrical',
      status: 'REPORTED',
      provenance: { sourceType: 'USER_PROVIDED', status: 'REPORTED', createdBy: user },
    });
    expect(transition.facts).toEqual([{ factId: categoryFactId, from: null, to: 'REPORTED' }]);
    expect(transition.sourceType).toBe('USER_PROVIDED');
  });

  test('addEquipment needs a system of the property: HOME_SUBJECT_NOT_FOUND, for other too', () => {
    const { aggregate } = fixture();
    for (const categoryKey of ['furnace', 'other']) {
      const error = refusal(() =>
        addEquipment(
          aggregate,
          {
            equipmentId: newId(),
            systemId: newId(),
            categoryKey,
            categoryFactId: newId(),
            assertion,
          },
          user,
        ),
      );
      expect(error.code, categoryKey).toBe('HOME_SUBJECT_NOT_FOUND');
    }
  });

  test('an equipment category must belong to the system category, except other', () => {
    const { aggregate, ids } = fixture();
    const add = (categoryKey: string) =>
      addEquipment(
        aggregate,
        {
          equipmentId: newId(),
          systemId: ids.systemId,
          categoryKey,
          categoryFactId: newId(),
          assertion,
        },
        user,
      );
    expect(refusal(() => add('furnace')).code).toBe('HOME_EQUIPMENT_CATEGORY_MISMATCH');
    expect(add('heat_pump_water_heater').state.equipment.at(-1)?.categoryKey).toBe(
      'heat_pump_water_heater',
    );
    expect(add('other').state.equipment.at(-1)?.categoryKey).toBe('other');
    expect(thrown(() => add('not_a_category'))).toBeInstanceOf(TypeError);
  });

  test('the system category a reader shows is its current category fact (a correction counts)', () => {
    const { aggregate, ids } = fixture();
    const systemCategory = aggregate.facts.find(
      (fact) => fact.subject.type === 'system' && fact.attribute === 'category',
    );
    if (systemCategory === undefined) throw new Error('fixture');
    const corrected = supersedeFact(
      aggregate,
      {
        factId: systemCategory.id,
        successor: { factId: newId(), value: 'heating_cooling', assertion },
      },
      user,
    ).state;
    // as saveProperty would return it
    const reloaded = {
      ...aggregate,
      facts: [
        ...aggregate.facts.map((fact) =>
          fact.id === systemCategory.id ? { ...fact, status: 'SUPERSEDED' as const } : fact,
        ),
        {
          ...corrected.facts.at(-1),
          propertyId: aggregate.property.id,
          provenance: { ...corrected.facts.at(-1)?.provenance, recordedAt: T1 },
          createdAt: T1,
          updatedAt: T1,
        },
      ],
    } as typeof aggregate;
    const furnace = addEquipment(
      reloaded,
      {
        equipmentId: newId(),
        systemId: ids.systemId,
        categoryKey: 'furnace',
        categoryFactId: newId(),
        assertion,
      },
      user,
    );
    expect(furnace.state.equipment.at(-1)?.categoryKey).toBe('furnace');
  });
});

describe('purity (D9)', () => {
  test('no clock is read: the same input gives the same result at any time', () => {
    const { aggregate, ids } = fixture({ status: 'DRAFT' });
    vi.useFakeTimers();
    for (const call of Object.values(operationCalls(ids))) {
      vi.setSystemTime(new Date('2020-01-01T00:00:00.000Z'));
      const before = JSON.stringify(call(aggregate, user).transition);
      vi.setSystemTime(new Date('2031-06-01T00:00:00.000Z'));
      const after = JSON.stringify(call(aggregate, user).transition);
      expect(after.replace(/[0-9a-f-]{36}/g, '')).toBe(before.replace(/[0-9a-f-]{36}/g, ''));
    }
    const first = updatePropertyAddress(aggregate, { address: MARKER_ADDRESS }, user);
    vi.setSystemTime(new Date('2040-01-01T00:00:00.000Z'));
    expect(updatePropertyAddress(aggregate, { address: MARKER_ADDRESS }, user)).toEqual(first);
  });

  test('a result is deeply frozen and carries no server-set field', () => {
    const { aggregate, ids } = fixture({ status: 'DRAFT' });
    const { state } = operationCalls(ids).recordFact(aggregate, user);
    expect(Object.isFrozen(state)).toBe(true);
    expect(Object.isFrozen(state.facts)).toBe(true);
    expect(Object.isFrozen(state.facts.at(-1)?.provenance)).toBe(true);
    expect(JSON.stringify(state)).not.toMatch(/recordedAt|createdAt|updatedAt|statusChangedAt/);
  });
});
