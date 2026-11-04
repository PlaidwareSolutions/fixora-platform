import type { ServiceabilityResponse } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { zoneOutcome, zoneReportState } from './zone';

const base: ServiceabilityResponse = {
  postal_code: '12345',
  result: 'serviceable',
  serviceable: true,
  waitlist_offered: false,
  market: null,
  service_region: null,
};

describe('the zone result (AC-02, AC-06)', () => {
  it('is in area only when result and serviceable agree', () => {
    expect(zoneOutcome(base)).toBe('in_area');
    expect(zoneOutcome({ ...base, serviceable: false })).toBe('unknown');
  });

  it('is out of area only from the server result', () => {
    expect(zoneOutcome({ ...base, result: 'out_of_area', serviceable: false })).toBe('out_of_area');
    expect(zoneOutcome({ ...base, result: 'out_of_area', serviceable: true })).toBe('unknown');
  });

  it('is unknown with no answer, and an unknown shows neither outcome', () => {
    expect(zoneOutcome(undefined)).toBe('unknown');
    expect(zoneReportState('unknown')).toBeUndefined();
    expect(zoneReportState('in_area')).toBe('in_area');
  });
});
