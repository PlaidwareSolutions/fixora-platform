import { describe, expect, test } from 'vitest';

import {
  IDENTIFIER_TYPES,
  SUBJECT_TYPES,
  identifierAttribute,
  identifierTypeOf,
  isAttribute,
  isFactSubject,
  isFactValueFor,
  isIdentifierValue,
  isReasonCode,
} from './fact.js';
import { isUuid } from './identifiers.js';

const ID = '6c0d4f8e-3a1b-4c2d-8e9f-0a1b2c3d4e5f';

describe('FIX-HOME-001 D6 and D7: fact subject, attribute, value and identifiers', () => {
  test('subjects are the property, a system or an equipment item, never a person', () => {
    expect(SUBJECT_TYPES).toEqual(['property', 'system', 'equipment']);
    expect(isFactSubject({ type: 'property' }, isUuid)).toBe(true);
    expect(isFactSubject({ type: 'system', systemId: ID }, isUuid)).toBe(true);
    expect(isFactSubject({ type: 'equipment', equipmentId: ID }, isUuid)).toBe(true);
    for (const bad of [
      { type: 'user', userId: ID },
      { type: 'household', householdId: ID },
      { type: 'system' },
      { type: 'system', systemId: ID, equipmentId: ID },
      { type: 'property', systemId: ID },
      { type: 'equipment', equipmentId: 'not-a-uuid' },
      null,
    ]) {
      expect(isFactSubject(bad, isUuid)).toBe(false);
    }
  });

  test('attributes are dotted snake-case keys of at most 64 characters', () => {
    for (const ok of ['year_built', 'category', 'identifier.serial', 'a.b_c.d1']) {
      expect(isAttribute(ok)).toBe(true);
    }
    for (const bad of ['Year', 'notes about the house', '.x', 'x.', 'x..y', 'a'.repeat(65), 1]) {
      expect(isAttribute(bad)).toBe(false);
    }
    // FIX-HOME-004 review R3: no trailing or doubled underscore, the fact-event schemas' rule
    for (const bad of ['year_', 'a__b', 'identifier.serial_', 'a_.b', '_a']) {
      expect(isAttribute(bad), bad).toBe(false);
    }
  });

  test('values are JSON scalars; null exactly for the identifier attributes', () => {
    for (const ok of ['gas', '', 1998, 0.5, true, false, 'x'.repeat(256)]) {
      expect(isFactValueFor('year_built', ok)).toBe(true);
    }
    for (const bad of [null, 'x'.repeat(257), 'line\nbreak', Number.NaN, {}, [], undefined]) {
      expect(isFactValueFor('year_built', bad)).toBe(false);
    }
    for (const type of IDENTIFIER_TYPES) {
      expect(isFactValueFor(identifierAttribute(type), null)).toBe(true);
      expect(isFactValueFor(identifierAttribute(type), 'SN-1')).toBe(false);
    }
  });

  test('string values are well-formed UTF-16: a lone surrogate is refused, a surrogate pair is kept', () => {
    // A lone surrogate becomes U+FFFD in UTF-8 text and is refused by jsonb input, so it is the
    // caller's TypeError, never a changed value or a database failure.
    expect(isFactValueFor('roof_material', 'tile \u{1F3E0}')).toBe(true);
    for (const bad of ['a\uD800b', 'a\uDC00b', '\uD83D', 'end\uDBFF']) {
      expect(isFactValueFor('roof_material', bad)).toBe(false);
    }
  });

  test('identifier types map to and from their fact attribute', () => {
    expect(IDENTIFIER_TYPES).toEqual(['model', 'serial']);
    expect(identifierAttribute('serial')).toBe('identifier.serial');
    expect(identifierTypeOf('identifier.model')).toBe('model');
    expect(identifierTypeOf('identifier.vin')).toBeUndefined();
    expect(identifierTypeOf('category')).toBeUndefined();
  });

  test('identifier values: 1 to 128 characters, not blank, no control character', () => {
    expect(isIdentifierValue('SN-0001')).toBe(true);
    expect(isIdentifierValue('x'.repeat(128))).toBe(true);
    for (const bad of ['', ' ', 'x'.repeat(129), 'SN\u0000', 'SN\u0085', 42]) {
      expect(isIdentifierValue(bad)).toBe(false);
    }
  });

  test('identifier values are well-formed UTF-16: a lone surrogate is refused', () => {
    expect(isIdentifierValue('SN-\u{1F527}-1')).toBe(true);
    for (const bad of ['SN\uD800X', 'SN\uDFFFX', '\uD800', 'SN-1\uDBFF']) {
      expect(isIdentifierValue(bad)).toBe(false);
    }
  });
});

describe('FIX-HOME-003 D6: a dispute reason is a key, never free text', () => {
  test('null or a snake-case key of at most 64 characters', () => {
    for (const ok of [null, 'wrong_value', 'not_my_house', `a${'b'.repeat(63)}`]) {
      expect(isReasonCode(ok), String(ok)).toBe(true);
    }
    for (const bad of [
      '',
      'Wrong value',
      'wrong-value',
      '1st',
      `a${'b'.repeat(64)}`,
      'call jane at 7135551234',
      undefined,
      1,
    ]) {
      expect(isReasonCode(bad), String(bad)).toBe(false);
    }
  });
});
