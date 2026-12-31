import { describe, expect, it } from 'vitest';

import { PAYMENT_SETUP_SAFETY, PAYMENT_SETUP_WORDS, readPaymentSetup } from './payment-setup';

const ORG = '33333333-3333-4333-8333-333333333333';
const AT = '2026-12-30T10:00:00.000Z';
const read = (over: Record<string, unknown> = {}) =>
  readPaymentSetup({ contractor_id: ORG, state: 'READY', provider_answered_at: AT, ...over }, ORG);

describe('the payment setup of the company (FIX-CON-013)', () => {
  it('reads the state and when the provider answered', () => {
    expect(read()).toMatchObject({ state: 'READY', answered: { at: AT } });
    for (const state of ['NOT_AVAILABLE', 'NOT_STARTED', 'BEING_PREPARED', 'DETAILS_NEEDED']) {
      expect(read({ state, provider_answered_at: null })).toEqual({ state, answered: undefined });
    }
  });

  it("shows nothing of another company's answer or of one out of contract", () => {
    expect(readPaymentSetup(null, ORG)).toBeUndefined();
    for (const over of [
      { contractor_id: '55555555-5555-4555-8555-555555555555' },
      { state: 'SOMETHING_NEW' },
      { state: 'toString' },
      { provider_answered_at: 'yesterday' },
      { provider_answered_at: undefined },
      // finished is only ever the provider's word, so it has a time
      { provider_answered_at: null },
    ]) {
      expect(read(over), JSON.stringify(over)).toBeUndefined();
    }
  });

  it('a company that already sent its details is told that it may wait or be asked for more, and has a way on', () => {
    // the provider's "pending" covers details it is still checking, and further ones it asks for
    const { text, support } = PAYMENT_SETUP_WORDS.DETAILS_NEEDED;
    expect(text).toContain('may still be checking them, or it may need something more from you');
    expect(text).not.toMatch(/do nothing more|nothing more to do/);
    expect(support).toContain('you are not sure what is still needed');
  });

  it('promises no payment, and names no cause and no person', () => {
    const said = [
      PAYMENT_SETUP_SAFETY,
      ...Object.values(PAYMENT_SETUP_WORDS).flatMap(({ title, text, support }) => [
        title,
        text,
        support ?? '',
      ]),
    ].join(' ');
    expect(said).not.toMatch(/restrict|refus|unclear|problem|will be paid|you will receive|soon/i);
  });
});
