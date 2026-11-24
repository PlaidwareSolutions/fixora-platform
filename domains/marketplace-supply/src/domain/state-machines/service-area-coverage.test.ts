import { describe, expect, test } from 'vitest';

import { coverageOfArea } from './service-area-coverage.js';

const TRADE = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const REGION = '33333333-3333-4333-8333-333333333333';
const area = { tradeId: TRADE, serviceRegionId: REGION, postalCode: '77406' };

describe('coverageOfArea (FIX-FUL-009 review M3: Supply owns the coverage rule)', () => {
  test('the exact ZIP of a zone for this trade or every trade is a full answer', () => {
    expect(
      coverageOfArea([{ tradeId: null, serviceRegionId: null, postalCode: '77406' }], area),
    ).toBe('POSTAL_CODE');
    expect(
      coverageOfArea([{ tradeId: TRADE, serviceRegionId: null, postalCode: '77406' }], area),
    ).toBe('POSTAL_CODE');
  });

  test('a region match is named for the caller to confirm; the ZIP wins when both match', () => {
    expect(
      coverageOfArea([{ tradeId: null, serviceRegionId: REGION, postalCode: null }], area),
    ).toBe('SERVICE_REGION');
    expect(
      coverageOfArea(
        [
          { tradeId: null, serviceRegionId: REGION, postalCode: null },
          { tradeId: null, serviceRegionId: null, postalCode: '77406' },
        ],
        area,
      ),
    ).toBe('POSTAL_CODE');
  });

  test('another trade, another ZIP, another region and no zone are not covered', () => {
    expect(
      coverageOfArea([{ tradeId: OTHER, serviceRegionId: REGION, postalCode: '77406' }], area),
    ).toBe('NONE');
    expect(
      coverageOfArea([{ tradeId: null, serviceRegionId: OTHER, postalCode: '10001' }], area),
    ).toBe('NONE');
    expect(coverageOfArea([], area)).toBe('NONE');
    expect(
      coverageOfArea([{ tradeId: null, serviceRegionId: REGION, postalCode: null }], {
        tradeId: TRADE,
        serviceRegionId: null,
        postalCode: null,
      }),
    ).toBe('NONE');
  });
});
