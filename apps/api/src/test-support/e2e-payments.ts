import { money } from '@fixora/money';
import type { RegisteredPaymentProviders } from '@fixora/platform-payments';
import { createScriptedPaymentProvider, fail, succeed } from '@fixora/platform-payments/testing';
import { isRecord } from '@fixora/shared-types';

/**
 * The payment provider of the E2E composition (FIX-HO-013 hand-off H-3): the scripted fake of
 * `@fixora/platform-payments/testing`, whose next answer a spec sets through the control server. It
 * is NOT a card provider: there is no Stripe, no card and no money. Everything between the browser
 * and this port is real (the routes, Commerce, the provider-call record, PostgreSQL). A call with no
 * scripted answer fails, so a spec that never asks for a payment meets no provider that says yes.
 */
const USD = 'USD';
const HOUR = 3_600_000;

/** The browser key the card entry is answered with: public by nature, and not a real one. */
export const E2E_ENTRY_CLIENT_KEY = 'pk_test_standin';

export interface E2ePayments {
  readonly providers: RegisteredPaymentProviders;
  /** Sets the next answer of a method; the reference it carries, or `undefined` for an unknown one. */
  answerNext(body: unknown): { readonly reference: string } | undefined;
  /** What the provider was asked to hold, in order. */
  holdsAsked(): readonly { readonly amount_minor: string; readonly method: string }[];
  /** The totals of the new holds it was asked for in place of an earlier one, with that one's reference. */
  newHoldsAsked(): readonly {
    readonly amount_minor: string;
    readonly instead_of: string;
    readonly method: string | null;
  }[];
  /** The new totals it was asked to raise a hold to, in order, with the reference of that hold. */
  raisesAsked(): readonly { readonly amount_minor: string; readonly hold: string }[];
}

export function createE2ePayments(): E2ePayments {
  const fake = createScriptedPaymentProvider();
  let made = 0;
  const reference = (prefix: string): string => {
    made += 1;
    return `${prefix}_e2efixture${String(made).padStart(4, '0')}`;
  };

  function answerNext(body: unknown): { readonly reference: string } | undefined {
    if (!isRecord(body)) return undefined;
    const occurredAt = new Date();
    const expiresAt = new Date(occurredAt.getTime() + HOUR);
    switch (body.answer) {
      case 'payee': {
        const payeeReference = reference('acct');
        fake.scripts.onboardPayee.script(
          succeed({
            payeeReference,
            onboarding: { url: 'https://provider.example/onboard/fixture', expiresAt },
            occurredAt,
          }),
        );
        return { reference: payeeReference };
      }
      case 'customer': {
        const customerReference = reference('cus');
        fake.scripts.createCustomerReference.script(succeed({ customerReference, occurredAt }));
        return { reference: customerReference };
      }
      case 'card-form': {
        if (typeof body.account !== 'string') return undefined;
        const clientToken = reference('seti_token');
        fake.scripts.createPaymentEntry.script(
          succeed({
            kind: 'PROVIDER_HOSTED_FIELDS',
            entryReference: reference('seti'),
            clientToken,
            accountReference: body.account,
            expiresAt,
          }),
        );
        return { reference: clientToken };
      }
      case 'hold': {
        if (typeof body.amount_minor !== 'number' || !Number.isSafeInteger(body.amount_minor))
          return undefined;
        const providerReference = reference('pi');
        fake.scripts.authorize.script(
          succeed({
            status: 'SUCCEEDED',
            providerReference,
            amount: money(BigInt(body.amount_minor), USD),
            occurredAt,
          }),
        );
        return { reference: providerReference };
      }
      case 'hold-declined': {
        const providerReference = reference('pi');
        fake.scripts.authorize.script(
          succeed({ status: 'DECLINED', providerReference, amount: null, occurredAt }),
        );
        return { reference: providerReference };
      }
      case 'hold-unknown':
        // the call went out and no answer came back: Fixora records that it does not know
        fake.scripts.authorize.script(fail(new Error('the answer was lost')));
        return { reference: '' };
      // a raise changes the hold that is there, so the answer carries that hold's reference
      case 'raise':
      case 'raise-declined': {
        if (typeof body.hold !== 'string') return undefined;
        const raised = body.answer === 'raise';
        if (raised && !Number.isSafeInteger(body.amount_minor)) return undefined;
        fake.scripts.adjustAuthorization.script(
          succeed({
            status: raised ? 'SUCCEEDED' : 'DECLINED',
            providerReference: body.hold,
            amount: raised ? money(BigInt(body.amount_minor as number), USD) : null,
            occurredAt,
          }),
        );
        return { reference: body.hold };
      }
      case 'raise-unknown':
        fake.scripts.adjustAuthorization.script(fail(new Error('the answer was lost')));
        return { reference: '' };
      // a hold in place of the earlier one: another card, or a raise that was declined
      case 'new-hold': {
        if (typeof body.amount_minor !== 'number' || !Number.isSafeInteger(body.amount_minor))
          return undefined;
        const providerReference = reference('pi');
        fake.scripts.replaceAuthorization.script(
          succeed({
            status: 'SUCCEEDED',
            providerReference,
            amount: money(BigInt(body.amount_minor), USD),
            occurredAt,
          }),
        );
        return { reference: providerReference };
      }
      case 'new-hold-declined': {
        const providerReference = reference('pi');
        fake.scripts.replaceAuthorization.script(
          succeed({ status: 'DECLINED', providerReference, amount: null, occurredAt }),
        );
        return { reference: providerReference };
      }
      default:
        return undefined;
    }
  }

  return Object.freeze({
    providers: fake.providers,
    answerNext,
    holdsAsked: () =>
      fake.sentInputs('authorize').map((input) => {
        const sent = input as {
          readonly amount: { readonly amountMinor: bigint };
          readonly paymentMethodReference: string;
        };
        return {
          amount_minor: String(sent.amount.amountMinor),
          method: sent.paymentMethodReference,
        };
      }),
    newHoldsAsked: () =>
      fake.sentInputs('replaceAuthorization').map((input) => {
        const sent = input as {
          readonly amount: { readonly amountMinor: bigint };
          readonly replacedAuthorizationReference: string;
          readonly paymentMethodReference?: string;
        };
        return {
          amount_minor: String(sent.amount.amountMinor),
          instead_of: sent.replacedAuthorizationReference,
          method: sent.paymentMethodReference ?? null,
        };
      }),
    raisesAsked: () =>
      fake.sentInputs('adjustAuthorization').map((input) => {
        const sent = input as {
          readonly amount: { readonly amountMinor: bigint };
          readonly authorizationReference: string;
        };
        return {
          amount_minor: String(sent.amount.amountMinor),
          hold: sent.authorizationReference,
        };
      }),
  });
}
