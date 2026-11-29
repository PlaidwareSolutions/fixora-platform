import { describe, expect, test } from 'vitest';

import type { PropertyAggregate } from '../aggregates/property.js';
import { MARKERS, fixture, newId, storedFact, withStored } from './operations.test-support.js';
import { freezeDeep } from './operation-support.js';
import {
  MANUFACTURER_ATTRIBUTE,
  TECHNICIAN_ATTRIBUTES,
  planTechnicianConfirmation,
} from './technician-confirmation.js';

/**
 * FIX-SVC-008 D-8 (OD-W7-22 option A): the supersession rule of a technician-confirmed equipment
 * fact, over the FIX-HOME-003 fixture (a tank water heater with a DOCUMENT_EXTRACTED model and a
 * USER_PROVIDED serial, both rank 0, and no make).
 */
const NONE = new Set<string>();
const stated = (
  fields: Partial<Record<'manufacturer' | 'modelNumber' | 'serialNumber', string | null>>,
) => ({
  manufacturer: null,
  modelNumber: null,
  serialNumber: null,
  ...fields,
});

/** The fixture with a current make asserted by `sourceType`. */
function withMake(
  sourceType: 'TECHNICIAN_CONFIRMED' | 'HUMAN_REVIEWED' | 'USER_PROVIDED',
  status?: 'DISPUTED',
) {
  const { aggregate, ids } = fixture();
  const make = storedFact(ids.propertyId, {
    subject: { type: 'equipment', equipmentId: ids.equipmentId },
    attribute: MANUFACTURER_ATTRIBUTE,
    value: 'Acme',
    sourceType,
    ...(status === undefined ? {} : { status }),
  });
  return { aggregate: withStored(aggregate, [make]), ids, make };
}

/** The fixture whose current serial is a technician-confirmed one valued `SN-TC-1`. */
function withConfirmedSerial(): {
  aggregate: PropertyAggregate;
  equipmentId: string;
  factId: string;
} {
  const { aggregate, ids } = fixture();
  const confirmed = storedFact(ids.propertyId, {
    subject: { type: 'equipment', equipmentId: ids.equipmentId },
    attribute: 'identifier.serial',
    value: null,
    sourceType: 'TECHNICIAN_CONFIRMED',
    supersedesFactId: ids.serialFactId,
  });
  const next = freezeDeep({
    ...aggregate,
    facts: [
      ...aggregate.facts.map((fact) =>
        fact.id === ids.serialFactId ? { ...fact, status: 'SUPERSEDED' as const } : fact,
      ),
      confirmed,
    ],
    identifiers: [
      ...aggregate.identifiers,
      {
        factId: confirmed.id,
        propertyId: ids.propertyId,
        equipmentId: ids.equipmentId,
        identifierType: 'serial' as const,
        value: 'SN-TC-1',
        createdAt: confirmed.createdAt,
      },
    ],
  });
  return { aggregate: next, equipmentId: ids.equipmentId, factId: confirmed.id };
}

