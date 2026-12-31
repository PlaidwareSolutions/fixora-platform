import { describe, expect, it } from 'vitest';

import { chargeNotMade } from './charge-again';
import { intent, item, payment } from './fixtures';
import { isNotTaken, notTakenOf, notTakenStep, notTakenWords } from './not-taken';
import { isNumberUsed } from './read-offer';

const FROM = '2026-12-21T10:00:00.000Z';
const read = (nothing_taken: boolean) => ({
  id: 'read-1',
  nothing_taken,
  hold_gone: false,
  read_at: '2026-12-21T12:00:00.000Z',
  read_by_user_id: 'reader',
});

describe('a request that may never have arrived (G-COM-002-16)', () => {
  it('is ended only on proof; who may do it is the server’s to say (D-9)', () => {
    const step = (of: ReturnType<typeof read> | null) =>
      notTakenStep({ possible_from: FROM, every_hold: false, read: of });
    expect(step(null)).toBe('ASK');
    expect(step(read(false))).toBe('NO_PROOF');
    expect(step(read(true))).toBe('CONFIRM');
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
      { possible_from: FROM, every_hold: false, read: read(true) },
      (at) => at,
    );
    expect(words.ask).toContain(`until ${FROM}`);
    // a refund may have arrived and paid nothing: it was declined, or recorded for another refund
    expect(words.found).toContain(command === 'RefundPayment' ? 'paid nothing' : 'never arrived');
    expect(words.title).toContain(
      command === 'RefundPayment' ? 'nothing was paid' : 'never reached the provider',
    );
    expect(words.effect).toContain(next);
    expect(words.applied).toContain(next);
    // the server refuses whoever confirmed: the page says so before the click
    expect(words.effect.includes('Whoever confirms this cannot')).toBe(
      command === 'CapturePayment' || command === 'RefundPayment',
    );
    expect(words.noProof).toContain('did not prove');
    expect(words.noProof.includes('already shows the higher hold')).toBe(
      command === 'AdjustAuthorization',
    );
  });

  it('a new hold that never arrived: the earlier one stays, and the customer can ask again', () => {
    const words = notTakenWords(
      intent({ command: 'AdjustAuthorization', replaces_hold: true }),
      { possible_from: FROM, every_hold: false, read: read(true) },
      (at) => at,
    );
    expect(words.what).toBe('make a new hold on the card of $300.00');
    expect(words.found).toContain('no hold of this request on any card');
    expect(words.effect).toContain('The earlier hold stays as it is');
    expect(words.noProof).not.toContain('higher hold');
  });

  it.each([
    ['a first hold', { command: 'AuthorizePayment' as const }, 'enter a card again'],
    [
      'a new hold',
      { command: 'AdjustAuthorization' as const, replaces_hold: true as const },
      'The earlier hold stays as it is',
    ],
  ])('%s that arrived and is cancelled: said plainly, with what follows', (_name, of, next) => {
    const words = notTakenWords(
      intent(of),
      { possible_from: FROM, every_hold: false, read: { ...read(true), hold_gone: true } },
      (at) => at,
    );
    expect(words.title).toContain('the hold is gone');
    expect(words.found).toContain('the hold is gone from the card and was never charged');
    expect(words.found).not.toContain('never arrived');
    expect(words.effect).toContain(next);
    expect(words.ask).toContain('or that its hold was cancelled');
  });

  it('a raise whose hold is gone: nothing is held or charged, and a card is entered again', () => {
    const words = notTakenWords(
      intent({ command: 'AdjustAuthorization' }),
      { possible_from: FROM, every_hold: false, read: { ...read(true), hold_gone: true } },
      (at) => at,
    );
    expect(words.title).toContain('the hold is gone');
    expect(words.found).toContain('the hold is gone from the card and was never charged');
    expect(words.effect).toContain('the customer can enter a card again');
    for (const said of Object.values(words)) expect(said).not.toContain('The hold stays');
  });

  it('a raise that is pending did arrive: only a hold that is gone ends it, and the old amount proves nothing', () => {
    const pending = intent({
      command: 'AdjustAuthorization',
      provider_answer: { status: 'PENDING', amount: null, needs_confirmation: false },
    });
    const words = notTakenWords(
      pending,
      { possible_from: FROM, every_hold: false, read: read(false) },
      (at) => at,
    );
    expect(words.ask).toContain('If the hold keeps the higher amount');
    expect(words.ask).toContain(`from ${FROM} on`);
    expect(words.noProof).toContain('proves nothing while the request is pending');
    expect(`${words.ask} ${words.noProof}`).not.toMatch(/may still arrive|never arrived/);
  });

  it('several holds, or one that nobody can name: only all of them gone ends it, never "it never arrived"', () => {
    const words = notTakenWords(
      intent({ command: 'AuthorizePayment' }),
      { possible_from: FROM, every_hold: true, read: { ...read(true), hold_gone: true } },
      (at) => at,
    );
    for (const said of Object.values(words)) expect(said).not.toMatch(/never arrived|reached/);
    expect(words.ask).toContain(`After ${FROM}`);
    expect(words.ask).toContain('every hold of this customer');
    expect(words.noProof).toContain('did not show that every hold is gone');
    expect(words.found).toContain('none of them was charged');
    expect(words.effect).toContain('refuses it when a newer report came');
    expect(words.applied).toContain('the customer can enter a card again');
  });

  it('a charge that was declined after an unanswered try: the card was not charged, never "it never arrived"', () => {
    const declined = intent({
      command: 'CapturePayment',
      resolution: 'RECONCILIATION',
      provider_answer: { status: 'DECLINED', amount: null, needs_confirmation: false },
    });
    const words = notTakenWords(
      declined,
      { possible_from: FROM, every_hold: false, read: read(true) },
      (at) => at,
    );
    for (const said of Object.values(words)) expect(said).not.toMatch(/arrived|reached/);
    expect(words.title).toContain('the card was not charged');
    expect(words.ask).toContain(`until ${FROM}`);
    expect(words.found).toContain('The card was not charged');
    expect(words.applied).toContain('a staff member can charge it again');
  });

  it.each(['AuthorizePayment', 'CapturePayment'] as const)(
    '%s whose number had carried another request: it was never sent, so nobody asks whether it arrived',
    (command) => {
      for (const status of ['UNKNOWN', 'DECLINED'] as const) {
        const words = notTakenWords(
          intent({
            command,
            provider_answer: { status, amount: null, needs_confirmation: false },
          }),
          { possible_from: FROM, every_hold: false, read: read(true) },
          (at) => at,
          true,
        );
        for (const said of Object.values(words)) {
          expect(said).not.toMatch(/Nobody knows whether|never arrived|the last try/);
        }
        expect(words.ask).toContain('was never sent');
        expect(words.found).toContain('was never sent');
        expect(words.ask).toContain(`until ${FROM}`);
      }
    },
  );

  it('the number counts as used only by the item that the request itself names', () => {
    const mismatch = item({ kind: 'PROVIDER_CALL_MISMATCH' });
    const of = { reconciliation_items: [mismatch] };
    expect(isNumberUsed(of, { reconciliation_item_id: mismatch.id })).toBe(true);
    expect(isNumberUsed(of, { reconciliation_item_id: null })).toBe(false);
    expect(
      isNumberUsed(
        { reconciliation_items: [item({ kind: 'PROVIDER_ANSWER_CONFLICT' })] },
        { reconciliation_item_id: mismatch.id },
      ),
    ).toBe(false);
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
