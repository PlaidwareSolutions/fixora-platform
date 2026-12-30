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
  /** Something only Fixora can do for the company until it can start and go on by itself (Part 2). */
  readonly support?: string;
}

export const PAYMENT_SETUP_WORDS: Readonly<Record<PaymentSetupState, Words>> = Object.freeze({
  NOT_AVAILABLE: {
    title: 'Not open yet',
    text: 'Payment setup is not open yet. You have missed nothing.',
  },
  NOT_STARTED: {
    title: 'Not started',
    text: 'Your company can be paid only after this setup. Fixora starts it and sends you a link. You enter your details on our payment provider’s own page, and Fixora never sees your bank account number.',
    support: 'to ask for your link.',
  },
  BEING_PREPARED: {
    title: 'Being prepared',
    text: 'Fixora is working on your payment setup. We will show here when you can go on.',
  },
  DETAILS_NEEDED: {
    title: 'Your details are needed',
    text: 'Your company can be paid only when your details at our payment provider are complete. Use the link Fixora sent you. If you have already sent them, our payment provider may still be checking them, or it may need something more from you.',
    support: 'if you have no link, it no longer works, or you are not sure what is still needed.',
  },
  READY: { title: 'Finished', text: 'Your payment setup is finished.' },
});

/** Always on the card, so that a false message is easier to recognise. */
export const PAYMENT_SETUP_SAFETY = 'Fixora never asks for your bank details by email or phone.';

export interface PaymentSetup {
  readonly state: PaymentSetupState;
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
  } = data as Readonly<Record<string, unknown>>;
  if (company !== contractorId) return undefined;
  if (typeof state !== 'string' || !Object.hasOwn(PAYMENT_SETUP_WORDS, state)) return undefined;
  const known = state as PaymentSetupState;
  if (at === null) return known === 'READY' ? undefined : { state: known, answered: undefined };
  const text = readAtText(at);
  if (typeof at !== 'string' || text === undefined) return undefined;
  return { state: known, answered: { at, text } };
}