describe('FIX-SVC-008 D-8: planTechnicianConfirmation', () => {
  test('the three attributes, in the order the consumer writes them', () => {
    expect(TECHNICIAN_ATTRIBUTES).toEqual([
      'manufacturer',
      'identifier.model',
      'identifier.serial',
    ]);
  });

  test('no current fact is created; a rank-0 current fact (inferred, reported) is confirmed with the stated value', () => {
    const { aggregate, ids } = fixture();
    expect(
      planTechnicianConfirmation(
        aggregate,
        ids.equipmentId,
        stated({ manufacturer: 'Acme', modelNumber: MARKERS.model, serialNumber: 'SN-NEW' }),
        NONE,
      ),
    ).toEqual([
      { kind: 'create', attribute: 'manufacturer', value: 'Acme' },
      {
        kind: 'confirm',
        attribute: 'identifier.model',
        factId: ids.modelFactId,
        value: MARKERS.model,
      },
      {
        kind: 'confirm',
        attribute: 'identifier.serial',
        factId: ids.serialFactId,
        value: 'SN-NEW',
      },
    ]);
  });

  test('an attribute the part left empty is not listed', () => {
    const { aggregate, ids } = fixture();
    expect(planTechnicianConfirmation(aggregate, ids.equipmentId, stated({}), NONE)).toEqual([]);
  });

  test('a technician-confirmed current fact: the same value is unchanged, another value needs a person', () => {
    const { aggregate, ids, make } = withMake('TECHNICIAN_CONFIRMED');
    expect(
      planTechnicianConfirmation(
        aggregate,
        ids.equipmentId,
        stated({ manufacturer: 'Acme' }),
        NONE,
      ),
    ).toEqual([{ kind: 'unchanged', attribute: 'manufacturer', factId: make.id }]);
    expect(
      planTechnicianConfirmation(
        aggregate,
        ids.equipmentId,
        stated({ manufacturer: 'acme' }),
        NONE,
      ),
    ).toEqual([{ kind: 'person', attribute: 'manufacturer', reason: 'CONFIRMED_FACT_DIFFERS' }]);
  });

  test("the producer's correction supersedes the confirmed fact its predecessor wrote", () => {
    const { aggregate, ids, make } = withMake('TECHNICIAN_CONFIRMED');
    expect(
      planTechnicianConfirmation(
        aggregate,
        ids.equipmentId,
        stated({ manufacturer: 'Acme Corrected' }),
        new Set([make.id]),
      ),
    ).toEqual([
      { kind: 'confirm', attribute: 'manufacturer', factId: make.id, value: 'Acme Corrected' },
    ]);
  });

  test('a technician-confirmed identifier compares the identifier value, not the fact value', () => {
    const { aggregate, equipmentId, factId } = withConfirmedSerial();
    expect(
      planTechnicianConfirmation(aggregate, equipmentId, stated({ serialNumber: 'SN-TC-1' }), NONE),
    ).toEqual([{ kind: 'unchanged', attribute: 'identifier.serial', factId }]);
    expect(
      planTechnicianConfirmation(aggregate, equipmentId, stated({ serialNumber: 'SN-TC-2' }), NONE),
    ).toEqual([
      { kind: 'person', attribute: 'identifier.serial', reason: 'CONFIRMED_FACT_DIFFERS' },
    ]);
    expect(
      planTechnicianConfirmation(
        aggregate,
        equipmentId,
        stated({ serialNumber: 'SN-TC-2' }),
        new Set([factId]),
      ),
    ).toEqual([{ kind: 'confirm', attribute: 'identifier.serial', factId, value: 'SN-TC-2' }]);
  });

  test('a human-reviewed fact is not in the list a technician supersedes: another value needs a person', () => {
    const { aggregate, ids } = withMake('HUMAN_REVIEWED');
    expect(
      planTechnicianConfirmation(
        aggregate,
        ids.equipmentId,
        stated({ manufacturer: 'Other' }),
        NONE,
      ),
    ).toEqual([{ kind: 'person', attribute: 'manufacturer', reason: 'CONFIRMED_FACT_DIFFERS' }]);
  });

  test('a disputed fact is ranked by what was asserted: a disputed report is confirmed, a disputed confirmation is not', () => {
    const reported = withMake('USER_PROVIDED', 'DISPUTED');
    expect(
      planTechnicianConfirmation(
        reported.aggregate,
        reported.ids.equipmentId,
        stated({ manufacturer: 'Acme' }),
        NONE,
      ),
    ).toEqual([
      { kind: 'confirm', attribute: 'manufacturer', factId: reported.make.id, value: 'Acme' },
    ]);
    const confirmed = withMake('TECHNICIAN_CONFIRMED', 'DISPUTED');
    expect(
      planTechnicianConfirmation(
        confirmed.aggregate,
        confirmed.ids.equipmentId,
        stated({ manufacturer: 'Other' }),
        NONE,
      ),
    ).toEqual([{ kind: 'person', attribute: 'manufacturer', reason: 'CONFIRMED_FACT_DIFFERS' }]);
  });

  test('a value Home cannot store needs a person, never an error naming it', () => {
    const { aggregate, ids } = fixture();
    const long = 'S'.repeat(129);
    const plan = planTechnicianConfirmation(
      aggregate,
      ids.equipmentId,
      stated({ manufacturer: '   ', serialNumber: long }),
      NONE,
    );
    expect(plan).toEqual([
      { kind: 'person', attribute: 'manufacturer', reason: 'VALUE_NOT_STORABLE' },
      { kind: 'person', attribute: 'identifier.serial', reason: 'VALUE_NOT_STORABLE' },
    ]);
    expect(JSON.stringify(plan)).not.toContain(long);
  });

  test('an equipment item of another property is a programming error, without its value', () => {
    const { aggregate } = fixture();
    expect(() =>
      planTechnicianConfirmation(aggregate, newId(), stated({ serialNumber: 'SN-SECRET' }), NONE),
    ).toThrow(/not an item of the property/);
  });

  // review MINOR-1: a correction must not leave its predecessor's value current by saying nothing
  test("a correction that leaves out a value its predecessor's chain holds needs a person; a first part's empty field is ignored", () => {
    const { aggregate, equipmentId, factId } = withConfirmedSerial();
    expect(
      planTechnicianConfirmation(
        aggregate,
        equipmentId,
        stated({ manufacturer: 'Acme' }),
        new Set([factId]),
      ),
    ).toEqual([
      { kind: 'create', attribute: 'manufacturer', value: 'Acme' },
      { kind: 'person', attribute: 'identifier.serial', reason: 'CORRECTION_IDENTIFIER_CLEARED' },
    ]);
    expect(
      planTechnicianConfirmation(aggregate, equipmentId, stated({ manufacturer: 'Acme' }), NONE),
    ).toEqual([{ kind: 'create', attribute: 'manufacturer', value: 'Acme' }]);
  });
});
