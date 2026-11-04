import { AppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import { guardEstimateVersionInput } from './estimate-guard.js';

describe('guardEstimateVersionInput (invariant 5, D-9)', () => {
  test('an absent or NON_FINAL finality passes', () => {
    expect(() => {
      guardEstimateVersionInput({});
    }).not.toThrow();
    expect(() => {
      guardEstimateVersionInput({ finality: undefined });
    }).not.toThrow();
    expect(() => {
      guardEstimateVersionInput({ finality: 'NON_FINAL' });
    }).not.toThrow();
  });

  test.each(['FINAL', 'final', 'CONFIRMED', '', null, false, true, 0, 1, {}])(
    'a finality of %j is refused',
    (finality) => {
      let thrown: unknown;
      try {
        guardEstimateVersionInput({ finality });
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(AppError);
      expect((thrown as AppError).code).toBe('DIAGNOSIS_ESTIMATE_FINALITY_REFUSED');
    },
  );

  test('a non-object is a TypeError', () => {
    expect(() => {
      guardEstimateVersionInput(null);
    }).toThrow(TypeError);
  });
});
