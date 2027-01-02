import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import {
  PAYMENT_SETUP_NOTES,
  PAYMENT_SETUP_SAFETY,
  PAYMENT_SETUP_WORDS,
  type PaymentSetupState,
  wordsOf,
} from '../lib/payment-setup';
import { PaymentSetupCard, type PaymentSetupDisplay } from './payment-setup';

const card = (display: PaymentSetupDisplay, over: { note?: string; opening?: boolean } = {}) =>
  renderToStaticMarkup(
    <PaymentSetupCard
      display={display}
      note={over.note}
      opening={over.opening ?? false}
      onPress={() => undefined}
      onRetry={() => undefined}
    />,
  );
const answered = { at: '2026-12-30T10:00:00.000Z', text: 'Dec 30, 2026, 10:00 AM' };

describe('the payment setup card (FIX-CON-013)', () => {
  it('every state: its words, the safety line, marked as a draft, and no control while the server offers no step', () => {
    for (const state of Object.keys(PAYMENT_SETUP_WORDS) as PaymentSetupState[]) {
      const setup = { state, step: null, answered: undefined };
      const markup = card({ kind: 'known', setup });
      expect(markup, state).toContain(wordsOf(setup).title);
      expect(markup, state).toContain(wordsOf(setup).text);
      expect(markup, state).toContain(PAYMENT_SETUP_SAFETY);
      expect(markup, state).toContain('(Placeholder)');
      expect(markup, state).not.toMatch(/<button|<form|<input/);
    }
  });

  it('a step is one button; while a request is out it is off, and says so', () => {
    const setup = { state: 'NOT_STARTED', step: 'START', answered: undefined } as const;
    expect(card({ kind: 'known', setup })).toMatch(/<button type="button">Start payment setup</);
    const opening = card({ kind: 'known', setup }, { opening: true });
    expect(opening).toMatch(/<button type="button" disabled="">Opening the page</);
    expect(opening).toContain('aria-busy="true"');
  });

  it('what came of a press is said above the state, also while the state is read again', () => {
    const note = PAYMENT_SETUP_NOTES.noAnswer;
    expect(card({ kind: 'loading' }, { note })).toContain(note);
    expect(card({ kind: 'loading' })).not.toContain('payment-setup-note');
  });

  it("the provider's answer has its time; without one the card says that nothing was heard", () => {
    const heard = card({
      kind: 'known',
      setup: { state: 'DETAILS_NEEDED', step: 'ADDRESS', answered },
    });
    expect(heard).toContain(`<time dateTime="${answered.at}">${answered.text}</time>`);
    expect(heard).not.toContain('We have not heard');
    expect(
      card({
        kind: 'known',
        setup: { state: 'DETAILS_NEEDED', step: 'ADDRESS', answered: undefined },
      }),
    ).toContain('We have not heard from our payment provider yet.');
  });

  it('a failed read says so, claims no state, and can be tried again', () => {
    const markup = card({ kind: 'failed' });
    expect(markup).toContain('We could not check your payment setup just now.');
    expect(markup).toContain('Try again');
    for (const { title } of Object.values(PAYMENT_SETUP_WORDS)) expect(markup).not.toContain(title);
  });
});
