import { describe, expect, test } from 'vitest';

import {
  type QueryRuntime,
  getServiceAddressForTechnician,
  listEquipmentForTechnician,
} from './property-queries.js';

/**
 * FIX-SVC-008 D-11, G-SVC-008-1 decided 2026-11-29 (founder round 31, option A): the technician's
 * equipment list carries every item's id and category key and the systems' category keys, nothing
 * else. Without a database: a fake runtime hands the query one aggregate whose equipment has a
 * model and a serial, and the answer must hold neither.
 */

const PROPERTY = '3f1c2d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f';
const SYSTEM = '3c4d5e6f-7081-4a92-a3b4-000000009301';
const FURNACE = '3c4d5e6f-7081-4a92-a3b4-000000009201';
const COIL = '3c4d5e6f-7081-4a92-a3b4-000000009202';
const AT = new Date('2026-11-29T12:00:00.000Z');

function runtimeOf(status: string, address: unknown = { line1: 'ADDRESS-NEEDLE' }): QueryRuntime {
  const item = (id: string, categoryKey: string) => ({
    id,
    propertyId: PROPERTY,
    systemId: SYSTEM,
    categoryKey,
    createdAt: AT,
    updatedAt: AT,
  });
  const aggregate = {
    property: { id: PROPERTY, status },
    address,
    systems: [{ id: SYSTEM, propertyId: PROPERTY, categoryKey: 'heating_cooling' }],
    equipment: [item(FURNACE, 'furnace'), item(COIL, 'heat_pump')],
    identifiers: [
      { factId: 'f1', equipmentId: FURNACE, identifierType: 'serial', value: 'SERIAL-NEEDLE' },
      { factId: 'f2', equipmentId: FURNACE, identifierType: 'model', value: 'MODEL-NEEDLE' },
    ],
    facts: [{ id: 'f1', createdBy: 'ACTOR-NEEDLE', sourceType: 'TECHNICIAN_CONFIRMED' }],
    disputes: [],
  };
  return {
    database: { transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn({}) },
    repository: { loadProperty: () => Promise.resolve(aggregate) },
    geography: { readPropertyGeography: () => Promise.resolve(new Map()) },
  } as unknown as QueryRuntime;
}

describe('FIX-SVC-008 D-11: ListEquipmentForTechnician (G-SVC-008-1 option A)', () => {
  test('every item by id and category key, the systems by category key, and nothing else', async () => {
    const got = await listEquipmentForTechnician(runtimeOf('ACTIVE'), PROPERTY);
    expect(got).toEqual({
      equipment: [
        { equipment_id: FURNACE, category_key: 'furnace' },
        { equipment_id: COIL, category_key: 'heat_pump' },
      ],
      systems: [{ category_key: 'heating_cooling' }],
    });
    expect(Object.keys(got).sort()).toEqual(['equipment', 'systems']);
    for (const entry of got.equipment) {
      expect(Object.keys(entry).sort()).toEqual(['category_key', 'equipment_id']);
    }
    for (const entry of got.systems) expect(Object.keys(entry)).toEqual(['category_key']);
    const text = JSON.stringify(got);
    for (const needle of [
      PROPERTY,
      SYSTEM,
      'SERIAL-NEEDLE',
      'MODEL-NEEDLE',
      'ACTOR-NEEDLE',
      'ADDRESS-NEEDLE',
      'TECHNICIAN_CONFIRMED',
    ]) {
      expect(text, needle).not.toContain(needle);
    }
  });

  test('an archived property is HOME_PROPERTY_NOT_FOUND', async () => {
    await expect(listEquipmentForTechnician(runtimeOf('ARCHIVED'), PROPERTY)).rejects.toMatchObject(
      { code: 'HOME_PROPERTY_NOT_FOUND' },
    );
  });
});

describe('OD-W4-09: GetServiceAddressForTechnician', () => {
  const US = {
    line1: '1 Example Street',
    line2: null,
    city: 'Sampletown',
    regionCode: 'TX',
    postalCode: '77001',
    countryCode: 'US',
  };

  test('the address as one line and nothing else of the home; the country only outside the United States', async () => {
    const lineOf = (address: unknown) =>
      getServiceAddressForTechnician(runtimeOf('ACTIVE', address), PROPERTY);
    expect(await lineOf(US)).toEqual({ address: '1 Example Street, Sampletown, TX 77001' });
    expect(await lineOf({ ...US, line2: 'Unit 2' })).toEqual({
      address: '1 Example Street, Unit 2, Sampletown, TX 77001',
    });
    expect(
      await lineOf({ ...US, regionCode: 'ON', postalCode: 'K1A 0B1', countryCode: 'CA' }),
    ).toEqual({ address: '1 Example Street, Sampletown, ON K1A 0B1, CA' });
    expect(await lineOf(null)).toEqual({ address: null });
  });

  test('an archived property is HOME_PROPERTY_NOT_FOUND', async () => {
    await expect(
      getServiceAddressForTechnician(runtimeOf('ARCHIVED', US), PROPERTY),
    ).rejects.toMatchObject({ code: 'HOME_PROPERTY_NOT_FOUND' });
  });
});
