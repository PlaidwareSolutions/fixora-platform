import { describe, expect, it } from 'vitest';

import { DISPATCH_CASE_LINK } from './case-link';

describe('the dispatch case link seam (FIX-OPSW-006 Part 2, D-11)', () => {
  it('is unavailable until FIX-OPS-002: Part 2 changes this test with the feature', () => {
    expect(DISPATCH_CASE_LINK).toEqual({ available: false, waitsFor: 'FIX-OPS-002' });
  });
});
