import { describe, expect, it } from 'vitest';

import { FORBIDDEN, NOT_OWN } from './wording-scan.test-support';
import { withNewest } from '../property-dashboard/read-since';
import { INTERIM_LABEL, RECORD_WORDS } from './words';

const all = [
  ...Object.values(RECORD_WORDS),
  ...(['landed', 'running', 'failed'] as const).map((since) =>
    withNewest(RECORD_WORDS.unreadableAnswer, since),
  ),
];

describe('FIX-HO-016 D-3: the approved wording list', () => {
  it('carries the founder round 16 interim label exactly', () => {
    expect(INTERIM_LABEL).toBe('INTERIM — pending counsel review');
  });

  it('holds no coverage, claim, insurance, expiry, due, reminder or guarantee word (AC-1)', () => {
    for (const text of [...all, INTERIM_LABEL]) {
      for (const pattern of FORBIDDEN)
        expect(pattern.test(text), `${text}: ${String(pattern)}`).toBe(false);
    }
  });

  it('labels the source as the household, never as the reader (FIX-HOME-009 H-1)', () => {
    expect(RECORD_WORDS.sourceHousehold).toBe('Entered by your household');
    for (const text of all) {
      for (const pattern of NOT_OWN) expect(pattern.test(text), text).toBe(false);
    }
  });

  it('labels every date as entered (D-5)', () => {
    for (const key of ['startLabel', 'endLabel', 'performedLabel', 'providerLabel'] as const) {
      expect(RECORD_WORDS[key]).toMatch(/as entered$/);
    }
  });
});
