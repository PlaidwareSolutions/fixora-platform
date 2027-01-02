import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';

import {
  PORT_SUITE_AMOUNTS,
  PORT_SUITE_OTHER_AMOUNT,
  type PortMethod,
  type PortOutcome,
  type PortSuiteHost,
  type PortUnderTest,
} from '@fixora/platform-payments/testing';
import { money } from '@fixora/money';
import { isProviderFailure } from '@fixora/platform-adapters';
import type { MutatingOperation, PlatformFeeStanding } from '@fixora/platform-payments';

import { type StripePayeeOnboarding, createStripePaymentProviders } from '../adapter.js';
import { OPERATION_METADATA_KEY, composite, idempotencyKey, isAccountId } from '../references.js';
import { type StripeFetch, createStripeClient } from '../transport.js';

/**
 * TEST SUPPORT, never in the built package: Stripe's test mode as a host of the shared port suite
 * (FIX-COM-006 box 4, plan P2-10). `prepare` makes the situation a case names at Stripe itself, with
 * Stripe's own test cards, and hands the suite the real adapter over the real network.
 *
 * Who made the outcome is recorded with every case, because they do not prove the same:
 * - `STRIPE`: Stripe's own answer, untouched.
 * - `LINE`: the connection fails on our side, on purpose: refused before the send, or the answer of a
 *   request that did reach Stripe is thrown away.
 * - `ALTERED`: a real answer of Stripe in which one thing is changed on our side, because Stripe's test
 *   mode has no way to give it. It shows that the adapter reads it, not that Stripe sends it.
 * - `SPOILED`: the adapter's own request goes out with one field Stripe does not know, added on our side.
 *   The refusal is Stripe's own, untouched; the reason for it is ours.
 *
 * What cannot be made at all is a `NotReached` with its reason. It is never counted as passed.
 */
export type MadeBy = 'STRIPE' | 'LINE' | 'ALTERED' | 'SPOILED';

/** Why a case could not be prepared. `lasting`: no run on this account can; otherwise a later one may. */
export class NotReached extends Error {
  readonly lasting: boolean;
  constructor(reason: string, lasting = false) {
    super(reason);
    this.name = 'NotReached';
    this.lasting = lasting;
  }
}

type Obj = Record<string, unknown>;
const isObj = (value: unknown): value is Obj =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Only Stripe's own words for a kind, a status or a code: never an id, a message or a name. */
export const safeWord = (value: unknown): string =>
  typeof value === 'string' && /^[a-z][a-z0-9_.]{0,80}$/.test(value) && !/_[a-z]*\d/.test(value)
    ? value
    : '-';

/** What an answer was, in Stripe's words only. */
export function labelOf(status: number, body: unknown): string {
  if (!isObj(body)) return String(status);
  if (isObj(body.error)) {
    return `${String(status)} ${safeWord(body.error.type)} ${safeWord(body.error.code)}`;
  }
  const said = typeof body.status === 'string' ? ` ${safeWord(body.status)}` : '';
  return `${String(status)} ${safeWord(body.object)}${said}`;
}

export interface TestModeOptions {
  readonly secretKey: string;
  /** A test connected account that finished its sign-up. */
  readonly account: string;
  readonly fetch: StripeFetch;
  readonly sleep: (ms: number) => Promise<void>;
  /** Sees every answer of Stripe, for the comparison with the fixtures. */
  readonly onAnswer?: (status: number, body: unknown) => void;
}

export interface BeyondCase {
  readonly method: PortMethod;
  readonly name: string;
  /** The adapter's answer, in the port's words only: a failure code, or the status it answered. */
  readonly expected: string;
  /** The one other answer that only says Stripe did not let the case come about, and why. */
  readonly notReached?: { readonly answer: string; readonly reason: string };
  readonly run: () => Promise<string>;
}

export interface TestModeHost extends PortSuiteHost {
  madeBy(method: PortMethod, outcome: PortOutcome): MadeBy;
  /**
   * What the port does with answers the suite has no case for: a refused key or company, which Stripe
   * answers without a request id, and a charge without a fee. Each is called once with the real adapter.
   */
  readonly beyond: readonly BeyondCase[];
  /** What Stripe answered to the adapter's requests in the last case, in Stripe's words only. */
  answers(): readonly string[];
  /** Puts back what the last case changed on the account. */
  settle(): Promise<void>;
}

/** Test values, as the smoke run uses them: NOT the decision P2-O4 waits for. */
const ONBOARDING: StripePayeeOnboarding = Object.freeze({
  dashboard: 'express',
  feesCollector: 'stripe',
  lossesCollector: 'stripe',
  country: 'US',
  refreshUrl: 'https://example.com/fixora-port-suite/refresh',
  returnUrl: 'https://example.com/fixora-port-suite/return',
});

const OTHER = Number(PORT_SUITE_OTHER_AMOUNT.amountMinor);
const HOLD = Number(PORT_SUITE_AMOUNTS.releaseAuthorization.amountMinor);
const CAPTURED = Number(PORT_SUITE_AMOUNTS.capture.amountMinor);
const REFUNDED = Number(PORT_SUITE_AMOUNTS.refund.amountMinor);
const PAID_OUT = Number(PORT_SUITE_AMOUNTS.createPayout.amountMinor);
/** One charge that fills the available balance, so refunds and payouts have something to take. */
const FUNDING = 100_000;
/** Fixora's fee on a charge that is refunded: the adapter gives it back in proportion. */
const FEE = Number(PORT_SUITE_AMOUNTS.platformFee.amountMinor);

