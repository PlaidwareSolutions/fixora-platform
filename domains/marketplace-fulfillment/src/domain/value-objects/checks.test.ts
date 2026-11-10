import { describe, expect, test } from 'vitest';

import {
  assertThat,
  isCode,
  isLatitude,
  isLongitude,
  isUuid,
  isVersionNumber,
  isZip,
} from './checks.js';

describe('the repository input checks', () => {
  test('uuids, codes and ZIP codes have one shape', () => {
    expect(isUuid('0b2a5f0e-3f65-4c34-9c4e-0f9d6f0b9a11')).toBe(true);
    expect(isUuid('0B2A5F0E-3F65-4C34-9C4E-0F9D6F0B9A11')).toBe(false);
    expect(isCode('MANUAL_DISPATCH')).toBe(true);
    expect(isCode('manual')).toBe(false);
    expect(isZip('77406')).toBe(true);
    expect(isZip('77406-1')).toBe(false);
  });

  test('versions and coordinates are bounded', () => {
    expect(isVersionNumber(1)).toBe(true);
    expect(isVersionNumber(0)).toBe(false);
    expect(isLatitude(90)).toBe(true);
    expect(isLatitude(90.1)).toBe(false);
    expect(isLatitude(Number.NaN)).toBe(false);
    expect(isLongitude(-180)).toBe(true);
    expect(isLongitude(181)).toBe(false);
  });

  test('a refused value is not in the message', () => {
    expect(() => {
      assertThat(isCode('secret value'), 'op', 'field', 'a code');
    }).toThrow(new TypeError('op: field must be a code'));
  });
});
