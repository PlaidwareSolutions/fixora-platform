import { describe, expect, test } from 'vitest';

import { type BookingDiagnosisReader, readBookingCase } from './diagnosis-booking.js';

/**
 * FIX-DIAG-010 (D-9, review item 2; hand-off H-1): the booking reader passes the caller's authorised
 * property to Diagnosis, which answers nothing for a case of another property. The rules of the
 * answer are Diagnosis's (`createDiagnosisBookingReader`, its integration suite).
 */
const PROPERTY = '00000000-0000-4000-8000-000000000001';
const CASE = '00000000-0000-4000-8000-000000000002';

function reader(answer: Awaited<ReturnType<BookingDiagnosisReader['bookingFacts']>>) {
  const calls: [string, string][] = [];
  const r: BookingDiagnosisReader = {
    bookingFacts: (caseId, propertyId) => {
      calls.push([caseId, propertyId]);
      return Promise.resolve(answer);
    },
  };
  return { r, calls };
}

describe('readBookingCase', () => {
  test('asks Diagnosis with the authorised property and returns the facts with it', async () => {
    const { r, calls } = reader({ status: 'CUSTOMER_DECISION', tradeCode: 'HVAC' });
    expect(await readBookingCase(r, CASE, PROPERTY)).toEqual({
      propertyId: PROPERTY,
      status: 'CUSTOMER_DECISION',
      tradeCode: 'HVAC',
    });
    expect(calls).toEqual([[CASE, PROPERTY]]);
  });

  test('an unknown case and a case of another property are the same undefined', async () => {
    expect(await readBookingCase(reader(undefined).r, CASE, PROPERTY)).toBeUndefined();
  });

  test('a failing read propagates (fails closed)', async () => {
    const failing: BookingDiagnosisReader = {
      bookingFacts: () => Promise.reject(new Error('down')),
    };
    await expect(readBookingCase(failing, CASE, PROPERTY)).rejects.toThrow('down');
  });
});
