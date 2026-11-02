import { describe, expect, test } from 'vitest';

import {
  CATEGORY_KEY,
  EQUIPMENT_CATEGORIES,
  SYSTEM_CATEGORIES,
  isEquipmentCategory,
  isSystemCategory,
} from './categories.js';

describe('FIX-HOME-001 D4: category keys', () => {
  test('both lists are frozen, unique and follow the key grammar of the category tables', () => {
    expect(Object.isFrozen(SYSTEM_CATEGORIES)).toBe(true);
    expect(Object.isFrozen(EQUIPMENT_CATEGORIES)).toBe(true);
    for (const item of EQUIPMENT_CATEGORIES) expect(Object.isFrozen(item)).toBe(true);
    expect(new Set(SYSTEM_CATEGORIES).size).toBe(SYSTEM_CATEGORIES.length);
    const keys = EQUIPMENT_CATEGORIES.map((item) => item.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const key of [...SYSTEM_CATEGORIES, ...keys]) {
      expect(key).toMatch(CATEGORY_KEY);
      expect(key.length).toBeLessThanOrEqual(64);
    }
  });

  test('every system category but roofing has an equipment category; roofing has none', () => {
    for (const system of SYSTEM_CATEGORIES) {
      if (system === 'roofing') continue; // no equipment category is defined for roofing (D4)
      expect(EQUIPMENT_CATEGORIES.some((item) => item.systemCategory === system)).toBe(true);
    }
    expect(EQUIPMENT_CATEGORIES.filter((item) => item.systemCategory === 'roofing')).toEqual([]);
    expect(SYSTEM_CATEGORIES).toHaveLength(7);
    expect(EQUIPMENT_CATEGORIES).toHaveLength(24);
  });

  test('the guards accept exactly the listed keys', () => {
    expect(isSystemCategory('heating_cooling')).toBe(true);
    expect(isSystemCategory('furnace')).toBe(false);
    expect(isSystemCategory(undefined)).toBe(false);
    expect(isEquipmentCategory('furnace')).toBe(true);
    expect(isEquipmentCategory('heating_cooling')).toBe(false);
    expect(isEquipmentCategory(42)).toBe(false);
  });
});
