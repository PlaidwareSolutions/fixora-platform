import { AppError, defineError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import { type BookingDiagnosisQueries, readBookingCase } from './diagnosis-booking.js';

/** FIX-DIAG-010 (D-9, hand-off H-1): the one booking reader, over fake Diagnosis queries. */
const refusal = (code: string, status: 404 | 422 | 503) =>
  new AppError(
    defineError({
      code,
      category: 'NOT_FOUND',
      status,
      retryable: false,
      message: code,
      owner: 'test',
    }),
  );
const PROPERTY = '00000000-0000-4000-8000-000000000001';

function queries(status: string, result: () => Promise<{ trade_code?: string | null }>) {
  let resultReads = 0;
  const q: BookingDiagnosisQueries = {
    getDiagnosticCase: () => Promise.resolve({ property_id: PROPERTY, status }),
    getPreliminaryResult: () => {
      resultReads += 1;
      return result();
    },
  };
  return { q, reads: () => resultReads };
}

describe('readBookingCase', () => {
  test('a published result awaiting the decision gives its trade', async () => {
    const { q } = queries('CUSTOMER_DECISION', () => Promise.resolve({ trade_code: 'HVAC' }));
    expect(await readBookingCase(q, 'c')).toEqual({
      propertyId: PROPERTY,
      status: 'CUSTOMER_DECISION',
      tradeCode: 'HVAC',
    });
  });

  test('every other status gives no trade and never reads the result', async () => {
    for (const status of ['PRELIMINARY_RESULT_READY', 'CLOSED', 'REVIEWING', 'DRAFT']) {
      const { q, reads } = queries(status, () => Promise.resolve({ trade_code: 'HVAC' }));
      expect((await readBookingCase(q, 'c'))?.tradeCode, status).toBeNull();
      expect(reads(), status).toBe(0);
    }
  });

  test('no result to book from (a stop) and a result with no trade give null; another failure propagates', async () => {
    const stopped = queries('CUSTOMER_DECISION', () =>
      Promise.reject(refusal('DIAGNOSIS_RESULT_NOT_READY', 422)),
    );
    expect((await readBookingCase(stopped.q, 'c'))?.tradeCode).toBeNull();
    const none = queries('CUSTOMER_DECISION', () => Promise.resolve({ trade_code: null }));
    expect((await readBookingCase(none.q, 'c'))?.tradeCode).toBeNull();
    const down = queries('CUSTOMER_DECISION', () => Promise.reject(new Error('down')));
    await expect(readBookingCase(down.q, 'c')).rejects.toThrow('down');
  });

  test('an unknown case is undefined; another case failure propagates', async () => {
    const unknown: BookingDiagnosisQueries = {
      getDiagnosticCase: () => Promise.reject(refusal('DIAGNOSIS_CASE_NOT_FOUND', 404)),
      getPreliminaryResult: () => Promise.reject(new Error('unused')),
    };
    expect(await readBookingCase(unknown, 'c')).toBeUndefined();
    const failing: BookingDiagnosisQueries = {
      getDiagnosticCase: () => Promise.reject(new Error('db down')),
      getPreliminaryResult: () => Promise.reject(new Error('unused')),
    };
    await expect(readBookingCase(failing, 'c')).rejects.toThrow('db down');
  });
});
