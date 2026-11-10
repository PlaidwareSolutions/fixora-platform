import { DATABASE_CONSTRAINT_VIOLATION } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import { assertLimit, assertTransaction, translateWriteFailure } from './sql.js';

const violation = (constraint: string): AppError =>
  new AppError(DATABASE_CONSTRAINT_VIOLATION, {
    cause: Object.assign(new Error('refused'), { constraint }),
  });

describe('the repository helpers', () => {
  test('a named unique constraint is a conflict; any other refusal is a rejected write', () => {
    for (const name of [
      'assignments_one_active_per_request_key',
      'assignments_job_offer_key',
      'match_candidates_one_active_admission_key',
      'job_offers_one_open_per_technician_key',
    ]) {
      expect((translateWriteFailure(violation(name)) as AppError).code).toBe(
        'FULFILLMENT_WRITE_CONFLICT',
      );
    }
    for (const name of ['assignments_candidate_fkey', 'job_offers_state_check']) {
      expect((translateWriteFailure(violation(name)) as AppError).code).toBe(
        'FULFILLMENT_WRITE_REJECTED',
      );
    }
  });

  test('anything else is returned unchanged', () => {
    const error = new Error('other');
    expect(translateWriteFailure(error)).toBe(error);
  });

  test('a call outside a transaction and a bad limit are TypeErrors', () => {
    expect(() => {
      assertTransaction({}, 'op');
    }).toThrow(TypeError);
    expect(() => assertLimit(0, 'op')).toThrow(TypeError);
    expect(assertLimit(10, 'op')).toBe(10);
  });
});
