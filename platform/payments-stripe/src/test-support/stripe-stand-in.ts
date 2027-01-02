import { randomUUID } from 'node:crypto';

import type { StripeFetch } from '../transport.js';

/**
 * TEST SUPPORT: a stand-in for the part of Stripe's test mode that the port suite run uses, so the run
 * itself is tested without a network. It keeps what it is asked to make. It is written from Stripe's
 * documentation and is **no evidence of Stripe's behaviour**; only the owner's run is.
 */
type Obj = Record<string, unknown>;
interface Intent extends Obj {
  id: string;
  status: string;
}

export interface StandIn {
  readonly fetch: StripeFetch;
  readonly sleep: (ms: number) => Promise<void>;
  /** Every id the stand-in gave out: none may be in the record. */
  readonly ids: string[];
  /** How the payouts of the account go now. */
  interval(): string;
}

export function stripeStandIn(
  options: {
    readonly account?: string;
    /** Whether a payout is marked paid while the run waits. */
    readonly payoutsArrive?: boolean;
    /** Whether a payout is marked paid at once, before it can be read or cancelled. */
    readonly paysAtOnce?: boolean;
    /** Shows a charged payment for every id that is asked for, also one nobody made. */
    readonly everyPaymentExists?: boolean;
    /** Changes an answer before it is sent back. */
    readonly change?: (path: string, body: Obj) => Obj;
  } = {},
): StandIn {
  const account = options.account ?? 'acct_1SignedUpCompany';
  const ids: string[] = [];
  const used = new Map<string, string>();
  const intents = new Map<string, Intent>();
  const refunds: Obj[] = [];
  const payouts: Obj[] = [];
  const customers: Obj[] = [];
  const companies: Obj[] = [{ id: account, details_submitted: true, metadata: {} }];
  const disputes: Obj[] = [];
  const cards = new Map<string, string>();
  let available = 0;
  let interval = 'manual';
  const created = 1_766_000_000;

  const make = (prefix: string): string => {
    const one = `${prefix}_${randomUUID().replaceAll('-', '').slice(0, 20)}`;
    ids.push(one);
    return one;
  };
  /** Paid for every later request; its creation still says that it waits. */
  const arrive = (payout: Obj): string => {
    payout.status = 'paid';
    return 'pending';
  };
  const list = (data: readonly Obj[]) => ({ object: 'list', data, has_more: false });
  class Refusal extends Error {
    constructor(
      readonly status: number,
      readonly body: Obj,
    ) {
      super('refused');
    }
  }
  const refuse = (status: number, code: string, type = 'invalid_request_error', extra = {}) =>
    new Refusal(status, {
      error: { type, code, message: `No such thing: ${account}`, ...extra },
    });
  const known = (id: string, status = 404): Intent => {
    const found = intents.get(id);
    if (found === undefined && options.everyPaymentExists === true) {
      return {
        id,
        object: 'payment_intent',
        status: 'succeeded',
        amount: 100,
        amount_received: 100,
        currency: 'usd',
        created,
      };
    }
    if (found === undefined) throw refuse(status, 'resource_missing');
    return found;
  };
  const company = (one: Obj): Obj => ({
    object: 'account',
    created,
    charges_enabled: one.details_submitted,
    payouts_enabled: one.details_submitted,
    requirements: {
      currently_due: [],
      disabled_reason: one.details_submitted === true ? null : 'requirements.past_due',
    },
    settings: { payouts: { schedule: { delay_days: 2, interval } } },
    ...one,
  });
  const chargeOf = (intent: Intent) => ({
    id: make('ch'),
    object: 'charge',
    amount: intent.amount,
    amount_captured: intent.amount_received,
    application_fee_amount: intent.fee ?? null,
    currency: 'usd',
    balance_transaction: null,
  });

  function answer(
    method: string,
    path: string,
    form: URLSearchParams,
    onAccount: string | null,
  ): Obj {
    const [, , kind = '', id = '', action = ''] = path.split('/');
    const amount = Number(form.get('amount'));
    const metadata = {
      fixora_operation_id: form.get('metadata[fixora_operation_id]') ?? undefined,
    };
    switch (kind) {
      case 'customers': {
        if (method === 'GET') return list(customers);
        const one = { id: make('cus'), object: 'customer', created, livemode: false, metadata };
        customers.push(one);
        return one;
      }
      case 'payment_methods': {
        const one = make('pm');
        cards.set(one, id);
        return { id: one, object: 'payment_method' };
      }
      case 'setup_intents':
        if (!customers.some((one) => one.id === form.get('customer'))) {
          throw refuse(400, 'resource_missing');
        }
        return {
          id: make('seti'),
          object: 'setup_intent',
          client_secret: `${make('seti')}_secret`,
          created,
          customer: form.get('customer'),
          livemode: false,
          status: 'requires_payment_method',
          usage: 'off_session',
          metadata,
        };
      case 'payment_intents': {
        if (method === 'GET' && id === '') {
          const of = [...intents.values()].filter((one) => one.customer === form.get('customer'));
          return list(of.reverse());
        }
        if (id === '') {
          if (!customers.some((one) => one.id === form.get('customer'))) {
            throw refuse(400, 'resource_missing');
          }
          const card = cards.get(form.get('payment_method') ?? '') ?? '';
          const manual = form.get('capture_method') === 'manual';
          const intent: Intent = {
            id: make('pi'),
            object: 'payment_intent',
            amount,
            amount_capturable: manual ? amount : 0,
            amount_received: manual ? 0 : amount,
            capture_method: form.get('capture_method'),
            created,
            currency: 'usd',
            customer: form.get('customer'),
            livemode: false,
            latest_charge: make('ch'),
            payment_method: form.get('payment_method'),
            status: manual ? 'requires_capture' : 'succeeded',
            metadata,
            card,
            fee: Number(form.get('application_fee_amount') ?? 0) || null,
          };
          if (form.get('confirm') !== 'true') {
            Object.assign(intent, {
              status: 'requires_confirmation',
              amount_capturable: 0,
              latest_charge: null,
            });
          } else if (card === 'pm_card_chargeCustomerFail') {
            throw refuse(402, 'card_declined', 'card_error', {
              payment_intent: { ...intent, status: 'requires_payment_method' },
            });
          }
          intents.set(intent.id, intent);
          if (card === 'pm_card_bypassPending') available += amount;
          const several = card === 'pm_card_createMultipleDisputes' ? 2 : 0;
          for (let n = 0; n < (card === 'pm_card_createDispute' ? 1 : several); n += 1) {
            disputes.push({
              id: make('dp'),
              object: 'dispute',
              status: 'needs_response',
              amount,
              currency: 'usd',
              payment_intent: intent.id,
            });
          }
          return intent;
        }
        const intent = known(id);
        if ((action === 'cancel' || action === 'capture') && intent.status !== 'requires_capture') {
          throw refuse(400, 'payment_intent_unexpected_state', 'invalid_request_error', {
            payment_intent: intent,
          });
        }
        if (action === 'cancel') {
          Object.assign(intent, { status: 'canceled', amount_capturable: 0, canceled_at: created });
        }
        if (action === 'capture') {
          const taken = Number(form.get('amount_to_capture'));
          Object.assign(intent, {
            status: 'succeeded',
            amount_capturable: 0,
            amount_received: taken,
            fee: Number(form.get('application_fee_amount') ?? 0) || null,
          });
        }
        const held = form.has('expand[0]') && intent.status === 'requires_capture';
        if (action !== 'capture' && (!form.has('expand[0]') || intent.status !== 'succeeded')) {
          // a hold not yet charged has a charge as well, and that says until when it is kept
          const card = { capture_before: Math.floor(Date.now() / 1000) + 7 * 24 * 60 * 60 };
          return held
            ? {
                ...intent,
                latest_charge: {
                  ...chargeOf(intent),
                  payment_method_details: { type: 'card', card },
                },
              }
            : intent;
        }
        const taken = chargeOf(intent);
        // Stripe gives an id where the request did not ask for the object
        return form.get('expand[0]') === 'latest_charge'
          ? { ...intent, latest_charge: { ...taken, balance_transaction: make('txn') } }
          : { ...intent, latest_charge: taken };
      }
      case 'refunds': {
        if (method === 'GET') {
          if (id === '') {
            return list(refunds.filter((one) => one.payment_intent === form.get('payment_intent')));
          }
          const found = refunds.find((one) => one.id === id) ?? {};
          found.status = 'succeeded';
          return found;
        }
        const intent = known(form.get('payment_intent') ?? '');
        if (form.has('refund_application_fee') && intent.fee === null) {
          throw new Refusal(400, { error: { type: 'invalid_request_error', message: 'no fee' } });
        }
        if (amount > Number(intent.amount)) {
          throw new Refusal(400, { error: { type: 'invalid_request_error', message: 'too much' } });
        }
        const one = {
          id: make('re'),
          object: 'refund',
          amount,
          created,
          currency: 'usd',
          payment_intent: intent.id,
          charge: intent.latest_charge,
          status:
            intent.card === 'pm_card_pendingRefund' || available < amount ? 'pending' : 'succeeded',
          metadata,
        };
        available -= amount;
        if (form.has('refund_application_fee')) {
          const share = Math.round((Number(intent.fee) * amount) / Number(intent.amount));
          intent.feeReturned = Number(intent.feeReturned ?? 0) + share;
        }
        refunds.unshift(one);
        return one;
      }
      case 'application_fees': {
        // Fixora's own fees: a request made on a company's account finds none
        const charged = [...intents.values()].filter(
          (one) => one.latest_charge === form.get('charge') && one.fee !== null,
        );
        return list(
          onAccount !== null
            ? []
            : charged.map((one) => ({
                id: make('fee'),
                object: 'application_fee',
                amount: one.fee,
                amount_refunded: one.feeReturned ?? 0,
                charge: one.latest_charge,
                currency: 'usd',
              })),
        );
      }
      case 'disputes': {
        if (method === 'GET') {
          return list(disputes.filter((one) => one.payment_intent === form.get('payment_intent')));
        }
        const found = disputes.find((one) => one.id === id) ?? {};
        if (form.get('evidence[uncategorized_text]') === 'winning_evidence') found.status = 'won';
        return found;
      }
      case 'balance':
        return { object: 'balance', available: [{ amount: available, currency: 'usd' }] };
      case 'balance_settings':
        if (onAccount === account) {
          interval = form.get('payments[payouts][schedule][interval]') ?? interval;
        }
        return {
          object: 'balance_settings',
          payments: {
            debit_negative_balances: true,
            payouts: {
              schedule: { interval: onAccount === account ? interval : 'manual' },
              status: 'enabled',
            },
            settlement_timing: { delay_days: 2 },
          },
        };
      case 'payouts': {
        if (method === 'GET' && id === '') {
          const status = form.get('status');
          return list(payouts.filter((one) => status === null || one.status === status));
        }
        if (id !== '') {
          const found = payouts.find((one) => one.id === id);
          if (found === undefined) throw refuse(404, 'resource_missing');
          if (action === 'cancel') {
            if (found.status !== 'pending') {
              throw new Refusal(400, { error: { type: 'invalid_request_error', message: 'paid' } });
            }
            found.status = 'canceled';
          }
          return found;
        }
        if (amount > available) throw refuse(400, 'balance_insufficient');
        available -= amount;
        const one = {
          id: make('po'),
          object: 'payout',
          amount,
          created,
          currency: 'usd',
          status: 'pending',
          metadata,
        };
        payouts.push(one);
        return options.paysAtOnce === true ? { ...one, status: arrive(one) } : one;
      }
      case 'account_links':
        if (!URL.canParse(form.get('refresh_url') ?? '')) throw refuse(400, 'url_invalid');
        return {
          object: 'account_link',
          created,
          expires_at: created + 300,
          url: `https://connect.stripe.com/setup/${make('link')}`,
        };
      case 'accounts': {
        if (id === '') return list(companies.map(company));
        const found = companies.find((one) => one.id === id);
        if (found === undefined) throw refuse(403, 'account_invalid');
        return company(found);
      }
      default:
        throw new Error(`stand-in: ${method} ${path}`);
    }
  }

  return {
    ids,
    interval: () => interval,
    sleep: () => {
      if (options.payoutsArrive !== false) {
        for (const one of payouts) if (one.status === 'pending') one.status = 'paid';
      }
      return Promise.resolve();
    },
    fetch: async (url, init) => {
      const { pathname, searchParams } = new URL(url);
      const headers = new Headers(init.headers);
      const method = init.method ?? 'GET';
      const body = typeof init.body === 'string' ? init.body : '';
      const onAccount = headers.get('stripe-account');
      const reply = (status: number, answered: Obj) =>
        Promise.resolve(
          new Response(JSON.stringify(answered), {
            status,
            headers: {
              'content-type': 'application/json',
              // a wrong key and an unknown company are refused without one (run of 2026-12-29)
              ...(status === 401 || status === 403 ? {} : { 'request-id': make('req') }),
            },
          }),
        );
      try {
        if (headers.get('authorization')?.includes('NoSuchKey') === true) {
          throw new Refusal(401, { error: { type: 'invalid_request_error', message: 'key' } });
        }
        if (onAccount !== null && !companies.some(({ id }) => id === onAccount)) {
          throw refuse(403, 'account_invalid');
        }
        if (`${searchParams.toString()}&${body}`.includes('fixora_port_suite_unknown')) {
          throw refuse(400, 'parameter_unknown');
        }
        const key = headers.get('idempotency-key');
        if (key !== null) {
          const request = `${pathname} ${body}`;
          if (used.has(key) && used.get(key) !== request) {
            throw new Refusal(400, { error: { type: 'idempotency_error', message: 'used' } });
          }
          used.set(key, request);
        }
        if (pathname.startsWith('/v2/')) {
          const asked = JSON.parse(body) as { identity: { country: string }; metadata: Obj };
          if (asked.identity.country !== 'US') {
            throw new Refusal(400, { error: { code: 'invalid_fields', message: 'country' } });
          }
          const one = { id: make('acct'), details_submitted: false, metadata: asked.metadata };
          companies.push(one);
          return await reply(200, {
            ...one,
            object: 'v2.core.account',
            applied_configurations: ['merchant'],
            created: '2026-12-29T10:00:00.000Z',
            dashboard: 'express',
            livemode: false,
          });
        }
        const said = answer(
          method,
          pathname,
          method === 'GET' ? searchParams : new URLSearchParams(body),
          onAccount,
        );
        return await reply(200, options.change?.(pathname, said) ?? said);
      } catch (error) {
        if (error instanceof Refusal) return reply(error.status, error.body);
        throw error;
      }
    },
  };
}
