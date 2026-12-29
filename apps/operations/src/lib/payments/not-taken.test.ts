import { describe, expect, it } from 'vitest';

import { chargeNotMade } from './charge-again';
import { intent, payment } from './fixtures';
import { isNotTaken, notTakenOf, notTakenStep, notTakenWords } from './not-taken';

const FROM = '2026-12-21T10:00:00.000Z';
const read = (nothing_taken: boolean) => ({
  id: 'read-1',
  nothing_taken,
  read_at: '2026-12-21T12:00:00.000Z',
  read_by_user_id: 'reader',
});

describe('a request that may never have arrived (G-COM-002-16)', () => {
  it('is ended by another person than the one who asked, and only on proof', () => {
    const step = (of: ReturnType<typeof read> | null, userId?: string) =>
      notTakenStep({ possible_from: FROM, read: of }, userId);
    expect(step(null, 'other')).toBe('ASK');
    expect(step(read(false), 'other')).toBe('NO_PROOF');
    expect(step(read(true), 'reader')).toBe('ANOTHER_PERSON');
    expect(step(read(true), 'other')).toBe('CONFIRM');
  });

  it('an older API that leaves the fields out offers nothing', () => {
    expect(notTakenOf({})).toBeNull();
    expect(isNotTaken({})).toBe(false);
  });

  it.each([
    ['AuthorizePayment', 'the customer can enter a card again'],
    ['AdjustAuthorization', 'the customer can agree to the higher hold again'],
    ['CapturePayment', 'a staff member can charge it again'],
    ['RefundPayment', 'a staff member can ask for the refund again'],
  ] as const)('%s: says what happens next, and what the proof is', (command, next) => {
    const words = notTakenWords(
      intent({ command }),
      { possible_from: FROM, read: read(true) },
      (at) => at,
    );
    expect(words.ask).toContain(`until ${FROM}`);
    expect(words.found).toContain('never arrived');
    expect(words.effect).toContain(next);
    expect(words.applied).toContain(next);
    expect(words.noProof).toContain('did not prove');
  });

  it('once two people ended a charge that never arrived, it can be tried again', () => {
    const ended = (not_taken_at: string | null) =>
      payment({
        state: 'CAPTURE_PENDING',
        intents: [intent({ resolution: 'RECONCILIATION', not_taken_at })],
      });
    expect(chargeNotMade(ended(null))).toBeUndefined();
    expect(chargeNotMade(ended(FROM))).toBeDefined();
  });
});
