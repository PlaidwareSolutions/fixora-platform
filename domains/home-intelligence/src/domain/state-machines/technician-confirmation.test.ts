import { describe, expect, test } from 'vitest';

import type { PropertyAggregate } from '../aggregates/property.js';
import { MARKERS, fixture, newId, storedFact, withStored } from './operations.test-support.js';
import { freezeDeep } from './operation-support.js';
import {
  type CorrectionChain,
  MANUFACTURER_ATTRIBUTE,
  NO_CHAIN,
  TECHNICIAN_ATTRIBUTES,
  planTechnicianConfirmation,
} from './technician-confirmation.js';

/**
 * FIX-SVC-008 D-8 (OD-W7-22 option A): the supersession rule of a technician-confirmed equipment
 * fact, over the FIX-HOME-003 fixture (a tank water heater with a DOCUMENT_EXTRACTED model and a
 * USER_PROVIDED serial, both rank 0, and no make).
 */
const NONE = NO_CHAIN;
/** The work order and technician of the chain the confirmed fixtures were written by. */
const WORK_ORDER = newId();
const TECHNICIAN = newId();
/** A chain of this work order, by this technician, holding `ids` (review MAJOR-A). */
const chainOf = (ids: readonly string[], workOrderId = WORK_ORDER): CorrectionChain => ({
  factIds: new Set(ids),
  sourceReference: `work_order:${workOrderId}`,
  technicianUserId: TECHNICIAN,
});
/** A technician-confirmed fact as the chain's work order and technician recorded it. */
const byChain = <F extends { provenance: object }>(fact: F): F => ({
  ...fact,
  provenance: {
    ...fact.provenance,
    sourceReference: `work_order:${WORK_ORDER}`,
    createdBy: { type: 'user', id: TECHNICIAN },
  },
});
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
  const recorded = sourceType === 'TECHNICIAN_CONFIRMED' ? byChain(make) : make;
  return { aggregate: withStored(aggregate, [recorded]), ids, make: recorded };
}

/** The fixture whose current serial is a technician-confirmed one valued `SN-TC-1`. */
function withConfirmedSerial(): {
  aggregate: PropertyAggregate;
  equipmentId: string;
  factId: string;
} {
  const { aggregate, ids } = fixture();
  const confirmed = byChain(
    storedFact(ids.propertyId, {
      subject: { type: 'equipment', equipmentId: ids.equipmentId },
      attribute: 'identifier.serial',
      value: null,
      sourceType: 'TECHNICIAN_CONFIRMED',
      supersedesFactId: ids.serialFactId,
    }),
  );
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
        chainOf([make.id]),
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
        chainOf([factId]),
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
        chainOf([factId]),
      ),
    ).toEqual([
      { kind: 'create', attribute: 'manufacturer', value: 'Acme' },
      { kind: 'person', attribute: 'identifier.serial', reason: 'CORRECTION_IDENTIFIER_CLEARED' },
    ]);
    expect(
      planTechnicianConfirmation(aggregate, equipmentId, stated({ manufacturer: 'Acme' }), NONE),
    ).toEqual([{ kind: 'create', attribute: 'manufacturer', value: 'Acme' }]);
  });

  // review MAJOR-A: a fact the chain only found unchanged never lends the correction exception
  test("another job's technician confirmation or a human review held by the chain needs a person", () => {
    const tc = withMake('TECHNICIAN_CONFIRMED');
    // the same fact, but the chain is another work order's: it found the fact, it did not write it
    expect(
      planTechnicianConfirmation(
        tc.aggregate,
        tc.ids.equipmentId,
        stated({ manufacturer: 'Other' }),
        chainOf([tc.make.id], newId()),
      ),
    ).toEqual([{ kind: 'person', attribute: 'manufacturer', reason: 'CONFIRMED_FACT_DIFFERS' }]);
    const hr = withMake('HUMAN_REVIEWED');
    expect(
      planTechnicianConfirmation(
        hr.aggregate,
        hr.ids.equipmentId,
        stated({ manufacturer: 'Other' }),
        chainOf([hr.make.id]),
      ),
    ).toEqual([{ kind: 'person', attribute: 'manufacturer', reason: 'CONFIRMED_FACT_DIFFERS' }]);
    // nor does clearing a value the chain only found unchanged reach the cleared-value check
    expect(
      planTechnicianConfirmation(
        hr.aggregate,
        hr.ids.equipmentId,
        stated({}),
        chainOf([hr.make.id]),
      ),
    ).toEqual([]);
  });

  // lead ruling, third review pass (MINOR-1): fail closed on a disputed fact
  test("a disputed fact the chain wrote is never corrected without a person; the chain's undisputed fact is", () => {
    const disputed = withMake('TECHNICIAN_CONFIRMED', 'DISPUTED');
    expect(
      planTechnicianConfirmation(
        disputed.aggregate,
        disputed.ids.equipmentId,
        stated({ manufacturer: 'Acme Corrected' }),
        chainOf([disputed.make.id]),
      ),
    ).toEqual([{ kind: 'person', attribute: 'manufacturer', reason: 'CONFIRMED_FACT_DIFFERS' }]);
    const undisputed = withMake('TECHNICIAN_CONFIRMED');
    expect(
      planTechnicianConfirmation(
        undisputed.aggregate,
        undisputed.ids.equipmentId,
        stated({ manufacturer: 'Acme Corrected' }),
        chainOf([undisputed.make.id]),
      ),
    ).toEqual([
      {
        kind: 'confirm',
        attribute: 'manufacturer',
        factId: undisputed.make.id,
        value: 'Acme Corrected',
      },
    ]);
  });

  // third review pass NIT-1: the technician check
  test('a fact of this work order created by another user does not lend the exception', () => {
    const { aggregate, ids, make } = withMake('TECHNICIAN_CONFIRMED');
    const otherTechnician: CorrectionChain = { ...chainOf([make.id]), technicianUserId: newId() };
    expect(
      planTechnicianConfirmation(
        aggregate,
        ids.equipmentId,
        stated({ manufacturer: 'Acme Corrected' }),
        otherTechnician,
      ),
    ).toEqual([{ kind: 'person', attribute: 'manufacturer', reason: 'CONFIRMED_FACT_DIFFERS' }]);
  });
});
