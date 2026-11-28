import { describe, expect, it } from 'vitest';

import {
  DESCRIPTION_MAX,
  HOME_SUBJECT,
  PROVIDER_NAME_MAX,
  emptyMaintenanceDraft,
  emptyWarrantyDraft,
  firstInvalidField,
  isCalendarDate,
  maintenanceBody,
  subjectFromValue,
  subjectValue,
  validateDraft,
  warrantyBody,
} from './form';
import { EQ } from './fixtures.test-support';
import { RECORD_WORDS } from './words';

const warranty = (over: Partial<ReturnType<typeof emptyWarrantyDraft>> = {}) => ({
  ...emptyWarrantyDraft(HOME_SUBJECT),
  providerName: 'Acme',
  ...over,
});
const maintenance = (over: Partial<ReturnType<typeof emptyMaintenanceDraft>> = {}) => ({
  ...emptyMaintenanceDraft(HOME_SUBJECT),
  performedOn: '2026-10-01',
  description: 'Changed the filter.',
  ...over,
});

describe('FIX-HO-016 D-9: local validation against the server-stated limits', () => {
  it('accepts the provider name at the bound and refuses it one over (UTF-16 units, as the server counts)', () => {
    expect(validateDraft(warranty({ providerName: 'a'.repeat(PROVIDER_NAME_MAX) }))).toEqual({});
    expect(validateDraft(warranty({ providerName: 'a'.repeat(PROVIDER_NAME_MAX + 1) }))).toEqual({
      providerName: RECORD_WORDS.errorProviderTooLong,
    });
    // an emoji is two units for the server's `value.length`
    expect(validateDraft(warranty({ providerName: '😀'.repeat(101) })).providerName).toBe(
      RECORD_WORDS.errorProviderTooLong,
    );
  });

  it('refuses an empty, blank, multi-line, control-character or malformed provider name', () => {
    expect(validateDraft(warranty({ providerName: '' })).providerName).toBe(
      RECORD_WORDS.errorRequired,
    );
    expect(validateDraft(warranty({ providerName: '   ' })).providerName).toBe(
      RECORD_WORDS.errorBlank,
    );
    expect(validateDraft(warranty({ providerName: 'a\nb' })).providerName).toBe(
      RECORD_WORDS.errorProviderLine,
    );
    expect(validateDraft(warranty({ providerName: 'a\tb' })).providerName).toBe(
      RECORD_WORDS.errorProviderLine,
    );
    expect(validateDraft(warranty({ providerName: 'a\ud800' })).providerName).toBe(
      RECORD_WORDS.errorMalformed,
    );
  });

  it('keeps the provider name exactly as typed (no trim)', () => {
    expect(warrantyBody(warranty({ providerName: '  Acme  ' })).provider_name).toBe('  Acme  ');
  });

  it('dates: optional for a warranty, existing calendar dates, an end before the start refused', () => {
    expect(validateDraft(warranty({ startDate: '', endDate: '' }))).toEqual({});
    expect(validateDraft(warranty({ startDate: '2026-02-30' })).startDate).toBe(
      RECORD_WORDS.errorDate,
    );
    expect(
      validateDraft(warranty({ startDate: '2026-03-01', endDate: '2026-02-28' })).endDate,
    ).toBe(RECORD_WORDS.errorEndBeforeStart);
    expect(validateDraft(warranty({ startDate: '2026-03-01', endDate: '2026-03-01' }))).toEqual({});
    expect(isCalendarDate('2024-02-29')).toBe(true);
    expect(isCalendarDate('2100-02-29')).toBe(false);
    expect(isCalendarDate('0000-01-01')).toBe(false);
    expect(isCalendarDate('2026-1-01')).toBe(false);
  });

  it('a missing date is sent as null, a date exactly as entered', () => {
    expect(warrantyBody(warranty({ startDate: '2024-01-15' }))).toEqual({
      subject: { type: 'property', id: null },
      provider_name: 'Acme',
      start_date: '2024-01-15',
      end_date: null,
    });
  });

  it('description: 1 to 4000, line feeds kept, every other control character refused', () => {
    expect(validateDraft(maintenance({ description: 'a'.repeat(DESCRIPTION_MAX) }))).toEqual({});
    expect(
      validateDraft(maintenance({ description: 'a'.repeat(DESCRIPTION_MAX + 1) })).description,
    ).toBe(RECORD_WORDS.errorDescriptionTooLong);
    expect(validateDraft(maintenance({ description: 'one\ntwo' }))).toEqual({});
    for (const bad of ['a\rb', 'a\tb', 'a\u0007b', 'a\u0085b']) {
      expect(validateDraft(maintenance({ description: bad })).description).toBe(
        RECORD_WORDS.errorDescriptionControl,
      );
    }
    expect(validateDraft(maintenance({ description: '\n\n' })).description).toBe(
      RECORD_WORDS.errorBlank,
    );
    expect(validateDraft(maintenance({ performedOn: '' })).performedOn).toBe(
      RECORD_WORDS.errorRequired,
    );
    expect(maintenanceBody(maintenance({ description: 'one\ntwo' })).description).toBe('one\ntwo');
  });

  it('round-trips a subject through its form value and refuses anything else', () => {
    const item = { type: 'equipment' as const, id: EQ };
    expect(subjectFromValue(subjectValue(item))).toEqual(item);
    expect(subjectFromValue('property')).toEqual(HOME_SUBJECT);
    expect(subjectFromValue('installed_part:x')).toBeUndefined();
  });

  it('review m-2: names the first refused field in the order the form shows them', () => {
    expect(firstInvalidField(validateDraft(warranty({ providerName: '', endDate: 'x' })))).toBe(
      'providerName',
    );
    expect(
      firstInvalidField(
        validateDraft(warranty({ startDate: '2026-03-01', endDate: '2026-02-01' })),
      ),
    ).toBe('endDate');
    expect(
      firstInvalidField(validateDraft(maintenance({ performedOn: '', description: '' }))),
    ).toBe('performedOn');
    expect(firstInvalidField({})).toBeUndefined();
  });
});
