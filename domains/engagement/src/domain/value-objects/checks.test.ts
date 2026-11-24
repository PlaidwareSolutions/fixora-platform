import { describe, expect, test } from 'vitest';

import {
  MAX_LINE_LENGTH,
  MAX_PROVIDER_REFERENCE_LENGTH,
  MAX_TEXT_LENGTH,
  MAX_TOPIC_LENGTH,
  assertThat,
  isCode,
  isLine,
  isProviderReference,
  isText,
  isTopic,
  isUuid,
  isVersionNumber,
} from './checks.js';

describe('the repository input checks (FIX-ENG-001 D-21)', () => {
  test('the engineering literals are the bounds the plan explains', () => {
    expect(MAX_TEXT_LENGTH).toBe(4000);
    expect(MAX_LINE_LENGTH).toBe(200);
    expect(MAX_PROVIDER_REFERENCE_LENGTH).toBe(256);
    expect(MAX_TOPIC_LENGTH).toBe(64);
  });

  test('uuids, codes, topics and versions have one shape', () => {
    expect(isUuid('0b2a5f0e-3f65-4c34-9c4e-0f9d6f0b9a11')).toBe(true);
    expect(isUuid('0B2A5F0E-3F65-4C34-9C4E-0F9D6F0B9A11')).toBe(false);
    expect(isCode('DIAGNOSTIC_RESULT_READY')).toBe(true);
    expect(isCode('diagnostic')).toBe(false);
    expect(isCode('A'.repeat(65))).toBe(false);
    expect(isTopic('service_updates')).toBe(true);
    expect(isTopic('Service')).toBe(false);
    expect(isTopic('a__b')).toBe(false);
    expect(isTopic('a'.repeat(65))).toBe(false);
    expect(isVersionNumber(1)).toBe(true);
    expect(isVersionNumber(0)).toBe(false);
  });

  test('a body is 1 to 4000 code points with a non-whitespace character and no control but tab, line feed and carriage return', () => {
    expect(isText('Your update is ready.\n\tOpen Fixora.\r\n')).toBe(true);
    expect(isText('')).toBe(false);
    expect(isText(' \n\t ')).toBe(false);
    expect(isText('a'.repeat(4000))).toBe(true);
    expect(isText('a'.repeat(4001))).toBe(false);
    expect(isText('\u{1F527}'.repeat(4000))).toBe(true);
    expect(isText('bell\u0007')).toBe(false);
    expect(isText(42)).toBe(false);
  });

  test('a subject is one line of 1 to 200 code points', () => {
    expect(isLine('You have an update in Fixora')).toBe(true);
    expect(isLine('two\nlines')).toBe(false);
    expect(isLine('tab\there')).toBe(false);
    expect(isLine('   ')).toBe(false);
    expect(isLine('a'.repeat(200))).toBe(true);
    expect(isLine('a'.repeat(201))).toBe(false);
  });

  test('a provider reference is an opaque token of 1 to 256 code points with no control character', () => {
    expect(isProviderReference('<0102@mail.example>')).toBe(true);
    expect(isProviderReference(' ')).toBe(false);
    expect(isProviderReference('a\u0085b')).toBe(false);
    expect(isProviderReference('a'.repeat(256))).toBe(true);
    expect(isProviderReference('a'.repeat(257))).toBe(false);
  });

  test('a refused value is not in the message', () => {
    expect(() => {
      assertThat(isCode('secret value'), 'op', 'field', 'a code');
    }).toThrow(new TypeError('op: field must be a code'));
  });
});
