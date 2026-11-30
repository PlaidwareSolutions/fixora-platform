import type { ServiceZoneOptionsResponse } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import {
  MAX_ZONES,
  type Zone,
  addZone,
  coverageOf,
  removeZone,
  sameZones,
  zoneKey,
} from './service-zones';

// fixtures only: the app itself holds no ZIP list (source-scan.test.ts)
const OPEN = '11111111-1111-4111-8111-111111111111';
const CLOSED = '22222222-2222-4222-8222-222222222222';
const TRADE = '33333333-3333-4333-8333-333333333333';
const options: ServiceZoneOptionsResponse = {
  regions: [
    { id: OPEN, display_name: 'Open fixture', status: 'OPEN', postal_codes: ['55501', '55502'] },
    { id: CLOSED, display_name: 'Closed fixture', status: 'CLOSED', postal_codes: ['55503'] },
  ],
  trades: [{ id: TRADE, trade_code: 'FIXTURE_TRADE' }],
  held_retired_trades: [],
};
const zone = (overrides: Partial<Zone> = {}): Zone => ({
  trade_id: null,
  service_region_id: OPEN,
  postal_code: null,
  ...overrides,
});

describe('coverage of a zone against the data the server reported', () => {
  it('covers a ZIP the region lists and a whole open region', () => {
    expect(coverageOf(zone({ postal_code: '55501' }), options.regions)).toBe('covered');
    expect(coverageOf(zone(), options.regions)).toBe('covered');
    expect(
      coverageOf(zone({ service_region_id: null, postal_code: '55502' }), options.regions),
    ).toBe('covered');
  });

  it('shows a ZIP no region lists, an unknown region and a ZIP of another region as outside coverage', () => {
    expect(coverageOf(zone({ postal_code: '99999' }), options.regions)).toBe('outside');
    expect(
      coverageOf(zone({ service_region_id: TRADE, postal_code: '55501' }), options.regions),
    ).toBe('outside');
    expect(
      coverageOf(zone({ service_region_id: OPEN, postal_code: '55503' }), options.regions),
    ).toBe('outside');
    expect(
      coverageOf(zone({ service_region_id: null, postal_code: '99999' }), options.regions),
    ).toBe('outside');
  });

  it('marks a region that is not open yet as such, not as covered', () => {
    expect(coverageOf(zone({ service_region_id: CLOSED }), options.regions)).toBe('closed');
    expect(
      coverageOf(zone({ service_region_id: CLOSED, postal_code: '55503' }), options.regions),
    ).toBe('closed');
  });

  it('with no regions at all, nothing is covered', () => {
    expect(coverageOf(zone({ postal_code: '55501' }), [])).toBe('outside');
  });
});

describe('adding and removing zones', () => {
  it('adds a region, a ZIP of that region and a listed trade as one zone naming both', () => {
    const added = addZone([], { regionId: OPEN, postalCode: '55501', tradeId: TRADE }, options);
    expect(added).toEqual({
      ok: true,
      zones: [{ trade_id: TRADE, service_region_id: OPEN, postal_code: '55501' }],
    });
    const whole = addZone([], { regionId: OPEN, postalCode: '', tradeId: '' }, options);
    expect(whole).toEqual({
      ok: true,
      zones: [{ trade_id: null, service_region_id: OPEN, postal_code: null }],
    });
  });

  it('refuses a choice the data does not offer', () => {
    expect(addZone([], { regionId: '', postalCode: '', tradeId: '' }, options)).toEqual({
      ok: false,
      problem: 'region',
    });
    expect(addZone([], { regionId: OPEN, postalCode: '55503', tradeId: '' }, options)).toEqual({
      ok: false,
      problem: 'zip',
    });
    expect(addZone([], { regionId: OPEN, postalCode: '', tradeId: CLOSED }, options)).toEqual({
      ok: false,
      problem: 'trade',
    });
  });

  it("refuses a trade when the trade list is empty (the list is the founder's)", () => {
    expect(
      addZone([], { regionId: OPEN, postalCode: '', tradeId: TRADE }, { ...options, trades: [] }),
    ).toEqual({ ok: false, problem: 'trade' });
  });

  it('refuses a duplicate and a set past the limit', () => {
    const first = addZone([], { regionId: OPEN, postalCode: '55501', tradeId: '' }, options);
    if (!first.ok) throw new Error('setup');
    expect(
      addZone(first.zones, { regionId: OPEN, postalCode: '55501', tradeId: '' }, options),
    ).toEqual({
      ok: false,
      problem: 'duplicate',
    });
    const full = Array.from({ length: MAX_ZONES }, (_, index) =>
      zone({ postal_code: String(10000 + index) }),
    );
    expect(addZone(full, { regionId: OPEN, postalCode: '55502', tradeId: '' }, options)).toEqual({
      ok: false,
      problem: 'limit',
    });
  });

  it('removes by key and compares sets without regard to order', () => {
    const a = zone({ postal_code: '55501' });
    const b = zone({ postal_code: '55502' });
    expect(removeZone([a, b], zoneKey(a))).toEqual([b]);
    expect(sameZones([a, b], [b, a])).toBe(true);
    expect(sameZones([a], [a, b])).toBe(false);
    expect(sameZones([a], [b])).toBe(false);
  });
});
