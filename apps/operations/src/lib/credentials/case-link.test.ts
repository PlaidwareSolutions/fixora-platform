import { describe, expect, it } from 'vitest';

import { CASE_LINK } from './case-link';

describe('the case link seam (FIX-OPSW-007 Part 2, D-12)', () => {
  it('is unavailable until FIX-OPS-002: Part 2 changes this test with the feature', () => {
    expect(CASE_LINK).toEqual({ available: false, waitsFor: 'FIX-OPS-002' });
  });
});
