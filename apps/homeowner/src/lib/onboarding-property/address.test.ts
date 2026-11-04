import { describe, expect, it } from 'vitest';

import {
  COUNTRY_CODE,
  EMPTY_ADDRESS,
  buildAddressPayload,
  isComplete,
  payloadKey,
  validateAddress,
  zipForCheck,
} from './address';

const good = { line1: ' 1 Test Way ', line2: '', city: 'Testville', region: 'xx', postal: '12345' };

describe('the address rules', () => {
  it('requires every field but the unit', () => {
    expect(Object.keys(validateAddress(EMPTY_ADDRESS)).sort()).toEqual([
      'city',
      'line1',
      'postal',
      'region',
    ]);
    expect(isComplete(good)).toBe(true);
  });

  it.each(['1234', '123456', 'abcde', '12345-12', '1234 5'])('refuses the ZIP %j', (postal) => {
    expect(validateAddress({ ...good, postal }).postal).toBeDefined();
  });

  it.each(['12345', '12345-6789'])(
    'accepts the ZIP %j and checks its first five digits',
    (postal) => {
      expect(validateAddress({ ...good, postal }).postal).toBeUndefined();
      expect(zipForCheck({ ...good, postal })).toBe('12345');
    },
  );

  it('refuses a state that is not two letters and over-long text', () => {
    expect(validateAddress({ ...good, region: 'Texas' }).region).toBeDefined();
    expect(validateAddress({ ...good, line1: 'x'.repeat(201) }).line1).toBeDefined();
  });

  it('builds exactly the contract fields, with the country as its only geography literal (AC-05, AC-07)', () => {
    const payload = buildAddressPayload(good);
    expect(Object.keys(payload).sort()).toEqual([
      'city',
      'country_code',
      'line1',
      'line2',
      'postal_code',
      'region_code',
    ]);
    expect(payload).toMatchObject({ line1: '1 Test Way', line2: null, region_code: 'XX' });
    expect(payload.country_code).toBe(COUNTRY_CODE);
    expect(COUNTRY_CODE).toBe('US');
  });

  it('keys a submission by its content', () => {
    expect(payloadKey('h', good)).toBe(payloadKey('h', { ...good }));
    expect(payloadKey('h', good)).not.toBe(payloadKey('h', { ...good, postal: '12346' }));
    expect(payloadKey('h', good)).not.toBe(payloadKey('g', good));
    expect(payloadKey('h', null)).not.toBe(payloadKey('h', good));
  });
});
