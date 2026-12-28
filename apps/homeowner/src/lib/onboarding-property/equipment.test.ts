import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  EQUIPMENT_CATEGORIES,
  EQUIPMENT_SYSTEM,
  SYSTEM_CATEGORIES,
  currentSystemCategory,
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
  /** The text of one exported function of the domain, comments out and white space single. */
  const ruleOf = (name: string): string => {
    const found = new RegExp(`^export function ${name}\\([\\s\\S]*?^\\}$`, 'm').exec(
      domain('state-machines/operation-support.ts'),
    );
    if (found === null) throw new Error(`${name} not found`);
    return found[0]
      .replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')
      .replace(/\s+/g, ' ')
      .trim();
  };

  it('is exactly the server list (a change there fails here)', () => {
    const source = domain('value-objects/categories.ts');
    const list =
      /export const EQUIPMENT_CATEGORIES\b[^=]*= Object\.freeze\(\[([\s\S]*?)\n\]\);/.exec(
        source,
      )?.[1];
    if (list === undefined) throw new Error('EQUIPMENT_CATEGORIES not found');
    const entries = [...list.matchAll(/\bentry\(\s*'([a-z0-9_]+)',\s*'([a-z0-9_]+)',?\s*\)/g)].map(
      (match) => [match[1], match[2]],
    );
    // nothing in the list is left unread: every call is parsed, and only parsed calls are in it
    expect(entries).toHaveLength((source.match(/\bentry\(/g) ?? []).length);
    expect(
      list
        .replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')
        .replace(/\bentry\(\s*'[a-z0-9_]+',\s*'[a-z0-9_]+',?\s*\)/g, '')
        .replace(/[\s,]/g, ''),
    ).toBe('');
    expect(Object.entries(EQUIPMENT_SYSTEM)).toEqual(entries);
  });

  it('follows the whole server rule: one exception, and the current category of the system', () => {
    expect(ruleOf('assertEquipmentCategoryFits')).toBe(
      'export function assertEquipmentCategoryFits( aggregate: PropertyAggregate, systemId: string, equipmentCategory: string, ): void { ' +
        "if (equipmentCategory === 'other') return; " +
        'const entry = EQUIPMENT_CATEGORIES.find((item) => item.key === equipmentCategory); ' +
        'if (entry?.systemCategory !== systemCategoryOf(aggregate, systemId)) { ' +
        'throw new AppError(HOME_EQUIPMENT_CATEGORY_MISMATCH); } }',
    );
    expect(ruleOf('systemCategoryOf')).toBe(
      'export function systemCategoryOf(aggregate: PropertyAggregate, systemId: string): string { ' +
        'const system = aggregate.systems.find((item) => item.id === systemId); ' +
        'if (system === undefined) throw new AppError(HOME_SUBJECT_NOT_FOUND); ' +
        "const fact = currentFact(aggregate, { type: 'system', systemId }, CATEGORY_ATTRIBUTE); " +
        "return typeof fact?.value === 'string' ? fact.value : system.categoryKey; }",
    );
  });

  it('reads the category of a system from its current fact, else as first recorded', () => {
    type Twin = Parameters<typeof currentSystemCategory>[0];
    const fact = (over: object) =>
      ({
        attribute: 'category',
        value: 'electrical',
        status: 'REPORTED',
        subject: { type: 'system', system_id: 's1', equipment_id: null },
        ...over,
      }) as Twin['facts'][number];
    const of = (...facts: Twin['facts'][number][]) =>
      currentSystemCategory(
        {
          systems: [
            { system_id: 's1', category_key: 'plumbing', created_at: '2026-01-01T00:00:00Z' },
          ],
          facts,
        },
        's1',
      );
    expect(of()).toBe('plumbing');
    expect(of(fact({}))).toBe('electrical');
    expect(of(fact({ status: 'DISPUTED' }))).toBe('electrical');
    expect(of(fact({ status: 'SUPERSEDED' }))).toBe('plumbing');
    expect(of(fact({ value: null }))).toBe('plumbing');
    expect(of(fact({ attribute: 'note' }))).toBe('plumbing');
    for (const subject of [
      { type: 'system', system_id: 's2', equipment_id: null },
      { type: 'equipment', system_id: null, equipment_id: 's1' },
    ])
      expect(of(fact({ subject }))).toBe('plumbing');
    expect(currentSystemCategory({ systems: [], facts: [] }, 's1')).toBe('');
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
