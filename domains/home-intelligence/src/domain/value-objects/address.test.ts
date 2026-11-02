import { describe, expect, test } from 'vitest';

import { type AddressValue, addressViolation, toAddressValue } from './address.js';

const valid: AddressValue = {
  line1: '100 Example Street',
  line2: null,
  city: 'Houston',
  regionCode: 'TX',
  postalCode: '77001',
  countryCode: 'US',
};

describe('FIX-HOME-001 D3: the address value type', () => {
  test('a valid address passes and is stored frozen; a missing line2 becomes null', () => {
    expect(addressViolation(valid)).toBeUndefined();
    const withoutLine2: Record<string, unknown> = { ...valid };
    delete withoutLine2.line2;
    const stored = toAddressValue(withoutLine2, 'test');
    expect(stored).toEqual(valid);
    expect(Object.isFrozen(stored)).toBe(true);
    expect(addressViolation({ ...valid, line2: 'Unit 4' })).toBeUndefined();
  });

  test('required fields: line1, city, region, postal and country codes', () => {
    for (const field of ['line1', 'city', 'regionCode', 'postalCode', 'countryCode'] as const) {
      const rest: Record<string, unknown> = { ...valid };
      // eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- the field under test
      delete rest[field];
      expect(addressViolation(rest)).toBe(field);
    }
    expect(addressViolation(null)).toBe('address');
    expect(addressViolation('100 Example Street')).toBe('address');
  });

  test('lines and city: 1 to 200 characters, not blank, no control character', () => {
    expect(addressViolation({ ...valid, line1: '' })).toBe('line1');
    expect(addressViolation({ ...valid, line1: '   ' })).toBe('line1');
    expect(addressViolation({ ...valid, line1: 'a'.repeat(201) })).toBe('line1');
    expect(addressViolation({ ...valid, line1: 'a'.repeat(200) })).toBeUndefined();
    expect(addressViolation({ ...valid, line2: 'tab\there' })).toBe('line2');
    expect(addressViolation({ ...valid, city: 'new\nline' })).toBe('city');
  });

  test('lines and city are well-formed UTF-16: a lone surrogate is refused, a surrogate pair is kept', () => {
    expect(addressViolation({ ...valid, line2: 'Unit \u{1F3E0}' })).toBeUndefined();
    expect(addressViolation({ ...valid, line1: '100 Example \uD800Street' })).toBe('line1');
    expect(addressViolation({ ...valid, line2: 'Unit \uDC00' })).toBe('line2');
    expect(addressViolation({ ...valid, city: 'Houston\uDBFF' })).toBe('city');
  });

  test('US postal codes: ZIP and ZIP+4 only', () => {
    expect(addressViolation({ ...valid, postalCode: '77001-1234' })).toBeUndefined();
    for (const bad of ['7700', '770011', '77001-12', 'ABCDE', '77001 1234']) {
      expect(addressViolation({ ...valid, postalCode: bad })).toBe('postalCode');
    }
  });

  test('other countries: 1 to 16 letters, digits, spaces and hyphens; no country is refused', () => {
    expect(
      addressViolation({ ...valid, countryCode: 'CA', regionCode: 'ON', postalCode: 'K1A 0B1' }),
    ).toBeUndefined();
    expect(
      addressViolation({ ...valid, countryCode: 'GB', regionCode: 'LND', postalCode: 'SW1A 1AA' }),
    ).toBeUndefined();
    expect(addressViolation({ ...valid, countryCode: 'CA', postalCode: 'K1A_0B1' })).toBe(
      'postalCode',
    );
    expect(addressViolation({ ...valid, countryCode: 'CA', postalCode: 'x'.repeat(17) })).toBe(
      'postalCode',
    );
  });

  test('country is ISO 3166-1 alpha-2 and region an ISO 3166-2 suffix, upper case', () => {
    for (const bad of ['us', 'USA', 'U', '']) {
      expect(addressViolation({ ...valid, countryCode: bad })).toBe('countryCode');
    }
    for (const bad of ['tx', 'TEXA', '', 'T-X']) {
      expect(addressViolation({ ...valid, regionCode: bad })).toBe('regionCode');
    }
  });

  test('a violation names the field, never the value', () => {
    const secret = '999 Secret Lane';
    expect(() => toAddressValue({ ...valid, line1: `${secret}\n` }, 'op')).toThrow(TypeError);
    try {
      toAddressValue({ ...valid, line1: `${secret}\n` }, 'op');
    } catch (error) {
      expect(String(error)).toContain('address.line1');
      expect(String(error)).not.toContain(secret);
    }
  });
});