const NO_SUCH = {
  account: 'acct_FixoraNoSuchCompany',
  customer: 'cus_FixoraNoSuchCustomer',
  payment: 'pi_FixoraNoSuchPayment',
  payout: 'po_FixoraNoSuchPayout',
} as const;

const NO_RAISE =
  'Stripe does not raise a hold on this account (incremental authorization is not enabled)';
/**
 * The cases this host has no way to make. `unproven-cases.json` must list exactly these, and live
 * payments stay closed while it lists one: a case that can be made leaves both.
 */
const LASTING: Partial<Record<`${PortMethod}: ${PortOutcome}`, string>> = {
  'adjustAuthorization: SUCCEEDED': NO_RAISE,
  'adjustAuthorization: PENDING': NO_RAISE,
  'adjustAuthorization: DECLINED': NO_RAISE,
  'adjustAuthorization: OTHER_AMOUNT': NO_RAISE,
  'adjustAuthorization: PROVIDER_INVALID_RESPONSE': NO_RAISE,
  'capture: DECLINED':
    'Stripe has no test card whose charge is refused after the hold (G-COM-005-11)',
};

/** What Stripe's test mode never says, and the one change that says it. */
const ALTERED: Partial<Record<`${PortMethod}: ${PortOutcome}`, (body: Obj) => unknown>> = {
  'authorize: PENDING': (body) => ({ ...body, status: 'processing' }),
  'authorize: OTHER_AMOUNT': (body) => ({ ...body, amount_capturable: OTHER }),
  'replaceAuthorization: PENDING': (body) => ({ ...body, status: 'processing' }),
  'replaceAuthorization: OTHER_AMOUNT': (body) => ({ ...body, amount_capturable: OTHER }),
  'capture: PENDING': (body) => ({ ...body, status: 'processing' }),
  'capture: OTHER_AMOUNT': (body) => ({ ...body, amount_received: OTHER }),
  'refund: OTHER_AMOUNT': (body) => ({ ...body, amount: OTHER }),
  'refund: DECLINED': (body) => ({ ...body, status: 'failed' }),
  'getPaymentStatus: PENDING': (body) => ({ ...body, status: 'processing' }),
  'getPayeeStatus: RESTRICTED': (body) => ({
    ...body,
    requirements: {
      ...(isObj(body.requirements) ? body.requirements : {}),
      disabled_reason: 'rejected.other',
    },
  }),
  'createPayout: SUCCEEDED': (body) => ({ ...body, status: 'paid' }),
  'createPayout: OTHER_AMOUNT': (body) => ({ ...body, status: 'paid', amount: OTHER }),
};

/** Reads, and the one creation in Stripe's v2 API, where a used key is not refused as in v1. */
const LOST_ANSWER_ONLY: ReadonlySet<PortMethod> = new Set([
  'getPaymentStatus',
  'listDisputes',
  'listRefunds',
  'listHolds',
  'findCustomerReferences',
  'onboardPayee',
  'createOnboardingAddress',
  'getPayeeStatus',
  'getPayoutStatus',
  'listPayouts',
  'findPayees',
]);

/**
 * Calls whose own input can hold nothing that Stripe refuses with its request id. A company it does not
 * know and a wrong key are refused without one, which the adapter keeps as unclear (ADR-0021 SC-8,
 * amendment 2026-12-24): see `beyond`. A new hold in place of an earlier one is here too: what is wrong with
 * its input shows when the earlier hold is read, before the new one is asked for.
 */
const SPOILED_REFUSAL: ReadonlySet<PortMethod> = new Set([
  'createCustomerReference',
  'replaceAuthorization',
  'getPaymentStatus',
  'listDisputes',
  'listRefunds',
  'listHolds',
  'findCustomerReferences',
  'getPayeeStatus',
  'createPayout',
  'getPayoutStatus',
  'listPayouts',
  'findPayees',
]);
const UNKNOWN_FIELD = 'fixora_port_suite_unknown';

/** Test payouts are often paid before they can be read or cancelled (run of 2026-12-29). */
const WHEN_PAID_ALREADY: Partial<Record<`${PortMethod}: ${PortOutcome}`, string>> = {
  'getPayoutStatus: PENDING': 'pending',
  'getPayoutStatus: DECLINED': 'canceled',
};

function plannedBy(method: PortMethod, outcome: PortOutcome): MadeBy {
  if (outcome === 'PROVIDER_REJECTED' && SPOILED_REFUSAL.has(method)) return 'SPOILED';
  if (outcome === 'PROVIDER_UNAVAILABLE') return 'LINE';
  if (outcome === 'PROVIDER_OUTCOME_UNKNOWN')
    return LOST_ANSWER_ONLY.has(method) ? 'LINE' : 'STRIPE';
  if (outcome === 'PROVIDER_INVALID_RESPONSE') return 'ALTERED';
  return ALTERED[`${method}: ${outcome}`] === undefined ? 'STRIPE' : 'ALTERED';
}

