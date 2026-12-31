import { type ApiFailure, classifyFailure } from '@fixora/api-client';

import { readAtText } from './job-report';

/**
 * How far the company's payment setup is (FIX-CON-013). Pure: it reads the server's answer to
 * `getOwnPayeeSetup` and says it in words. It promises no payment and names no cause: what is missing the
 * company sees at the payment provider. Every sentence is a draft that waits for approval.
 */
export type PaymentSetupState =
  'NOT_AVAILABLE' | 'NOT_STARTED' | 'BEING_PREPARED' | 'DETAILS_NEEDED' | 'READY';

interface Words {
  /** The state in a few words. */
  readonly title: string;
  readonly text: string;
  /** When Fixora support helps: the end of a sentence that starts with the link. */
  readonly support?: string;
}

/** Also for a start that the provider refuses for good: trying again does not help then, a person does. */
const HELP = 'if it does not work, or you need help with it.';

export const PAYMENT_SETUP_WORDS: Readonly<Record<PaymentSetupState, Words>> = Object.freeze({
  NOT_AVAILABLE: {
    title: 'Not open yet',
    text: 'Payment setup is not open yet. You have missed nothing.',
  },
  NOT_STARTED: {
    title: 'Not started',
    text: 'Your company can be paid only after this setup. You enter your details on our payment provider’s own page, and Fixora never sees your bank account number.',
    support: HELP,
  },
  BEING_PREPARED: {
    title: 'Being prepared',
    text: 'Fixora is working on your payment setup. We will show here when you can go on.',
  },
  DETAILS_NEEDED: {
    title: 'Your details are needed',
    text: 'Your company can be paid only when your details at our payment provider are complete. The provider’s own page shows what is still needed.',
    support: 'if you cannot go on, or you are not sure what is still needed.',
  },
  READY: { title: 'Finished', text: 'Your payment setup is finished.' },
});

/** The request was sent and the provider did not take it: the company itself can send it again. */
const NOT_TAKEN: Words = {
  title: 'Not finished yet',
  text: 'Your payment setup was started, but our payment provider did not answer. You can go on now.',
  support: HELP,
};

/** The account exists, and no address can be made for it in this environment: the server offers no step then. */
const DETAILS_WITHHELD: Words = {
  title: 'Not open just now',
  text: 'Your details at our payment provider are not complete yet, and payment setup is not open just now. We will show here when you can go on.',
  support: 'if you have a question about it.',
};

export function wordsOf({ state, step }: PaymentSetup): Words {
  if (state === 'DETAILS_NEEDED' && step === null) return DETAILS_WITHHELD;
  return state === 'BEING_PREPARED' && step === 'START' ? NOT_TAKEN : PAYMENT_SETUP_WORDS[state];
}

/** The one control of the card, or undefined when the server offers no step. */
export function buttonOf({ state, step }: PaymentSetup): string | undefined {
  if (step === null) return undefined;
  return state === 'NOT_STARTED' ? 'Start payment setup' : 'Continue payment setup';
}

/** Beside the button. */
export const PAYMENT_SETUP_LEAVING =
  'Our payment provider’s page opens in this window. We may ask you to sign in again first.';

/** Always on the card, so that a false message is easier to recognise. */
export const PAYMENT_SETUP_SAFETY = 'Fixora never asks for your bank details by email or phone.';

export interface PaymentSetup {
  readonly state: PaymentSetupState;
  /** What the administrator can do now, as the server offers it. The command checks everything again. */
  readonly step: 'START' | 'ADDRESS' | null;
  /** When the provider gave the answer that the state repeats. */
  readonly answered: { readonly at: string; readonly text: string } | undefined;
}

