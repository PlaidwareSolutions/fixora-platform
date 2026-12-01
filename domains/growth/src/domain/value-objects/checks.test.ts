import { describe, expect, test } from 'vitest';

import { isCode, isCommandName, isDisplayName, isToken, isUuid } from './checks.js';

/** FIX-GROW-001 decision D-21: the input rules the migration's CHECKs repeat. */
describe('FIX-GROW-001: input checks', () => {
  test('display names: one line of 1 to 200 code points with a visible character', () => {
    expect(isDisplayName('Autumn furnace check')).toBe(true);
    expect(isDisplayName('é'.repeat(200))).toBe(true);
    expect(isDisplayName('   ')).toBe(false);
    expect(isDisplayName('two\nlines')).toBe(false);
    expect(isDisplayName('a'.repeat(201))).toBe(false);
    expect(isDisplayName(42)).toBe(false);
  });

  test('opaque tokens: 1 to 256 code points, no control character', () => {
    expect(isToken('region-tx-austin')).toBe(true);
    expect(isToken('a'.repeat(256))).toBe(true);
    expect(isToken('a'.repeat(257))).toBe(false);
    expect(isToken('bad\u0085')).toBe(false);
    expect(isToken('')).toBe(false);
  });

  test('codes, command names and uuids', () => {
    expect(isCode('CONSENT_WITHDRAWN')).toBe(true);
    expect(isCode('lower')).toBe(false);
    expect(isCode(`A${'B'.repeat(64)}`)).toBe(false);
    expect(isCommandName('CreateCampaign')).toBe(true);
    expect(isCommandName('create-campaign')).toBe(false);
    expect(isUuid('0b2a5f0e-3f65-4c34-9c4e-0f9d6f0b9a11')).toBe(true);
    expect(isUuid('0B2A5F0E-3F65-4C34-9C4E-0F9D6F0B9A11')).toBe(false);
  });
});
