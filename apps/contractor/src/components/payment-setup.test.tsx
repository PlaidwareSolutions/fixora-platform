import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import {
  PAYMENT_SETUP_SAFETY,
  PAYMENT_SETUP_WORDS,
  type PaymentSetupState,
} from '../lib/payment-setup';
import { PaymentSetupCard, type PaymentSetupDisplay } from './payment-setup';

const card = (display: PaymentSetupDisplay) =>
  renderToStaticMarkup(<PaymentSetupCard display={display} onRetry={() => undefined} />);
const answered = { at: '2026-12-30T10:00:00.000Z', text: 'Dec 30, 2026, 10:00 AM' };

describe('the payment setup card (FIX-CON-013)', () => {
  it('every state: its words, the safety line, marked as a draft, and no control', () => {
    for (const state of Object.keys(PAYMENT_SETUP_WORDS) as PaymentSetupState[]) {
      const markup = card({ kind: 'known', setup: { state, answered: undefined } });
      expect(markup, state).toContain(PAYMENT_SETUP_WORDS[state].title);
      expect(markup, state).toContain(PAYMENT_SETUP_WORDS[state].text);
      expect(markup, state).toContain(PAYMENT_SETUP_SAFETY);
      expect(markup, state).toContain('(Placeholder)');
      expect(markup, state).not.toMatch(/<button|<form|<input/);
    }
  });

  it("the provider's answer has its time; without one the card says that nothing was heard", () => {
    const heard = card({ kind: 'known', setup: { state: 'DETAILS_NEEDED', answered } });
    expect(heard).toContain(`<time dateTime="${answered.at}">${answered.text}</time>`);
    expect(heard).not.toContain('We have not heard');
    expect(
      card({ kind: 'known', setup: { state: 'DETAILS_NEEDED', answered: undefined } }),
    ).toContain('We have not heard from our payment provider yet.');
  });

  it('a failed read says so, claims no state, and can be tried again', () => {
    const markup = card({ kind: 'failed' });
    expect(markup).toContain('We could not check your payment setup just now.');
    expect(markup).toContain('Try again');
    for (const { title } of Object.values(PAYMENT_SETUP_WORDS)) expect(markup).not.toContain(title);
  });
});
