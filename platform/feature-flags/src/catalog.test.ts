import { describe, expect, test } from 'vitest';

import { createFlagCatalog } from './catalog.js';
import { defineFlag } from './definition.js';

const B = defineFlag({ key: 'B_FLOW', owner: 'FIX-PLAT-010', description: 'B.' });
const A = defineFlag({ key: 'A_FLOW', owner: 'FIX-PLAT-010', description: 'A.' });

describe('FIX-PLAT-010 createFlagCatalog (D-5: only flags declared in code)', () => {
  test('holds the declarations ordered by key and answers only for them', () => {
    const catalog = createFlagCatalog([B, A]);
    expect(catalog.flags.map((flag) => flag.key)).toEqual(['A_FLOW', 'B_FLOW']);
    expect(catalog.get('A_FLOW')).toBe(A);
    expect(catalog.has('B_FLOW')).toBe(true);
    expect(catalog.has('C_FLOW')).toBe(false);
    expect(catalog.get('C_FLOW')).toBeUndefined();
    expect(Object.isFrozen(catalog.flags)).toBe(true);
  });

  test('the empty catalog is valid: no flag can hold a state', () => {
    expect(createFlagCatalog([]).flags).toEqual([]);
  });

  test('refuses an entry defineFlag did not produce, and a key declared twice', () => {
    expect(() => createFlagCatalog([{ key: 'LOOKS_RIGHT', owner: 'x', description: 'y' }])).toThrow(
      TypeError,
    );
    expect(() => createFlagCatalog([A, A])).toThrow(/declared twice/);
    expect(() => createFlagCatalog('A_FLOW' as never)).toThrow(TypeError);
  });
});
