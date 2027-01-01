import { describe, expect, test } from 'vitest';

import { readSupportContact } from './support-contact.js';

const EXAMPLE = {
  phone: '+15125550142',
  email: 'support@fixora.example',
  hours: 'Monday to Friday, 8 am to 6 pm',
  placeholder: true,
};
const fieldsOf = (change: object) => {
  const reading = readSupportContact({ ...EXAMPLE, ...change });
  return reading.ok ? [] : reading.fields;
};

describe('the support contact', () => {
  test('the example is accepted as it is', () => {
    expect(readSupportContact(EXAMPLE)).toEqual({ ok: true, value: EXAMPLE });
  });

  test.each([
    ['5125550142'],
    ['+1512555014'],
    ['+151255501422'],
    ['+11125550142'],
    ['+445125550142'],
    ['+15125550142;ext=1'],
    ['+15125550142\n'],
    [' +15125550142'],
    [15125550142],
    [undefined],
  ])('phone %j is refused', (phone) => {
    expect(fieldsOf({ phone })).toEqual(['phone']);
  });

  test.each([
    ['support'],
    ['support@fixora'],
    ['Support@fixora.example'],
    ['support@fixora.example?subject=x'],
    ['support@fixora.example,other@fixora.example'],
    ['support@fixora.example\nbcc:x@y.example'],
    ['"a b"@fixora.example'],
    ['a%0a@fixora.example'],
    ['support@-fixora.example'],
    [`${'a'.repeat(250)}@fixora.example`],
    [null],
  ])('email %j is refused', (email) => {
    expect(fieldsOf({ email })).toEqual(['email']);
  });

  test.each([
    [''],
    ['  '],
    ['9'],
    ['9 to 5\nand Saturday'],
    ['See https://fixora.example'],
    ['<b>always</b>'],
    ['a'.repeat(81)],
    [7],
  ])('hours %j are refused', (hours) => {
    expect(fieldsOf({ hours })).toEqual(['hours']);
  });

  test('hours of the longest length are accepted', () => {
    expect(fieldsOf({ hours: 'a'.repeat(80) })).toEqual([]);
  });

  test('an example is one nobody can ring or write to', () => {
    expect(fieldsOf({ phone: '+19992345678' })).toEqual(['phone']);
    expect(fieldsOf({ phone: '+15125550200' })).toEqual(['phone']);
    expect(fieldsOf({ email: 'support@fixora.zz' })).toEqual(['email']);
    expect(fieldsOf({ email: 'support@myexample.com' })).toEqual(['email']);
    for (const email of ['support@example.com', 'a@b.example.org', 'a@b.test', 'a@b.invalid'])
      expect(fieldsOf({ email }), email).toEqual([]);
  });

  test('a value that is not marked must not be an example', () => {
    expect(fieldsOf({ placeholder: false })).toEqual(['email', 'phone']);
    expect(
      fieldsOf({ placeholder: false, phone: '+19992345678', email: 'help@fixora.zz' }),
    ).toEqual([]);
  });

  test('only an example says "(Placeholder)" in its hours', () => {
    const real = { placeholder: false, phone: '+19992345678', email: 'help@fixora.zz' };
    for (const hours of ['9 am to 5 pm (Placeholder)', 'placeholder']) {
      expect(fieldsOf({ ...real, hours }), hours).toEqual(['hours']);
      expect(fieldsOf({ hours }), hours).toEqual([]);
    }
  });

  test('nothing else is accepted beside the four parts', () => {
    expect(fieldsOf({ note: 'x' })).toEqual(['note']);
    expect(fieldsOf({ placeholder: 'true' })).toEqual(['placeholder']);
    expect(readSupportContact([])).toEqual({ ok: false, fields: ['value'] });
    expect(readSupportContact(undefined)).toEqual({ ok: false, fields: ['value'] });
  });
});