type Stage =
  | { readonly kind: 'NONE' }
  | { readonly kind: 'NOT_SENT' }
  | { readonly kind: 'LOST' }
  | { readonly kind: 'SPOILED' }
  /** Changed only when Stripe has already paid the payout; the case then counts as `ALTERED`. */
  | { readonly kind: 'IF_PAID'; readonly status: string }
  | { readonly kind: 'ALTERED'; readonly change: (body: Obj) => unknown };

/** A port of this machine on which nothing listens: a connection to it is refused, by the network itself. */
async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  await new Promise((resolve) => server.close(resolve));
  if (address === null || typeof address === 'string') throw new NotReached('no closed port');
  return address.port;
}

/**
 * The adapter's connection for one case. The stage applies to one request only: the first, or for a
 * call that changes something the first that carries its key (a refund reads the charge before, and a new
 * hold on the same card reads the earlier hold).
 */
function wire(options: TestModeOptions, stage: Stage, otherKey?: string, keyed = false) {
  const keys: string[] = [];
  const labels: string[] = [];
  let made: string | undefined;
  let staged = false;
  let altered = false;
  const send: StripeFetch = async (url, init) => {
    const headers = new Headers(init.headers);
    const key = headers.get('idempotency-key');
    const first = !staged && (!keyed || key !== null);
    staged ||= first;
    if (key !== null) keys.push(key);
    if (first && stage.kind === 'NOT_SENT') {
      return fetch(`http://127.0.0.1:${String(await closedPort())}/`);
    }
    if (key !== null && otherKey !== undefined) headers.set('idempotency-key', otherKey);
    let to = url;
    let asked = init.body;
    if (first && stage.kind === 'SPOILED') {
      if (typeof asked === 'string' && asked !== '') asked = `${asked}&${UNKNOWN_FIELD}=1`;
      else if (init.method === 'POST') asked = `${UNKNOWN_FIELD}=1`;
      else to = `${url}${url.includes('?') ? '&' : '?'}${UNKNOWN_FIELD}=1`;
      headers.delete('content-length');
    }
    const response = await options.fetch(to, {
      ...init,
      ...(asked === undefined ? {} : { body: asked }),
      headers,
    });
    const body: unknown = await response
      .clone()
      .json()
      .catch(() => undefined);
    options.onAnswer?.(response.status, body);
    const unnamed = !response.ok && !response.headers.has('request-id');
    labels.push(`${labelOf(response.status, body)}${unnamed ? ' (no request id)' : ''}`);
    if (first && isObj(body)) {
      const refused = isObj(body.error) ? body.error.payment_intent : undefined;
      const id = isObj(refused) ? refused.id : body.id;
      if (typeof id === 'string') made = id;
    }
    if (first && stage.kind === 'LOST') {
      // the request reached Stripe; only its answer is thrown away
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
    }
    const change =
      stage.kind === 'ALTERED'
        ? stage.change
        : stage.kind === 'IF_PAID' && isObj(body) && body.status === 'paid'
          ? (paid: Obj) => ({ ...paid, status: stage.status })
          : undefined;
    if (first && change !== undefined && response.ok && isObj(body)) {
      altered = true;
      return new Response(JSON.stringify(change(body)), {
        status: response.status,
        headers: response.headers,
      });
    }
    return response;
  };
  return { fetch: send, keys, labels, made: () => made, altered: () => altered };
}

/** The object a call makes, whose id only Stripe can say. */
const MAKES: Partial<Record<PortMethod, 'authorization' | 'replacement' | 'refund' | 'payout'>> = {
  authorize: 'authorization',
  replaceAuthorization: 'replacement',
  refund: 'refund',
  createPayout: 'payout',
};

