import { AppError } from '@fixora/platform-errors';

import { DIAGNOSIS_ESTIMATE_FINALITY_REFUSED } from '../errors/diagnosis-errors.js';
import { NON_FINAL } from '../value-objects/vocabulary.js';

/**
 * Invariant 5, decision D-9: an estimate version is never final in this domain. No operation sets
 * finality; the database `CHECK` holds `NON_FINAL` as well. This guard is the domain-layer check a
 * command runs on the input of an estimate version or a preliminary scope: a `finality` that is
 * present and is not exactly `NON_FINAL` is refused, and a `NON_FINAL` or absent one passes.
 */
export function guardEstimateVersionInput(input: unknown): void {
  if (typeof input !== 'object' || input === null) {
    throw new TypeError('guardEstimateVersionInput: input must be an object');
  }
  if ('finality' in input && input.finality !== undefined && input.finality !== NON_FINAL) {
    throw new AppError(DIAGNOSIS_ESTIMATE_FINALITY_REFUSED);
  }
}
