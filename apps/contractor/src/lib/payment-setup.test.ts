import { describe, expect, it } from 'vitest';

import {
  PAYMENT_SETUP_LEAVING,
  PAYMENT_SETUP_NOTES,
  PAYMENT_SETUP_SAFETY,
  PAYMENT_SETUP_WORDS,
  type PaymentSetup,
  buttonOf,
  noteOfFailure,
  noteOfReturn,
  noteToSay,
  providerPageOf,
  readPaymentSetup,
  wordsOf,
} from './payment-setup';

const ORG = '33333333-3333-4333-8333-333333333333';
const USER = '55555555-5555-4555-8555-555555555555';
const AT = '2026-12-30T10:00:00.000Z';
const read = (over: Record<string, unknown> = {}) =>
  readPaymentSetup(
    { contractor_id: ORG, state: 'READY', provider_answered_at: AT, next_step: null, ...over },
    ORG,
  );
const setup = (state: PaymentSetup['state'], step: PaymentSetup['step']): PaymentSetup => ({
  state,
  step,
  answered: undefined,
});
const refused = (code: string, status = 409) =>
  ({
    kind: 'api',
    status,
    code,
    message: 'x',
    retryable: false,
    details: {},
    correlationId: 'c',
  }) as const;

describe('the payment setup of the company (FIX-CON-013)', () => {
  it('reads the state and when the provider answered', () => {
    expect(read()).toMatchObject({ state: 'READY', answered: { at: AT } });
    for (const state of ['NOT_AVAILABLE', 'NOT_STARTED', 'BEING_PREPARED', 'DETAILS_NEEDED']) {
      expect(read({ state, provider_answered_at: null })).toEqual({
        state,
        step: null,
        answered: undefined,
      });
    }
  });

  it("shows nothing of another company's answer or of one out of contract", () => {
    expect(readPaymentSetup(null, ORG)).toBeUndefined();
    for (const over of [
      { contractor_id: USER },
      { state: 'SOMETHING_NEW' },
      { state: 'toString' },
      { provider_answered_at: 'yesterday' },
      { provider_answered_at: undefined },
      { next_step: undefined },
      { next_step: 'PAY' },
      // finished is only ever the provider's word, so it has a time
      { provider_answered_at: null },
    ]) {
      expect(read(over), JSON.stringify(over)).toBeUndefined();
    }
  });

  it('a company that already sent its details is not told that nothing more is needed', () => {
    // the provider's "pending" covers details it is still checking, and further ones it asks for
    const { text, support } = PAYMENT_SETUP_WORDS.DETAILS_NEEDED;
    expect(text).toContain('own page shows what is still needed');
    expect(text).not.toMatch(/do nothing more|nothing more to do|link/);
    expect(support).toContain('you are not sure what is still needed');
  });

  it('promises no payment, and names no cause and no person', () => {
    const said = [
      PAYMENT_SETUP_SAFETY,
      PAYMENT_SETUP_LEAVING,
      ...Object.values(PAYMENT_SETUP_NOTES),
      wordsOf(setup('BEING_PREPARED', 'START')).text,
      wordsOf(setup('DETAILS_NEEDED', null)).text,
      ...Object.values(PAYMENT_SETUP_WORDS).flatMap(({ title, text, support }) => [
        title,
        text,
        support ?? '',
      ]),
    ].join(' ');
    expect(said).not.toMatch(/restrict|refus|unclear|problem|will be paid|you will receive|soon/i);
  });

  it('has a button only where the server offers a step (Part 2)', () => {
    expect(buttonOf(setup('NOT_STARTED', 'START'))).toBe('Start payment setup');
    expect(buttonOf(setup('BEING_PREPARED', 'START'))).toBe('Continue payment setup');
    expect(buttonOf(setup('DETAILS_NEEDED', 'ADDRESS'))).toBe('Continue payment setup');
    for (const state of Object.keys(PAYMENT_SETUP_WORDS) as PaymentSetup['state'][]) {
      expect(buttonOf(setup(state, null)), state).toBeUndefined();
    }
  });

  it('a request that can be sent again is not called something Fixora works on', () => {
    expect(wordsOf(setup('BEING_PREPARED', 'START')).text).toContain('You can go on now.');
    // a start that the provider refuses for good looks the same here, so a person can always be asked
    expect(wordsOf(setup('BEING_PREPARED', 'START')).support).toBeDefined();
    expect(PAYMENT_SETUP_WORDS.NOT_STARTED.support).toBeDefined();
    expect(wordsOf(setup('BEING_PREPARED', null))).toBe(PAYMENT_SETUP_WORDS.BEING_PREPARED);
  });

  it('an account whose setup is withheld here says so, and does not send the company to a page it cannot open', () => {
    const { title, text } = wordsOf(setup('DETAILS_NEEDED', null));
    expect(title).toBe('Not open just now');
    expect(text).toContain('payment setup is not open just now');
    expect(text).not.toContain('own page');
    expect(wordsOf(setup('DETAILS_NEEDED', 'ADDRESS'))).toBe(PAYMENT_SETUP_WORDS.DETAILS_NEEDED);
  });

  it('goes only to an https address of an answer for this company', () => {
    const page = (url: unknown, company = ORG) =>
      providerPageOf({ contractor_id: company, onboarding: { url, valid_until: AT } }, ORG);
    expect(page('https://provider.example/setup/1')).toBe('https://provider.example/setup/1');
    for (const url of [
      'http://provider.example/setup',
      'javascript:alert(1)',
      'data:text/html,x',
      '/payouts',
      'https://user:pass@provider.example/',
      'https://provider.example@other.example/',
      '',
      7,
      undefined,
    ]) {
      expect(page(url), String(url)).toBeUndefined();
    }
    expect(page('https://provider.example/', USER)).toBeUndefined();
    // the start succeeded and no address came
    expect(providerPageOf({ contractor_id: ORG, onboarding: null }, ORG)).toBeNull();
    for (const data of [null, 'x', { contractor_id: ORG }, { contractor_id: ORG, onboarding: 1 }]) {
      expect(providerPageOf(data, ORG)).toBeUndefined();
    }
  });

  it('says what came of a press by its code; without a clear refusal it claims nothing', () => {
    for (const [code, status, note] of [
      ['COMMERCE_PAYEE_ALREADY_ONBOARDED', 409, 'goOn'],
      ['COMMERCE_PAYEE_SETUP_FINISHED', 409, 'finished'],
      ['COMMERCE_PAYEE_SETUP_BEING_PREPARED', 409, 'prepared'],
      ['COMMERCE_PAYEE_SETUP_ADDRESS_REFUSED', 503, 'refused'],
      ['AUTH_RECENT_SIGN_IN_REQUIRED', 401, 'signIn'],
      ['AUTH_FORBIDDEN', 403, 'refused'],
      ['COMMERCE_WRITE_CONFLICT', 409, 'noAnswer'],
      ['COMMERCE_PAYEE_ONBOARDING_UNAVAILABLE', 503, 'noAnswer'],
      ['COMMERCE_PAYEE_NOT_ONBOARDED', 409, 'noAnswer'],
    ] as const) {
      expect(noteOfFailure(refused(code, status)), code).toBe(note);
    }
    const sent = { precondition: 'PAYOUT_SENT_BY_YOU' };
    const own = { ...refused('COMMERCE_PRECONDITION_NOT_MET'), details: sent };
    expect(noteOfFailure(own)).toBe('notYou');
    expect(noteOfFailure(refused('COMMERCE_PRECONDITION_NOT_MET'))).toBe('noAnswer');
    // the reason is a rule of Fixora about this person, and is not named
    expect(PAYMENT_SETUP_NOTES.notYou).not.toMatch(/payout|sent|released/i);
    expect(noteOfFailure({ kind: 'network', correlationId: 'c' })).toBe('noAnswer');
    expect(noteOfFailure({ kind: 'timeout', correlationId: 'c' })).toBe('noAnswer');
  });

  it('asks for the button only while there is one', () => {
    for (const note of ['signIn', 'goOn', 'expired'] as const) {
      expect(noteToSay(note, setup('DETAILS_NEEDED', 'ADDRESS'))).toBe(PAYMENT_SETUP_NOTES[note]);
      expect(noteToSay(note, setup('READY', null))).toBeUndefined();
      expect(noteToSay(note, undefined)).toBeUndefined();
    }
    expect(noteToSay('back', setup('READY', null))).toBe(PAYMENT_SETUP_NOTES.back);
    expect(noteToSay(undefined, setup('READY', null))).toBeUndefined();
  });

  it('reads the way back from the provider, and nothing else of the address', () => {
    expect(noteOfReturn('?setup=back')).toBe('back');
    expect(noteOfReturn('?setup=expired')).toBe('expired');
    for (const search of ['', '?setup=', '?setup=ready', '?other=back']) {
      expect(noteOfReturn(search), search).toBeUndefined();
    }
  });
});
