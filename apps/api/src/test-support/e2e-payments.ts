import { money } from '@fixora/money';
import { PROVIDER_UNAVAILABLE } from '@fixora/platform-adapters';
import type { RegisteredPaymentProviders } from '@fixora/platform-payments';
import {
  createScriptedPaymentProvider,
  fail,
  scriptedFailure,
  succeed,
} from '@fixora/platform-payments/testing';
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

/** The test verifier's secret for the provider's reports: a fixture value, not a provider's. */
export const E2E_REPORT_SECRET = 'e2e-fixture-report-secret';

/** One request the provider was sent: its amount in minor units. */
type Sent = readonly { readonly amount_minor: string }[];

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
  /** FIX-VS-007 Part 2a: every charge, refund and payout it was sent, in order. */
  sent(): { readonly charges: Sent; readonly refunds: Sent; readonly payouts: Sent };
  /**
   * FIX-VS-007 Part 2a: the body of its report that the payout with this reference was paid, bound to the
   * last payout it was sent; `undefined` for a body it cannot read or while no payout was sent.
   */
  payoutReport(body: unknown): string | undefined;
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

  const amountOf = (body: Readonly<Record<string, unknown>>) =>
    typeof body.amount_minor === 'number' && Number.isSafeInteger(body.amount_minor)
      ? money(BigInt(body.amount_minor), USD)
      : undefined;
  const MONEY = {
    charge: ['capture', 'ch'],
    refund: ['refund', 're'],
    payout: ['createPayout', 'po'],
  } as const;
  const sentTo = (method: 'capture' | 'refund' | 'createPayout'): Sent =>
    fake.sentInputs(method).map((input) => ({
      amount_minor: String(
        (input as { readonly amount: { readonly amountMinor: bigint } }).amount.amountMinor,
      ),
    }));
  let reports = 0;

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
      // FIX-CON-013: the provider still needs details, and gives another address where they are entered
      case 'setup-page': {
        fake.scripts.getPayeeStatus.script(succeed({ status: 'PENDING', occurredAt }));
        const page = reference('page');
        fake.scripts.createOnboardingAddress.script(
          succeed({ url: `https://provider.example/onboard/${page}`, expiresAt }),
        );
        return { reference: page };
      }
      case 'payee-unavailable':
        // the provider surely did not take the call, so the same request can be sent again
        fake.scripts.onboardPayee.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'onboardPayee'));
        return { reference: '' };
      case 'payee-unknown':
        // the call went out and no answer came back: a person at Fixora settles it
        fake.scripts.onboardPayee.script(fail(new Error('the answer was lost')));
        return { reference: '' };
      case 'payee-finished':
        fake.scripts.getPayeeStatus.script(succeed({ status: 'ACTIVE', occurredAt }));
        return { reference: '' };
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
      // FIX-VS-007 Part 2a: the charge, the refund and the payout
      case 'charge':
      case 'refund':
      case 'payout': {
        const amount = amountOf(body);
        if (amount === undefined) return undefined;
        const [script, prefix] = MONEY[body.answer];
        const providerReference = reference(prefix);
        fake.scripts[script].script(
          succeed({ status: 'SUCCEEDED', providerReference, amount, occurredAt }),
        );
        return { reference: providerReference };
      }
      case 'charge-unknown':
        fake.scripts.capture.script(fail(new Error('the answer was lost')));
        return { reference: '' };
      case 'payout-declined': {
        const providerReference = reference('po');
        fake.scripts.createPayout.script(
          succeed({ status: 'DECLINED', providerReference, amount: null, occurredAt }),
        );
        return { reference: providerReference };
      }
      // the provider's own record of a charge, with the card fee it kept when one is given
      case 'charge-record': {
        const amount = amountOf(body);
        if (amount === undefined) return undefined;
        const fee = body.card_fee_minor;
        const known = typeof body.charge === 'string' ? body.charge : reference('ch');
        fake.scripts.getPaymentStatus.script(
          succeed({
            found: true,
            subject: 'CAPTURE',
            status: 'SUCCEEDED',
            providerReference: known,
            amount,
            occurredAt,
            ...(typeof fee === 'number' ? { processingFee: money(BigInt(fee), USD) } : {}),
          }),
        );
        return { reference: known };
      }
      default:
        return undefined;
    }
  }

  return Object.freeze({
    providers: fake.providers,
    answerNext,
    sent: () => ({
      charges: sentTo('capture'),
      refunds: sentTo('refund'),
      payouts: sentTo('createPayout'),
    }),
    payoutReport: (body: unknown) => {
      const operationId = fake.sentOperationIds('createPayout').at(-1);
      const amount = sentTo('createPayout').at(-1)?.amount_minor;
      if (!isRecord(body) || typeof body.reference !== 'string') return undefined;
      if (operationId === undefined || amount === undefined) return undefined;
      reports += 1;
      return JSON.stringify({
        id: `evt_e2efixture${String(reports).padStart(4, '0')}`,
        type: 'payment.fact',
        data: {
          subject: 'PAYOUT_PAID',
          outcome: 'CONFIRMED',
          provider_reference: body.reference,
          amount: { amount_minor: Number(amount), currency: USD },
          operation_id: operationId,
          occurred_at: new Date().toISOString(),
        },
      });
    },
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
