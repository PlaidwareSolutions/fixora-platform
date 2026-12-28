import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  EQUIPMENT_CATEGORIES,
  EQUIPMENT_SYSTEM,
  SYSTEM_CATEGORIES,
  equipmentFor,
  equipmentLabel,
  equipmentPayload,
  fittingEquipment,
  identifierError,
  identifierPayload,
  systemLabel,
  systemPayload,
} from './equipment';

describe('the equipment step (AC-07)', () => {
  it('labels every contract category, and an unknown one as Other', () => {
    expect(SYSTEM_CATEGORIES).toHaveLength(7);
    expect(EQUIPMENT_CATEGORIES).toHaveLength(24);
    expect(systemLabel('roofing')).toBe('Roofing');
    expect(equipmentLabel('furnace')).toBe('Furnace');
    expect(systemLabel('not_a_category')).toBe('Other');
    expect(equipmentLabel('not_a_category')).toBe('Other');
  });

  it('sends exactly the contract fields, with no brand, age or provenance', () => {
    expect(Object.keys(systemPayload(3, 'plumbing')).sort()).toEqual([
      'category_key',
      'expected_version',
    ]);
    expect(Object.keys(equipmentPayload(3, 's', 'furnace')).sort()).toEqual([
      'category_key',
      'expected_version',
      'system_id',
    ]);
    expect(Object.keys(identifierPayload(3, 'model', ' ab ')).sort()).toEqual([
      'expected_version',
      'identifier_type',
      'value',
    ]);
    expect(identifierPayload(3, 'serial', ' ab ').value).toBe('ab');
  });

  it('validates identifiers like the contract and treats blank as skipped', () => {
    expect(identifierError('')).toBeUndefined();
    expect(identifierError('  ')).toBeUndefined();
    expect(identifierError('AB-123')).toBeUndefined();
    expect(identifierError('x'.repeat(129))).toBeDefined();
    expect(identifierError('a\u0007b')).toBeDefined();
  });
});

/**
 * The domain's own sources, read as TEXT (nothing is imported across the boundary): the copy that
 * decides what the form offers must be the server's list, and its rule must still let `other` fit.
 */
const domain = (path: string): string =>
  readFileSync(
    resolve(import.meta.dirname, '../../../../../domains/home-intelligence/src/domain', path),
    'utf8',
  );

describe('the equipment that fits a system', () => {
  it('is exactly the server list (a change there fails here)', () => {
    const entries = [
      ...domain('value-objects/categories.ts').matchAll(
        /^ {2}entry\('([a-z_]+)', '([a-z_]+)'\),$/gm,
      ),
    ].map((match) => [match[1], match[2]]);
    expect(entries).toHaveLength(24);
    expect(Object.entries(EQUIPMENT_SYSTEM)).toEqual(entries);
    expect(domain('state-machines/operation-support.ts')).toContain(
      "if (equipmentCategory === 'other') return;",
    );
  });

  it('offers only what fits, and never nothing', () => {
    expect(equipmentFor('electrical')).toEqual(['electrical_panel', 'generator', 'other']);
    expect(equipmentFor('roofing')).toEqual(['other']);
    expect(equipmentFor('other')).toEqual(['other']);
    expect(equipmentFor('not_a_category')).toEqual(['other']);
    for (const system of SYSTEM_CATEGORIES)
      for (const key of equipmentFor(system))
        expect(key === 'other' || EQUIPMENT_SYSTEM[key] === system).toBe(true);
  });

  it('keeps the choice while it fits and picks the first that does otherwise', () => {
    expect(fittingEquipment('heating_cooling', 'thermostat')).toBe('thermostat');
    expect(fittingEquipment('electrical', 'furnace')).toBe('electrical_panel');
    expect(fittingEquipment('roofing', 'furnace')).toBe('other');
    expect(fittingEquipment('plumbing', 'other')).toBe('other');
  });
});
