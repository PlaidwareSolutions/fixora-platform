import { describe, expect, test } from 'vitest';

import {
  INTERIM_AGREEMENT_VERSION,
  createServiceAreaTimeZoneReader,
  interimAgreementVersion,
} from './supply.js';

describe('the interim contractor-agreement version (OD-W3-01, founder round 16)', () => {
  test('production reads null: the agreement stays not available there', () => {
    expect(interimAgreementVersion('production')).toBeNull();
  });

  test('every non-production environment serves the interim label', () => {
    for (const env of ['development', 'staging'] as const) {
      expect(interimAgreementVersion(env)).toBe(INTERIM_AGREEMENT_VERSION);
    }
  });

  test('the label fits the version grammar the Supply application enforces', () => {
    expect(INTERIM_AGREEMENT_VERSION).toMatch(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);
  });
});

describe('the time zones of a technician service area (G-TECH-020-3)', () => {
  const region = (id: string, ...codes: string[]) => ({
    service_region_id: id,
    postal_codes: codes,
  });
  const MARKETS = [
    { time_zone: 'America/Chicago', service_regions: [region('houston', '77001'), region('katy')] },
    { time_zone: 'America/Chicago', service_regions: [region('dallas', '75201')] },
    { time_zone: 'America/Denver', service_regions: [region('el-paso', '79901')] },
  ];
  const readOf = async (serviceRegionIds: string[], postalCodes: string[] = []) => {
    const zones = await createServiceAreaTimeZoneReader({
      listMarkets: () => Promise.resolve({ markets: MARKETS }),
    })({ serviceRegionIds, postalCodes });
    return [zones.timeZone, zones.timeZones];
  };

  test('one zone: by region, by ZIP code, by both, and over two markets that share a zone', async () => {
    const chicago = ['America/Chicago', ['America/Chicago']];
    expect(await readOf(['houston'])).toEqual(chicago);
    expect(await readOf([], ['77001'])).toEqual(chicago);
    expect(await readOf(['katy'], ['77001'])).toEqual(chicago);
    expect(await readOf(['houston', 'dallas'], ['75201'])).toEqual(chicago);
  });

  test('a market in another zone states its own zone', async () => {
    expect(await readOf(['el-paso'], ['79901'])).toEqual(['America/Denver', ['America/Denver']]);
  });

  test('two zones: none is chosen and both are stated, also when a region and a ZIP code differ', async () => {
    const both = [null, ['America/Chicago', 'America/Denver']];
    expect(await readOf(['el-paso', 'houston'])).toEqual(both);
    expect(await readOf(['houston'], ['79901'])).toEqual(both);
  });

  test('an unknown place is never guessed from the known ones', async () => {
    expect(await readOf(['houston', 'gone'])).toEqual([null, ['America/Chicago']]);
    expect(await readOf(['houston'], ['99999'])).toEqual([null, ['America/Chicago']]);
    expect(await readOf(['gone'], ['99999'])).toEqual([null, []]);
  });

  test('no place: null, and Home Intelligence is not asked; a failed read rejects', async () => {
    const read = createServiceAreaTimeZoneReader({
      listMarkets: () => Promise.reject(new Error('home down')),
    });
    expect(await read({ serviceRegionIds: [], postalCodes: [] })).toEqual({
      timeZone: null,
      timeZones: [],
    });
    await expect(read({ serviceRegionIds: ['houston'], postalCodes: [] })).rejects.toThrow(
      'home down',
    );
  });
});
