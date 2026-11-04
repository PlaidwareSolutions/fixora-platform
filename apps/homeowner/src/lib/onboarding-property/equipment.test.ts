import { describe, expect, it } from 'vitest';

import {
  EQUIPMENT_CATEGORIES,
  SYSTEM_CATEGORIES,
  equipmentLabel,
  equipmentPayload,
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
