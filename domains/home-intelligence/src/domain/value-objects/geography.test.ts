import { describe, expect, test } from 'vitest';

import {
  addressZipCode,
  isDisplayName,
  isIanaTimeZone,
  isZipCode,
  readZipCode,
} from './geography.js';

describe('FIX-HOME-006 geography values (D1, D14)', () => {
  test('a ZIP is five digits; a ZIP+4 reads as its ZIP; nothing else is a ZIP', () => {
    expect(isZipCode('77001')).toBe(true);
    for (const bad of ['7700', '770011', '7700a', ' 77001', '77001-1234', 77001, null]) {
      expect(isZipCode(bad), String(bad)).toBe(false);
    }
    expect(readZipCode('77001')).toBe('77001');
    expect(readZipCode('77001-1234')).toBe('77001');
    for (const bad of ['77001-12', '77001 1234', 'abcde', '', undefined, 77001]) {
      expect(readZipCode(bad), String(bad)).toBeUndefined();
    }
  });

  test('only a United States address has a ZIP for the market resolution (D2)', () => {
    expect(addressZipCode({ countryCode: 'US', postalCode: '77001-1234' })).toBe('77001');
    expect(addressZipCode({ countryCode: 'CA', postalCode: '77001' })).toBeUndefined();
    expect(addressZipCode(null)).toBeUndefined();
  });

  test("a time zone is valid only when the runtime's IANA list holds it (AC-11)", () => {
    const [first] = Intl.supportedValuesOf('timeZone');
    expect(isIanaTimeZone(first)).toBe(true);
    for (const bad of ['Mars/Olympus_Mons', 'not a zone', '', 'X'.repeat(65), 7, null]) {
      expect(isIanaTimeZone(bad), String(bad)).toBe(false);
    }
  });

  test('a display name is 1 to 120 printable characters, not blank', () => {
    expect(isDisplayName('Placeholder market (corridor to be named)')).toBe(true);
    for (const bad of ['', '   ', 'a'.repeat(121), 'line\nbreak', 3]) {
      expect(isDisplayName(bad), JSON.stringify(bad)).toBe(false);
    }
  });
});

// AC-02 (the source scan for the launch time zone) is scripts/market-time-zone-source.test.mjs, which
// runs under `pnpm test` outside the Turbo cache, so a change in any package is seen.
