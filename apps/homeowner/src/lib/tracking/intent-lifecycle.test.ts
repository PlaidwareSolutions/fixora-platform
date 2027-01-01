import type { CommandOutcome, Intent } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { createIntentBook } from '../onboarding-property/intent-book';
import { isDefinitiveRefusal, settleIntent } from '../booking/refusal';
import { cancelSignature, rescheduleSignature } from './use-appointment-action';

const APPT = '44444444-4444-4444-8444-444444444444';
const W = { startsAt: '2030-03-01T15:00:00.000Z', endsAt: '2030-03-01T17:00:00.000Z' };
const intent = (n: number): Intent => ({
  idempotencyKey: `key-${String(n)}`,
  correlationId: `corr-${String(n)}`,
});
const failed = (status: number, n: number): CommandOutcome<unknown> =>
  ({
    ok: false,
    state: 'x',
    intent: intent(n),
    failure: {
      kind: 'api',
      status,
      code: 'C',
      message: '',
      retryable: false,
      details: {},
      correlationId: 'c',
    },
  }) as unknown as CommandOutcome<unknown>;
const done = (n: number): CommandOutcome<unknown> =>
  ({ ok: true, data: {}, intent: intent(n) }) as unknown as CommandOutcome<unknown>;

describe('the reschedule and cancel intent lifecycle (FIX-HO-009 D5)', () => {
  it('signatures change with the appointment and the choice', () => {
    expect(rescheduleSignature(APPT, W)).not.toBe(
      rescheduleSignature(APPT, { ...W, endsAt: '2030-03-01T18:00:00.000Z' }),
    );
    expect(cancelSignature(APPT, 'OTHER')).not.toBe(cancelSignature(APPT, 'NO_LONGER_NEEDED'));
    expect(cancelSignature(APPT, 'OTHER')).not.toBe(cancelSignature('x', 'OTHER'));
  });
  it('a transient failure keeps the key for the same choice, a changed choice gets none', () => {
    const book = createIntentBook();
    const sig = rescheduleSignature(APPT, W);
    settleIntent(book, 'reschedule', sig, failed(503, 1));
    expect(book.intentFor('reschedule', sig)?.idempotencyKey).toBe('key-1');
    expect(
      book.intentFor('reschedule', rescheduleSignature(APPT, { ...W, startsAt: 'z' })),
    ).toBeUndefined();
  });
  it('a timeout, early or rate-limit answer is not definitive: the key is kept', () => {
    for (const status of [408, 425, 429, 500, 503]) {
      const book = createIntentBook();
      settleIntent(book, 'cancel', 's', failed(status, 2));
      expect(book.intentFor('cancel', 's')?.idempotencyKey, String(status)).toBe('key-2');
    }
  });
  it('a definitive refusal resolves the intent: a repeat is a new submission', () => {
    for (const status of [400, 403, 404, 409, 422]) {
      const book = createIntentBook();
      settleIntent(book, 'cancel', 's', failed(status, 3));
      expect(book.intentFor('cancel', 's'), String(status)).toBeUndefined();
    }
  });
  it('a refusal after a try that may have been carried out keeps the key', () => {
    const book = createIntentBook();
    const after = { ...failed(403, 3), unclear: true } as CommandOutcome<unknown>;
    settleIntent(book, 'cancel', 's', after);
    expect(book.intentFor('cancel', 's')?.idempotencyKey).toBe('key-3');
  });
  it('a refused cancel does not drop the key of a reschedule without an answer', () => {
    const book = createIntentBook();
    settleIntent(book, 'reschedule', 'a', failed(503, 6));
    settleIntent(book, 'cancel', 'a', failed(422, 7));
    expect(book.intentFor('reschedule', 'a')?.idempotencyKey).toBe('key-6');
    expect(book.intentFor('cancel', 'a')).toBeUndefined();
  });
  it('a success resolves it', () => {
    const book = createIntentBook();
    settleIntent(book, 'cancel', 's', failed(503, 4));
    settleIntent(book, 'cancel', 's', done(5));
    expect(book.intentFor('cancel', 's')).toBeUndefined();
  });
  it('reschedule and cancel are separate steps with separate keys', () => {
    const book = createIntentBook();
    settleIntent(book, 'reschedule', 'a', failed(503, 6));
    settleIntent(book, 'cancel', 'a', failed(503, 7));
    expect(book.intentFor('reschedule', 'a')?.idempotencyKey).toBe('key-6');
    expect(book.intentFor('cancel', 'a')?.idempotencyKey).toBe('key-7');
  });
  it('definitive refusal is decided by status, as in booking', () => {
    const f = (status: number) => (failed(status, 1) as unknown as { failure: never }).failure;
    expect(isDefinitiveRefusal(f(422))).toBe(true);
    expect(isDefinitiveRefusal(f(503))).toBe(false);
  });
});
