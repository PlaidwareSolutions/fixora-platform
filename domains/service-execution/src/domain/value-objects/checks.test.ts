import { describe, expect, test } from 'vitest';

import {
  MAX_IDENTIFIER_LENGTH,
  MAX_TEXT_LENGTH,
  assertThat,
  isBucket,
  isChecksum,
  isCode,
  isContentType,
  isText,
  isUuid,
  isVersionNumber,
} from './checks.js';

describe('the repository input checks (FIX-SVC-001 D-22)', () => {
  test('uuids, codes, buckets and media types have one shape', () => {
    expect(isUuid('0b2a5f0e-3f65-4c34-9c4e-0f9d6f0b9a11')).toBe(true);
    expect(isUuid('0B2A5F0E-3F65-4C34-9C4E-0F9D6F0B9A11')).toBe(false);
    expect(isCode('REPAIRED')).toBe(true);
    expect(isCode('repaired')).toBe(false);
    expect(isBucket('fixora-dev-private')).toBe(true);
    expect(isBucket('Fixora')).toBe(false);
    expect(isContentType('image/jpeg')).toBe(true);
    expect(isContentType('image')).toBe(false);
    expect(isChecksum('sha256:abc')).toBe(true);
    expect(isChecksum('')).toBe(false);
    expect(isVersionNumber(1)).toBe(true);
    expect(isVersionNumber(0)).toBe(false);
  });

  test('free text is 1 to 4000 code points with no control character but tab, line feed and carriage return', () => {
    expect(MAX_TEXT_LENGTH).toBe(4000);
    expect(MAX_IDENTIFIER_LENGTH).toBe(200);
    expect(isText('Replaced the capacitor.\n\tChecked the drain.\r\n')).toBe(true);
    expect(isText('')).toBe(false);
    // review m9: at least one non-whitespace character, as `~ '\S'` requires
    expect(isText(' \n\t ')).toBe(false);
    expect(isText(' x ')).toBe(true);
    expect(isText('a'.repeat(4000))).toBe(true);
    expect(isText('a'.repeat(4001))).toBe(false);
    // counted in code points, as char_length counts them: 4000 astral characters fit
    expect(isText('\u{1F527}'.repeat(4000))).toBe(true);
    expect(isText('bell\u0007')).toBe(false);
    expect(isText('del\u007f')).toBe(false);
    expect(isText('a'.repeat(201), MAX_IDENTIFIER_LENGTH)).toBe(false);
    expect(isText(42)).toBe(false);
  });

  test('a refused value is not in the message', () => {
    expect(() => {
      assertThat(isCode('secret value'), 'op', 'field', 'a code');
    }).toThrow(new TypeError('op: field must be a code'));
  });
});
