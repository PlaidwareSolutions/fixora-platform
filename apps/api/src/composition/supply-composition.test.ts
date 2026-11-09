import { describe, expect, test } from 'vitest';

import { type SupplyCompositionDependencies, supplyApplicationOptions } from './supply.js';

/**
 * OD-W3-01 (the contractor agreement, counsel question A-1, is open): production composes NO active
 * agreement version, so every acceptance is refused and the agreement reads as not available. The
 * first non-null value must be a deliberate, reviewed change made by the requirement that adopts
 * counsel's wording; this test makes that change visible instead of silent.
 */
describe('the production Supply composition and the agreement version (OD-W3-01)', () => {
  test('composes no active agreement version', () => {
    const options = supplyApplicationOptions({} as unknown as SupplyCompositionDependencies);
    expect(options.agreementVersion).toBeTypeOf('function');
    expect(options.agreementVersion?.()).toBeNull();
  });
});