export function createTestModeHost(options: TestModeOptions): TestModeHost {
  const { account, sleep } = options;
  if (!isAccountId(account))
    throw new TypeError('createTestModeHost: a connected account is required');
  const on = { stripeAccount: account };
  const stripe = createStripeClient(options.secretKey, async (url, init) => {
    const response = await options.fetch(url, init);
    if (options.onAnswer !== undefined) {
      const body: unknown = await response
        .clone()
        .json()
        .catch(() => undefined);
      options.onAnswer(response.status, body);
    }
    return response;
  });
  const at = (id: string) => composite(account, id);
  let current: ReturnType<typeof wire> | undefined;
  let undo: (() => Promise<void>) | undefined;

  const portsOver = (
    method: PortMethod,
    line: ReturnType<typeof wire>,
    onboarding: Partial<StripePayeeOnboarding> = {},
    key?: string,
  ) =>
    createStripePaymentProviders({
      secretKey: key ?? options.secretKey,
      fetch: line.fetch,
      payeeOnboarding: { ...ONBOARDING, ...onboarding },
      // this run only: every deployable withholds both (environments.ts)
      payouts: 'enabled',
      holdRaises: method === 'adjustAuthorization' ? 'enabled' : 'withheld',
    });

  /** Asks again until Stripe shows it, or says that it did not in time. */
  async function until<T>(
    read: () => Promise<T | undefined>,
    seconds: number,
    otherwise: string,
  ): Promise<T> {
    for (let waited = 0; ; waited += 3) {
      const found = await read();
      if (found !== undefined) return found;
      if (waited >= seconds) throw new NotReached(otherwise);
      await sleep(3_000);
    }
  }

  let customerId: Promise<string> | undefined;
  const customer = () =>
    (customerId ??= stripe.customers.create({ metadata: {} }, on).then(({ id }) => id));
  const cards = new Map<string, Promise<string>>();
  const card = (token = 'pm_card_visa') => {
    const known =
      cards.get(token) ??
      customer().then((id) =>
        stripe.paymentMethods.attach(token, { customer: id }, on).then((method) => method.id),
      );
    cards.set(token, known);
    return known;
  };
  const pay = async (cents: number, capture: 'manual' | 'automatic', token?: string, fee = 0) =>
    (
      await stripe.paymentIntents.create(
        {
          amount: cents,
          currency: 'usd',
          customer: await customer(),
          payment_method: await card(token),
          allowed_payment_method_types: ['card'],
          capture_method: capture,
          confirm: true,
          off_session: true,
          ...(fee === 0 ? {} : { application_fee_amount: fee }),
        },
        on,
      )
    ).id;
  const hold = (cents = HOLD) => pay(cents, 'manual');
  /**
   * A payment that names a card Stripe refuses and was never confirmed, so it holds nothing. Such a card can
   * hold no money first, and the adapter only reads the card from the earlier hold: the refusal of the new
   * hold is Stripe's own.
   */
  const unheldOnRefusedCard = async () =>
    (
      await stripe.paymentIntents.create(
        {
          amount: HOLD,
          currency: 'usd',
          customer: await customer(),
          payment_method: await card('pm_card_chargeCustomerFail'),
          allowed_payment_method_types: ['card'],
          capture_method: 'manual',
        },
        on,
      )
    ).id;
  const charge = (cents = CAPTURED, token?: string, fee = 0) => pay(cents, 'automatic', token, fee);

  /** A hold of a customer who has no others: a list of every hold must not show those of other cases. */
  const holdOf = async (owner: string) => {
    const method = await stripe.paymentMethods.attach('pm_card_visa', { customer: owner }, on);
    const intent = await stripe.paymentIntents.create(
      {
        amount: HOLD,
        currency: 'usd',
        customer: owner,
        payment_method: method.id,
        allowed_payment_method_types: ['card'],
        capture_method: 'manual',
        confirm: true,
        off_session: true,
      },
      on,
    );
    return intent.id;
  };

  const available = async () => {
    const balance = await stripe.balance.retrieve({}, on);
    return balance.available.find(({ currency }) => currency === 'usd')?.amount ?? 0;
  };
  /** Enough in the available balance for what follows. */
  const fund = async (needed: number) => {
    if ((await available()) >= needed) return;
    await charge(FUNDING, 'pm_card_bypassPending');
    await until(
      async () => ((await available()) >= needed ? true : undefined),
      30,
      'the available balance did not grow',
    );
  };
  const payOut = async (cents: number) => {
    await fund(cents);
    return (await stripe.payouts.create({ amount: cents, currency: 'usd' }, on)).id;
  };
  /** A payout Stripe has marked paid: one of an earlier run, or a new one when Stripe is quick. */
  const paidPayout = async (cents: number) => {
    const paid = async () =>
      (await stripe.payouts.list({ status: 'paid', limit: 100 }, on)).data.find(
        (one) => one.amount === cents && one.currency === 'usd',
      )?.id;
    const earlier = await paid();
    if (earlier !== undefined) return earlier;
    const underway = (await stripe.payouts.list({ limit: 100 }, on)).data.some(
      (one) => one.amount === cents && ['pending', 'in_transit'].includes(one.status),
    );
    if (!underway) await payOut(cents);
    return until(
      paid,
      60,
      'the payout was made and Stripe has not marked it paid yet: run again later',
    );
  };
  const dispute = async (count: 1 | 2) => {
    const intent = await charge(
      CAPTURED,
      count === 1 ? 'pm_card_createDispute' : 'pm_card_createMultipleDisputes',
    );
    const list = async () =>
      (await stripe.disputes.list({ payment_intent: intent, limit: 100 }, on)).data;
    const [first] = await until(
      async () => {
        const all = await list();
        return all.length >= count ? all : undefined;
      },
      60,
      `Stripe's test card did not make ${String(count)} dispute(s)`,
    );
    if (first === undefined) throw new NotReached('no dispute');
    // Stripe's own test value that wins a dispute. Only here: the adapter has no such call (SC-11)
    await stripe.disputes.update(
      first.id,
      { evidence: { uncategorized_text: 'winning_evidence' }, submit: true },
      on,
    );
    await until(
      async () => (await list()).find((one) => one.id === first.id && one.status === 'won'),
      120,
      'Stripe did not close the test dispute as won in time',
    );
    return { capture: at(intent), dispute: at(first.id) };
  };

  /** What the adapter itself makes: a new company, or a customer, `count` times under one operation id. */
  const make = async (method: 'onboardPayee' | 'createCustomerReference', operationId: string) => {
    // another key: Stripe takes the second one for a new request, as after it forgot the first
    const ports = portsOver(
      method,
      wire(options, { kind: 'NONE' }, `fixora-port-suite.${randomUUID()}`),
    );
    const context = { correlationId: 'payment-port-suite', cancellation: { aborted: false } };
    return method === 'onboardPayee'
      ? (
          await ports.payouts.onboardPayee(
            { operationId, payeeOrganizationId: randomUUID() },
            context,
          )
        ).payeeReference
      : (
          await ports.gateway.createCustomerReference(
            { operationId, customerId: randomUUID(), payeeReference: account },
            context,
          )
        ).customerReference;
  };
  let company: Promise<string> | undefined;
  /** A company that has not signed up. */
  const newCompany = () => (company ??= make('onboardPayee', randomUUID()));

  type References = Partial<PortSuiteHost['references']>;
  /** The account's own situation for one outcome: what the call names. */
  async function arrange(
    method: PortMethod,
    outcome: PortOutcome,
    operationId: string,
  ): Promise<References> {
    const refused = outcome === 'PROVIDER_REJECTED';
    const base = { payee: account };
    switch (method) {
      case 'createCustomerReference':
        return base;
      case 'createPaymentEntry':
        return { customer: at(refused ? NO_SUCH.customer : await customer()) };
      case 'authorize':
        return {
          customer: at(refused ? NO_SUCH.customer : await customer()),
          paymentMethod: await card(
            outcome === 'DECLINED' ? 'pm_card_chargeCustomerFail' : 'pm_card_visa',
          ),
        };
      case 'adjustAuthorization':
        return { authorization: at(refused ? NO_SUCH.payment : await hold()) };
      case 'replaceAuthorization': {
        const earlier = await (outcome === 'DECLINED' ? unheldOnRefusedCard() : hold());
        return { customer: at(await customer()), authorization: at(earlier) };
      }
      case 'releaseAuthorization': {
        if (refused) return { authorization: at(NO_SUCH.payment) };
        if (outcome === 'DECLINED') return { authorization: at(await charge()) };
        const intent = await hold(outcome === 'OTHER_AMOUNT' ? OTHER : HOLD);
        if (outcome === 'ALREADY_ENDED') await stripe.paymentIntents.cancel(intent, {}, on);
        return { authorization: at(intent) };
      }
      case 'capture': {
        const intent = at(refused ? NO_SUCH.payment : await hold());
        return { authorization: intent, capture: intent };
      }
      case 'refund':
        // more than was charged: Stripe refuses the refund itself, not the read before it
        if (refused) return { capture: at(await charge(REFUNDED / 4, undefined, 100)) };
        // a refund above the available balance waits at Stripe
        await fund(REFUNDED);
        return {
          capture: at(
            await charge(
              CAPTURED,
              outcome === 'PENDING' ? 'pm_card_pendingRefund' : undefined,
              FEE,
            ),
          ),
        };
      case 'getPaymentStatus':
        if (refused) return { capture: at(NO_SUCH.payment) };
        if (outcome === 'NOT_FOUND') return { capture: at(NO_SUCH.payment) };
        if (outcome === 'DECLINED') {
          const intent = await hold();
          await stripe.paymentIntents.cancel(intent, {}, on);
          return { capture: at(intent) };
        }
        return { capture: at(await charge(outcome === 'OTHER_AMOUNT' ? OTHER : CAPTURED)) };
      case 'listDisputes':
        if (refused) return { capture: at(NO_SUCH.payment) };
        if (outcome === 'FOUND') return dispute(1);
        if (outcome === 'SEVERAL') return dispute(2);
        return { capture: at(await charge()) };
      case 'listRefunds': {
        if (refused) return { capture: at(NO_SUCH.payment) };
        if (outcome !== 'FOUND' && outcome !== 'SEVERAL') return { capture: at(await charge()) };
        await fund(2 * REFUNDED);
        const several = outcome === 'SEVERAL';
        const intent = await charge(CAPTURED, several ? 'pm_card_pendingRefund' : undefined);
        const back = async () =>
          (await stripe.refunds.create({ payment_intent: intent, amount: REFUNDED }, on)).id;
        const paid = await back();
        if (several) {
          await until(
            async () =>
              (await stripe.refunds.retrieve(paid, {}, on)).status === 'succeeded'
                ? true
                : undefined,
            300,
            'the first of two refunds was still pending after five minutes: run again later',
          );
          await back();
        }
        return { capture: at(intent), refund: at(paid) };
      }
      case 'listHolds': {
        const owner = (await stripe.customers.create({ metadata: {} }, on)).id;
        if (outcome !== 'FOUND' && outcome !== 'SEVERAL') return { customer: at(owner) };
        const gone = await holdOf(owner);
        await stripe.paymentIntents.cancel(gone, {}, on);
        if (outcome === 'SEVERAL') await holdOf(owner);
        return { customer: at(owner), authorization: at(gone) };
      }
      case 'findCustomerReferences': {
        if (refused) return base;
        await customer(); // a record of another call, next to the ones looked for
        if (outcome !== 'FOUND' && outcome !== 'SEVERAL') return base;
        const found = await make('createCustomerReference', operationId);
        if (outcome === 'SEVERAL') await make('createCustomerReference', operationId);
        return { ...base, customer: found };
      }
      case 'onboardPayee':
        return {};
      case 'createOnboardingAddress':
        return { payee: await newCompany() };
      case 'getPayeeStatus':
        if (outcome === 'PENDING') return { payee: await newCompany() };
        if (outcome === 'AUTOMATIC_PAYOUTS') {
          const every = (interval: 'daily' | 'manual') =>
            stripe.balanceSettings.update(
              { payments: { payouts: { schedule: { interval } } } },
              on,
            );
          undo = () => every('manual').then(() => undefined);
          await every('daily');
        }
        return base;
      case 'createPayout':
        if (refused) return base;
        if (outcome === 'DECLINED') {
          const left = await available();
          if (left >= PAID_OUT) await stripe.payouts.create({ amount: left, currency: 'usd' }, on);
        } else await fund(PAID_OUT);
        return base;
      case 'getPayoutStatus':
        if (refused || outcome === 'NOT_FOUND') return { payout: at(NO_SUCH.payout) };
        if (outcome === 'SUCCEEDED') return { payout: at(await paidPayout(PAID_OUT)) };
        if (outcome === 'OTHER_AMOUNT') return { payout: at(await paidPayout(OTHER)) };
        if (outcome === 'DECLINED') {
          const payout = await payOut(PAID_OUT);
          // refused when Stripe has paid it already: the case then says that it was altered
          await stripe.payouts.cancel(payout, {}, on).catch(() => undefined);
          return { payout: at(payout) };
        }
        return { payout: at(await payOut(PAID_OUT)) };
      case 'listPayouts': {
        if (outcome !== 'FOUND' && outcome !== 'SEVERAL') return base;
        await fund(2 * PAID_OUT);
        const named = await stripe.payouts.create(
          {
            amount: PAID_OUT,
            currency: 'usd',
            metadata: { [OPERATION_METADATA_KEY]: operationId },
          },
          on,
        );
        if (outcome === 'SEVERAL') await payOut(PAID_OUT);
        await until(
          async () =>
            (await stripe.payouts.retrieve(named.id, {}, on)).status === 'paid' ? true : undefined,
          300,
          'Stripe has not marked the test payout paid yet: run again later',
        );
        return { ...base, payout: at(named.id) };
      }
      case 'findPayees': {
        if (outcome !== 'FOUND' && outcome !== 'SEVERAL') return {};
        const found = await make('onboardPayee', operationId);
        const wanted = [found];
        if (outcome === 'SEVERAL') wanted.push(await make('onboardPayee', operationId));
        await until(
          async () => {
            const { data } = await stripe.accounts.list({ limit: 100 });
            return wanted.every((one) => data.some(({ id }) => id === one)) ? true : undefined;
          },
          60,
          'Stripe did not list the new test companies in time',
        );
        return { payee: found };
      }
    }
  }

  function stageOf(method: PortMethod, outcome: PortOutcome): Stage {
    if (outcome === 'PROVIDER_UNAVAILABLE') return { kind: 'NOT_SENT' };
    if (outcome === 'PROVIDER_OUTCOME_UNKNOWN') {
      return LOST_ANSWER_ONLY.has(method) ? { kind: 'LOST' } : { kind: 'NONE' };
    }
    // an answer that is not the object the call is about: an empty list in its place
    if (outcome === 'PROVIDER_INVALID_RESPONSE') return { kind: 'ALTERED', change: () => [] };
    if (outcome === 'PROVIDER_REJECTED' && SPOILED_REFUSAL.has(method)) return { kind: 'SPOILED' };
    const status = WHEN_PAID_ALREADY[`${method}: ${outcome}`];
    if (status !== undefined) return { kind: 'IF_PAID', status };
    const change = ALTERED[`${method}: ${outcome}`];
    return change === undefined ? { kind: 'NONE' } : { kind: 'ALTERED', change };
  }

  async function prepare(method: PortMethod, outcome: PortOutcome): Promise<PortUnderTest> {
    current = undefined;
    const why = LASTING[`${method}: ${outcome}`];
    if (why !== undefined) throw new NotReached(why, true);
    const operationId = randomUUID();
    let named: References;
    try {
      named = await arrange(method, outcome, operationId);
      if (outcome === 'PROVIDER_OUTCOME_UNKNOWN' && !LOST_ANSWER_ONLY.has(method)) {
        // another request has used the key: Stripe says so and does not say what became of this one
        await stripe.customers.create(
          { description: 'fixora port suite: a used key' },
          { ...on, idempotencyKey: idempotencyKey(method as MutatingOperation, operationId) },
        );
      }
    } catch (error) {
      if (error instanceof NotReached) throw error;
      const said = isObj(error) ? error : {};
      throw new NotReached(
        `could not be prepared: ${[said.statusCode, said.rawType, said.code]
          .map((one) => (typeof one === 'number' ? String(one) : safeWord(one)))
          .join(' ')}`,
      );
    }
    const reads = LOST_ANSWER_ONLY.has(method) && method !== 'onboardPayee';
    const line = wire(options, stageOf(method, outcome), undefined, !reads);
    current = line;
    const rejected = outcome === 'PROVIDER_REJECTED';
    const ports = portsOver(
      method,
      line,
      !rejected
        ? {}
        : method === 'onboardPayee'
          ? { country: 'ZZ' }
          : { refreshUrl: 'no address', returnUrl: 'no address' },
    );
    const makes = MAKES[method];
    return {
      ...ports,
      operationId,
      sentOperationIds: () =>
        line.keys.flatMap((key) => key.split(`fixora.v1.${method}.`).slice(1)),
      references: () => {
        const made = line.made();
        return makes === undefined || made === undefined ? named : { ...named, [makes]: at(made) };
      },
    };
  }

  /** One call outside the suite, told in the port's words. */
  const said = async (call: () => Promise<{ readonly status?: string }>): Promise<string> => {
    try {
      return (await call()).status ?? 'ANSWERED';
    } catch (error) {
      if (isProviderFailure(error)) return error.code;
      throw error;
    }
  };
  const over = (method: PortMethod, key?: string) => {
    current = wire(options, { kind: 'NONE' });
    return portsOver(method, current, {}, key);
  };
  const context = { correlationId: 'payment-port-suite', cancellation: { aborted: false } };
  const refundOf = async (intent: string) =>
    said(() =>
      over('refund').gateway.refund(
        {
          operationId: randomUUID(),
          captureReference: at(intent),
          amount: PORT_SUITE_AMOUNTS.refund,
        },
        context,
      ),
    );
  const beyond: readonly BeyondCase[] = [
    {
      method: 'createCustomerReference',
      name: 'a company Stripe does not know: refused without a request id, so unclear',
      expected: 'PROVIDER_OUTCOME_UNKNOWN',
      run: () =>
        said(() =>
          over('createCustomerReference')
            .gateway.createCustomerReference(
              {
                operationId: randomUUID(),
                customerId: randomUUID(),
                payeeReference: NO_SUCH.account,
              },
              context,
            )
            .then(() => ({})),
        ),
    },
    {
      method: 'getPayeeStatus',
      name: 'a wrong key: refused without a request id, so unclear',
      expected: 'PROVIDER_OUTCOME_UNKNOWN',
      run: () =>
        said(() =>
          over('getPayeeStatus', 'sk_test_FixoraNoSuchKey').payouts.getPayeeStatus(
            { payeeReference: account },
            context,
          ),
        ),
    },
    {
      method: 'refund',
      name: 'Stripe refuses to give back a fee that a charge does not have',
      expected: '400 invalid_request_error -',
      run: async () => {
        const intent = await charge();
        current = wire(options, { kind: 'NONE' });
        const direct = createStripeClient(options.secretKey, current.fetch);
        return direct.refunds
          .create({ payment_intent: intent, amount: REFUNDED, refund_application_fee: true }, on)
          .then(
            () => 'TAKEN',
            // Stripe's own 400, and not any other failure of the request
            () => current?.labels.at(-1) ?? 'NO_ANSWER',
          );
      },
    },
    {
      method: 'refund',
      name: 'a refund of a charge without a fee',
      expected: 'SUCCEEDED',
      run: async () => {
        await fund(REFUNDED);
        return refundOf(await charge());
      },
    },
    {
      method: 'refund',
      name: 'a charge taken with a fee of zero is refunded',
      expected: 'SUCCEEDED',
      run: async () => {
        await fund(REFUNDED);
        const intent = await hold();
        const taken = await said(() =>
          over('capture').gateway.capture(
            {
              operationId: randomUUID(),
              authorizationReference: at(intent),
              amount: PORT_SUITE_AMOUNTS.capture,
              platformFee: money(0n, 'USD'),
            },
            context,
          ),
        );
        return taken === 'SUCCEEDED' ? refundOf(intent) : `NOT_CHARGED_${taken}`;
      },
    },
    {
      method: 'listRefunds',
      name: "Fixora's fee of the charge beside its refunds: what was taken, and the share a refund gave back",
      expected: 'TAKEN_AS_SENT_SHARE_RETURNED',
      run: async () => {
        await fund(REFUNDED);
        const intent = await charge(CAPTURED, undefined, FEE);
        const back = await refundOf(intent);
        if (back !== 'SUCCEEDED' && back !== 'PENDING') return `NOT_REFUNDED_${back}`;
        const { gateway } = over('listRefunds');
        let fee: PlatformFeeStanding | null | undefined;
        const answer = await said(async () => {
          const read = await gateway.listRefunds({ captureReference: at(intent) }, context);
          if (read.complete) fee = read.platformFee;
          return { status: read.complete ? 'READ' : 'NOT_COMPLETE' };
        });
        if (answer !== 'READ') return answer;
        if (fee === null || fee === undefined) return 'FEE_NOT_READ';
        if (fee.taken.amountMinor !== BigInt(FEE)) return 'ANOTHER_FEE_TAKEN';
        return fee.returned.amountMinor > 0n && fee.returned.amountMinor < BigInt(FEE)
          ? 'TAKEN_AS_SENT_SHARE_RETURNED'
          : 'ANOTHER_SHARE_RETURNED';
      },
    },
    {
      method: 'listPayouts',
      name: 'a cancelled payout is still in the list, as one that did not pay',
      expected: 'LISTED_AS_DECLINED',
      notReached: {
        answer: 'PAID_BEFORE_IT_COULD_BE_CANCELLED',
        reason: 'Stripe had paid every test payout before it could be cancelled',
      },
      run: async () => {
        const notBefore = new Date();
        for (let attempt = 0; attempt < 5; attempt += 1) {
          const payout = await payOut(PAID_OUT);
          try {
            await stripe.payouts.cancel(payout, {}, on);
          } catch (refused) {
            // only when Stripe shows it as paid was it too late: then with another one
            const { status } = await stripe.payouts.retrieve(payout, {}, on);
            if (status !== 'paid') throw refused;
            continue;
          }
          let shown = 'NOT_LISTED';
          const answer = await said(async () => {
            const read = await over('listPayouts').payouts.listPayouts(
              { payeeReference: account, notBefore },
              context,
            );
            if (!read.complete) return { status: 'NOT_COMPLETE' };
            const one = read.payouts.find((each) => each.providerReference === at(payout));
            if (one !== undefined) shown = `LISTED_AS_${one.status}`;
            return { status: 'READ' };
          });
          return answer === 'READ' ? shown : answer;
        }
        return 'PAID_BEFORE_IT_COULD_BE_CANCELLED';
      },
    },
    {
      method: 'getPaymentStatus',
      name: 'a hold that stands says until when Stripe keeps it, and is shown as ended once it is cancelled',
      expected: 'KEPT_FOR_DAYS_THEN_ENDED',
      run: async () => {
        const intent = await hold();
        const { gateway } = over('getPaymentStatus');
        const look = async (): Promise<string> => {
          const read = await gateway.getPaymentStatus(
            { subject: 'CAPTURE', providerReference: at(intent) },
            context,
          );
          if (read.found) return read.status === 'DECLINED' ? 'ENDED' : read.status;
          if (read.holdStands !== true) return 'NOT_SHOWN';
          if (read.holdEndsAt === undefined) return 'NO_END_SAID';
          const days = (read.holdEndsAt.getTime() - Date.now()) / (24 * 60 * 60 * 1000);
          // from the shortest time to the longest one that Stripe documents
          return days > 1 && days < 31 ? 'KEPT_FOR_DAYS' : 'ANOTHER_END';
        };
        const first = await look();
        await stripe.paymentIntents.cancel(intent, {}, on);
        return `${first}_THEN_${await look()}`;
      },
    },
    {
      method: 'getPaymentStatus',
      name: 'a hold looked for by the number of its request: gone once it is cancelled and never charged after that, unclear beside a second one',
      expected: 'STANDS_THEN_GONE_THEN_CHARGE_REFUSED_THEN_PROVIDER_INVALID_RESPONSE',
      run: async () => {
        // a customer without other holds, as somebody whose first hold got no answer
        const owner = (await stripe.customers.create({ metadata: {} }, on)).id;
        const method = await stripe.paymentMethods.attach('pm_card_visa', { customer: owner }, on);
        const operationId = randomUUID();
        const notBefore = new Date();
        // the second one has a key of its own, as after Stripe forgot the first
        const make = (key: string) =>
          portsOver('authorize', wire(options, { kind: 'NONE' }, key)).gateway.authorize(
            {
              operationId,
              customerReference: at(owner),
              paymentMethodReference: method.id,
              amount: PORT_SUITE_AMOUNTS.authorize,
            },
            context,
          );
        const { gateway } = over('getPaymentStatus');
        const look = async () => {
          const read = await gateway.getPaymentStatus(
            {
              subject: 'AUTHORIZATION',
              operationId,
              accountReference: account,
              customerReference: at(owner),
              notBefore,
            },
            context,
          );
          if (read.found) return read.status === 'SUCCEEDED' ? 'STANDS' : read.status;
          return read.holdGone === undefined ? 'NOT_SAID' : `GONE ${read.holdGone}`;
        };
        const first = (await make(`fixora-port-suite.${randomUUID()}`)).providerReference;
        if (first === null) return 'NOT_MADE';
        const standing = await look();
        await stripe.paymentIntents.cancel(first.slice(first.indexOf('/') + 1), {}, on);
        const gone = await look();
        // what the rule rests on: a cancelled hold can never be charged any more
        const charged = await stripe.paymentIntents
          .capture(first.slice(first.indexOf('/') + 1), {}, on)
          .then(
            () => 'CHARGED',
            (error: unknown) =>
              isObj(error) && error.code === 'payment_intent_unexpected_state'
                ? 'CHARGE_REFUSED'
                : 'UNCLEAR',
          );
        await make(`fixora-port-suite.${randomUUID()}`);
        const beside = await said(async () => ({ status: await look() }));
        return `${standing}_THEN_${gone === `GONE ${first}` ? 'GONE' : 'NOT_GONE'}_THEN_${charged}_THEN_${beside}`;
      },
    },
  ];

  return {
    beyond,
    // every case names its own; these stand where a case has none, and name nothing
    references: {
      payee: account,
      customer: at(NO_SUCH.customer),
      paymentMethod: 'pm_FixoraNoSuchCard',
      authorization: at(NO_SUCH.payment),
      replacement: at(NO_SUCH.payment),
      capture: at(NO_SUCH.payment),
      refund: at('re_FixoraNoSuchRefund'),
      payout: at(NO_SUCH.payout),
      dispute: at('dp_FixoraNoSuchDispute'),
    },
    prepare,
    madeBy: (method, outcome) =>
      WHEN_PAID_ALREADY[`${method}: ${outcome}`] !== undefined && current?.altered() === true
        ? 'ALTERED'
        : plannedBy(method, outcome),
    answers: () => current?.labels ?? [],
    settle: async () => {
      const back = undo;
      undo = undefined;
      await back?.();
    },
  };
}