/** The answer, or undefined when it is out of contract or another company's: then nothing of it is shown. */
export function readPaymentSetup(data: unknown, contractorId: string): PaymentSetup | undefined {
  if (typeof data !== 'object' || data === null) return undefined;
  const {
    contractor_id: company,
    state,
    provider_answered_at: at,
    next_step: step,
  } = data as Readonly<Record<string, unknown>>;
  if (company !== contractorId) return undefined;
  if (typeof state !== 'string' || !Object.hasOwn(PAYMENT_SETUP_WORDS, state)) return undefined;
  if (step !== 'START' && step !== 'ADDRESS' && step !== null) return undefined;
  const known = state as PaymentSetupState;
  if (at === null)
    return known === 'READY' ? undefined : { state: known, step, answered: undefined };
  const text = readAtText(at);
  if (typeof at !== 'string' || text === undefined) return undefined;
  return { state: known, step, answered: { at, text } };
}

/** What is said after a press, or after the way back from the provider. It never repeats an address. */
export const PAYMENT_SETUP_NOTES = Object.freeze({
  signIn: 'Sign in again at the top of this page. Then press the button again.',
  goOn: 'Your payment setup is started. Press the button to go on.',
  finished: 'Our payment provider needs nothing more from you now.',
  prepared: 'You cannot go on just now. We will show here when you can.',
  refused: 'You cannot do this just now. Nothing was changed.',
  notYou:
    'You cannot do this step yourself for this company. Another administrator of your company can do it.',
  noAnswer:
    'We could not open our payment provider’s page. Read below how far your setup is, then try again.',
  expired: 'That page had run out. Press the button to get a new one.',
  back: 'You are back at Fixora. What you just sent can take a while to show here.',
});
export type PaymentSetupNote = keyof typeof PAYMENT_SETUP_NOTES;

const NOTE_OF_CODE: Readonly<Record<string, PaymentSetupNote>> = Object.freeze({
  COMMERCE_PAYEE_ALREADY_ONBOARDED: 'goOn',
  COMMERCE_PAYEE_SETUP_FINISHED: 'finished',
  COMMERCE_PAYEE_SETUP_BEING_PREPARED: 'prepared',
  COMMERCE_PAYEE_SETUP_ADDRESS_REFUSED: 'refused',
  COMMERCE_PROVIDER_NOT_CONFIGURED: 'refused',
});

/** A failed press. Whatever is not a clear refusal may have been carried out, and says so by its words. */
export function noteOfFailure(failure: ApiFailure): PaymentSetupNote {
  const known = failure.kind === 'api' ? NOTE_OF_CODE[failure.code] : undefined;
  if (failure.kind === 'api' && failure.details.precondition === 'PAYOUT_SENT_BY_YOU') {
    return 'notYou';
  }
  if (known !== undefined) return known;
  const state = classifyFailure(failure);
  return state === 'session_expired' ? 'signIn' : state === 'forbidden' ? 'refused' : 'noAnswer';
}

/** The words of a note that asks for the button are not said while the card has none. */
export function noteToSay(
  note: PaymentSetupNote | undefined,
  setup: PaymentSetup | undefined,
): string | undefined {
  if (note === undefined) return undefined;
  const asksForButton = note === 'signIn' || note === 'goOn' || note === 'expired';
  if (asksForButton && (setup?.step ?? null) === null) return undefined;
  return PAYMENT_SETUP_NOTES[note];
}

/** The two addresses the provider sends the person back to: `/payouts?setup=back` and `?setup=expired`. */
export function noteOfReturn(search: string): 'back' | 'expired' | undefined {
  const value = new URLSearchParams(search).get('setup');
  return value === 'back' || value === 'expired' ? value : undefined;
}

/**
 * The provider's page in the answer to a press: `null` when the server answered that none came, and undefined
 * when the answer is out of contract, another company's, or not an address this window may go to.
 */
export function providerPageOf(data: unknown, contractorId: string): string | null | undefined {
  if (typeof data !== 'object' || data === null) return undefined;
  const { contractor_id: company, onboarding } = data as Readonly<Record<string, unknown>>;
  if (company !== contractorId) return undefined;
  if (onboarding === null) return null;
  if (typeof onboarding !== 'object') return undefined;
  const { url } = onboarding as Readonly<Record<string, unknown>>;
  if (typeof url !== 'string' || !URL.canParse(url)) return undefined;
  const { protocol, username, password } = new URL(url);
  return protocol === 'https:' && username === '' && password === '' ? url : undefined;
}
