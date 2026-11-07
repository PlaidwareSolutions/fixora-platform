import { describe, expect, test } from 'vitest';

import { assertThat, isCode, isJurisdiction, isText, isToken, isZip } from './checks.js';

describe('the repository input checks', () => {
  test('codes, tokens, ZIP codes and jurisdictions have one shape', () => {
    expect(isCode('HVAC_LICENSE')).toBe(true);
    expect(isCode('hvac')).toBe(false);
    expect(isToken('fixture-provider')).toBe(true);
    expect(isToken('Fixture')).toBe(false);
    expect(isZip('77002')).toBe(true);
    expect(isZip('77002-1234')).toBe(false);
    expect(isJurisdiction('US-TX')).toBe(true);
    expect(isJurisdiction('Texas')).toBe(false);
  });

  test('text refuses blank, oversized and control-character values', () => {
    expect(isText('Acme Heating LLC', 200)).toBe(true);
    expect(isText('   ', 200)).toBe(false);
    expect(isText('x'.repeat(201), 200)).toBe(false);
    expect(isText('a\nb', 200)).toBe(false);
  });

  test('a refused value is not in the message', () => {
    expect(() => {
      assertThat(isCode('secret value'), 'op', 'field', 'a code');
    }).toThrow(new TypeError('op: field must be a code'));
  });
});
