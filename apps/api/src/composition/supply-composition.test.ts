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

/**
 * OD-SUP-002-01 (FIX-VS-003): the credential document limits and the object store reach the Supply
 * application when the deployment sets them; with neither, a document upload request keeps failing
 * closed (SUPPLY_EVIDENCE_LIMITS_NOT_SET, SUPPLY_STORAGE_UNAVAILABLE).
 */
describe('the production Supply composition and the credential document limits (OD-SUP-002-01)', () => {
  test('composes no limits and no store by default', () => {
    const options = supplyApplicationOptions({} as unknown as SupplyCompositionDependencies);
    expect(options.evidenceLimits).toBeNull();
    expect(options.objectStore).toBeUndefined();
  });

  test('passes the limits and the store through when the deployment sets them', () => {
    const evidenceLimits = Object.freeze({
      allowedContentTypes: ['application/pdf'],
      maxSizeBytes: 1024,
    });
    const objectStore = { bucket: 'bucket' };
    const options = supplyApplicationOptions({
      evidenceLimits,
      objectStore,
    } as unknown as SupplyCompositionDependencies);
    expect(options.evidenceLimits).toBe(evidenceLimits);
    expect(options.objectStore).toBe(objectStore);
  });
});
