import { isAppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import { PROPERTY_STATUSES } from '../aggregates/property.js';
import { HOME_ERROR_DETAIL_KEYS, HOME_LIFECYCLE_ERRORS } from '../errors/home-errors.js';
import { FACT_STATUSES } from '../value-objects/provenance.js';
import {
  confirmFact,
  disputeFact,
  identifyEquipment,
  recordFact,
  supersedeFact,
} from './fact-operations.js';
import { HOME_OPERATIONS } from './operation-support.js';
import {
  ANONYMOUS_ACTOR,
  MARKERS,
  MARKER_ADDRESS,
  T1,
  fixture,
  newId,
  operationCalls,
  reload,
  serialised,
  thrown,
  userActor,
  withFactAt,
} from './operations.test-support.js';
import {
  activateProperty,
  addEquipment,
  createProperty,
  updatePropertyAddress,
} from './property-operations.js';

/**
 * FIX-HOME-003 AC-12 (decision D10): every refusal of every operation, raised over an aggregate
 * whose address lines, model, serial and fact values are unique markers, exposes none of them in
 * its message, details, JSON, stack or cause chain; a lifecycle error's details hold only
 * `current_status`, `target_status` and `operation`, each a closed-set enum value. Malformed input
 * holding a marker is a `TypeError` naming the field, never the value. Transition records carry no
 * value either.
 */

const user = userActor();
const assertion = { sourceType: 'USER_PROVIDED', observedAt: T1 } as const;
const NEEDLES = Object.values(MARKERS);
const ENUM_VALUES = new Set<string>([...PROPERTY_STATUSES, ...FACT_STATUSES, ...HOME_OPERATIONS]);

/** Every refusal the operations raise, by name, each over marker-bearing data. */
function refusals(): readonly (readonly [string, () => unknown])[] {
  const { aggregate, ids } = fixture();
  const archived = fixture({ status: 'ARCHIVED' });
  const draftWithout = fixture({ status: 'DRAFT', address: false });
  const superseded = withFactAt(aggregate, 'SUPERSEDED');
  const technician = withFactAt(aggregate, 'TECHNICIAN_CONFIRMED');
  const confirmedSerial = reload(
    aggregate,
    confirmFact(
      aggregate,
      {
        factId: ids.serialFactId,
        successorId: newId(),
        sourceType: 'TECHNICIAN_CONFIRMED',
        observedAt: T1,
      },
      user,
    ).state,
  );
  const categoryFactId = aggregate.facts.find(
    (fact) => fact.subject.type === 'equipment' && fact.attribute === 'category',
  )?.id;
  const archivedCalls = Object.entries(operationCalls(archived.ids)).map(
    ([name, call]) => [`archived ${name}`, () => call(archived.aggregate, user)] as const,
  );
  return [
    ...archivedCalls,
    ['property transition', () => activateProperty(aggregate, user)],
    ['address required', () => activateProperty(draftWithout.aggregate, user)],
    [
      'actor invalid',
      () => disputeFact(aggregate, { factId: ids.roofFactId, disputedAt: T1 }, ANONYMOUS_ACTOR),
    ],
    [
      'confirmation actor',
      () =>
        confirmFact(
          aggregate,
          {
            factId: ids.roofFactId,
            successorId: newId(),
            sourceType: 'HUMAN_REVIEWED',
            observedAt: T1,
            value: MARKERS.value,
          },
          ANONYMOUS_ACTOR,
        ),
    ],
    [
      'fact transition (superseded)',
      () =>
        supersedeFact(
          superseded.aggregate,
          {
            factId: superseded.fact.id,
            successor: { factId: newId(), value: MARKERS.value, assertion },
          },
          user,
        ),
    ],
    [
      'fact transition (precedence)',
      () =>
        identifyEquipment(
          confirmedSerial,
          {
            equipmentId: ids.equipmentId,
            identifierType: 'serial',
            value: MARKERS.serial,
            factId: newId(),
            assertion,
          },
          user,
        ),
    ],
    [
      'fact transition (rank)',
      () =>
        confirmFact(
          technician.aggregate,
          {
            factId: technician.fact.id,
            successorId: newId(),
            sourceType: 'HUMAN_REVIEWED',
            observedAt: T1,
            value: MARKERS.value,
          },
          user,
        ),
    ],
    [
      'current exists',
      () =>
        recordFact(
          aggregate,
          {
            factId: newId(),
            subject: { type: 'property' },
            attribute: 'roof_material',
            value: MARKERS.value,
            assertion,
          },
          user,
        ),
    ],
    ['fact not found', () => disputeFact(aggregate, { factId: newId(), disputedAt: T1 }, user)],
    [
      'subject not found',
      () =>
        identifyEquipment(
          aggregate,
          {
            equipmentId: newId(),
            identifierType: 'model',
            value: MARKERS.model,
            factId: newId(),
            assertion,
          },
          user,
        ),
    ],
    [
      'source invalid',
      () =>
        recordFact(
          aggregate,
          {
            factId: newId(),
            subject: { type: 'property' },
            attribute: 'pool',
            value: MARKERS.value,
            assertion: { ...assertion, status: 'HUMAN_REVIEWED' },
          },
          user,
        ),
    ],
    [
      'category mismatch',
      () =>
        supersedeFact(
          aggregate,
          {
            factId: categoryFactId ?? '',
            successor: { factId: newId(), value: 'furnace', assertion },
          },
          user,
        ),
    ],
    [
      'category mismatch (add)',
      () =>
        addEquipment(
          aggregate,
          {
            equipmentId: newId(),
            systemId: ids.systemId,
            categoryKey: 'range',
            categoryFactId: newId(),
            assertion,
          },
          user,
        ),
    ],
    // malformed input holding a marker: a TypeError naming the field
    [
      'malformed address',
      () =>
        updatePropertyAddress(
          aggregate,
          { address: { ...MARKER_ADDRESS, regionCode: MARKERS.city } },
          user,
        ),
    ],
    [
      'malformed address at creation',
      () =>
        createProperty(
          {
            id: newId(),
            householdId: newId(),
            address: { ...MARKER_ADDRESS, line1: `${MARKERS.line1}\u0007` },
          },
          user,
        ),
    ],
    [
      'malformed identifier',
      () =>
        identifyEquipment(
          aggregate,
          {
            equipmentId: ids.equipmentId,
            identifierType: 'serial',
            value: MARKERS.serial.repeat(20),
            factId: newId(),
            assertion,
          },
          user,
        ),
    ],
    [
      'malformed corrected identifier',
      () =>
        confirmFact(
          aggregate,
          {
            factId: ids.modelFactId,
            successorId: newId(),
            sourceType: 'HUMAN_REVIEWED',
            observedAt: T1,
            value: `${MARKERS.model}\n`,
          },
          user,
        ),
    ],
    [
      'malformed value',
      () =>
        recordFact(
          aggregate,
          {
            factId: newId(),
            subject: { type: 'property' },
            attribute: 'pool',
            value: `${MARKERS.value}\u0000`,
            assertion,
          },
          user,
        ),
    ],
    [
      'malformed reason',
      () =>
        disputeFact(
          aggregate,
          { factId: ids.roofFactId, disputedAt: T1, reasonCode: MARKERS.value },
          user,
        ),
    ],
    [
      'malformed category value',
      () =>
        supersedeFact(
          aggregate,
          {
            factId: categoryFactId ?? '',
            successor: { factId: newId(), value: MARKERS.value, assertion },
          },
          user,
        ),
    ],
  ];
}

describe('AC-12: no address line, model, serial or value reaches an error', () => {
  const cases = refusals();

  for (const [name, work] of cases) {
    test(`${name}: refused without exposing a marker`, () => {
      const error = thrown(work);
      const text = serialised(error);
      for (const needle of NEEDLES) expect(text).not.toContain(needle);
      if (isAppError(error)) {
        expect(error.message).toBe(error.definition.message);
        expect(error.cause).toBeUndefined();
        for (const [key, value] of Object.entries(error.details ?? {})) {
          expect(HOME_ERROR_DETAIL_KEYS).toContain(key);
          expect(typeof value).toBe('string');
          expect(ENUM_VALUES.has(value as string)).toBe(true);
        }
      } else {
        expect(error).toBeInstanceOf(TypeError);
        expect((error as TypeError).message).toMatch(/^[a-zA-Z]+: /);
      }
    });
  }

  test('the cases raise every FIX-HOME-003 error code', () => {
    const raised = new Set(
      cases
        .map(([, work]) => thrown(work))
        .flatMap((error) => (isAppError(error) ? [error.code] : [])),
    );
    expect([...raised].sort()).toEqual(HOME_LIFECYCLE_ERRORS.map((item) => item.code).sort());
  });

  test('no transition record carries a value, identifier or address line', () => {
    const { aggregate, ids } = fixture({ status: 'DRAFT' });
    for (const call of Object.values(operationCalls(ids))) {
      const text = JSON.stringify(call(aggregate, user).transition);
      for (const needle of NEEDLES) expect(text).not.toContain(needle);
    }
    const created = createProperty(
      { id: newId(), householdId: newId(), address: MARKER_ADDRESS },
      user,
    );
    const text = JSON.stringify(created.transition);
    for (const needle of NEEDLES) expect(text).not.toContain(needle);
  });
});
