import { describe, expect, test } from 'vitest';

import {
  MAX_MAINTENANCE_DESCRIPTION_LENGTH,
  MAX_PROVIDER_NAME_LENGTH,
  datesContradict,
  isCalendarDate,
  isMaintenanceDescription,
  isProviderName,
  readRecordSubject,
} from './records.js';

/**
 * FIX-HOME-009 plan D-2 and D-3: the value rules of the homeowner's entries. Dates are calendar
 * dates kept as entered (no range, nothing derived); text is plain, bounded, the homeowner's own.
 */
describe('FIX-HOME-009: record values', () => {
  test('a calendar date exists: leap days, month lengths and the YYYY-MM-DD form', () => {
    for (const valid of ['2024-02-29', '2000-02-29', '2026-12-31', '0001-01-01', '2099-04-30']) {
      expect(isCalendarDate(valid), valid).toBe(true);
    }
    for (const invalid of [
      '2026-02-29',
      '1900-02-29',
      '2026-02-30',
      '2026-04-31',
      '2026-13-01',
      '2026-00-10',
      '2026-01-00',
      '0000-01-01',
      '26-01-01',
      '2026-1-1',
      '2026-01-01T00:00:00Z',
      ' 2026-01-01',
      20260101,
      null,
    ]) {
      expect(isCalendarDate(invalid), String(invalid)).toBe(false);
    }
  });

  test('only an end strictly before the start contradicts; a missing date never does', () => {
    expect(datesContradict('2026-01-02', '2026-01-01')).toBe(true);
    expect(datesContradict('2026-01-01', '2026-01-01')).toBe(false);
    expect(datesContradict('2026-01-01', '2036-01-01')).toBe(false);
    expect(datesContradict(null, '2000-01-01')).toBe(false);
    expect(datesContradict('2000-01-01', null)).toBe(false);
  });

  test('text is plain, not blank and bounded: 200 for a provider name, 4000 for a description', () => {
    expect(MAX_PROVIDER_NAME_LENGTH).toBe(200);
    expect(MAX_MAINTENANCE_DESCRIPTION_LENGTH).toBe(4000);
    expect(isProviderName('x'.repeat(200))).toBe(true);
    expect(isProviderName('x'.repeat(201))).toBe(false);
    expect(isMaintenanceDescription('x'.repeat(4000))).toBe(true);
    expect(isMaintenanceDescription('x'.repeat(4001))).toBe(false);
    for (const bad of ['', '   ', 'a\u0007b', '\ud800', 'a\rb', 'a\r\nb', 7]) {
      expect(isProviderName(bad), JSON.stringify(bad)).toBe(false);
      expect(isMaintenanceDescription(bad), JSON.stringify(bad)).toBe(false);
    }
    // review m-3: a line feed only in a description; a provider name stays single-line
    expect(isMaintenanceDescription('first line\nsecond line')).toBe(true);
    expect(isMaintenanceDescription('\n\n')).toBe(false);
    expect(isProviderName('a\nb')).toBe(false);
    for (const control of ['a\tb', 'a\u000bb', 'a\u000cb', 'a\u0085b', 'a\u0000b']) {
      expect(isMaintenanceDescription(control), JSON.stringify(control)).toBe(false);
    }
  });

  test('a subject is the property (id null or absent), or a system or equipment item by uuid; nothing else', () => {
    const id = '3f1c2d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f';
    expect(readRecordSubject({ type: 'property', id: null })).toEqual({
      type: 'property',
      id: null,
    });
    expect(readRecordSubject({ type: 'property' })).toEqual({ type: 'property', id: null });
    expect(readRecordSubject({ type: 'system', id })).toEqual({ type: 'system', id });
    expect(readRecordSubject({ type: 'equipment', id })).toEqual({ type: 'equipment', id });
    for (const bad of [
      { type: 'property', id },
      { type: 'system' },
      { type: 'system', id: 'not-a-uuid' },
      { type: 'installed_part', id },
      { type: 'equipment', id, extra: true },
      [],
      null,
      'property',
    ]) {
      expect(readRecordSubject(bad), JSON.stringify(bad)).toBeUndefined();
    }
  });
});
