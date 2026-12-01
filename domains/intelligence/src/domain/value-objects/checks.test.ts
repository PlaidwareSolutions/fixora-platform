import { describe, expect, test } from 'vitest';

import {
  isCode,
  isCommandName,
  isConfidence,
  isCount,
  isPositiveLimit,
  isUuid,
  isVersionNumber,
} from './checks.js';

/** FIX-INT-001 decision D-17: the input rules the migration's CHECKs repeat. */
describe('FIX-INT-001: input checks', () => {
  test('codes: upper-case tokens only, never free text (OD-W9-14; the FIX-GROW-001 m-4 lesson)', () => {
    expect(isCode('SERVICE_REQUEST_SUBMITTED')).toBe(true);
    expect(isCode('A')).toBe(true);
    for (const value of [
      'jane@example.com',
      'Jane Doe',
      '12 Elm Street',
      'furnace makes a noise',
      'lower',
      '',
      `A${'B'.repeat(64)}`,
      'BAD\u0085',
    ]) {
      expect(isCode(value), value).toBe(false);
    }
  });

  test('counts, versions, confidences and limits', () => {
    expect(isCount(0)).toBe(true);
    expect(isCount(2_147_483_647)).toBe(true);
    expect(isCount(2_147_483_648)).toBe(false);
    expect(isCount(-1)).toBe(false);
    expect(isCount(1.5)).toBe(false);
    expect(isVersionNumber(1)).toBe(true);
    expect(isVersionNumber(0)).toBe(false);
    expect(isConfidence(0)).toBe(true);
    expect(isConfidence(1)).toBe(true);
    expect(isConfidence(0.73)).toBe(true);
    // review m-2: four decimal places at most, refused rather than rounded
    expect(isConfidence(0.1234)).toBe(true);
    expect(isConfidence(0.12345)).toBe(false);
    expect(isConfidence(1 / 3)).toBe(false);
    expect(isConfidence(1.01)).toBe(false);
    expect(isConfidence(Number.NaN)).toBe(false);
    expect(isPositiveLimit(1000)).toBe(true);
    expect(isPositiveLimit(1001)).toBe(false);
  });

  test('command names and uuids', () => {
    expect(isCommandName('DefineMetric')).toBe(true);
    expect(isCommandName('define-metric')).toBe(false);
    expect(isUuid('0b2a5f0e-3f65-4c34-9c4e-0f9d6f0b9a11')).toBe(true);
    expect(isUuid('0B2A5F0E-3F65-4C34-9C4E-0F9D6F0B9A11')).toBe(false);
  });
});
