/**
 * Test support of the FIX-PROD-004 payment drills: a server of the suite on `127.0.0.1` that stands in
 * for the payment provider. The real Stripe adapter talks to it over real HTTP, so a lost connection, a
 * silent server and a repeated request are the real thing. It keeps what a provider keeps: the objects,
 * the idempotency keys (the same key answers the same object and moves nothing), and a list of the money
 * that moved. No request leaves the machine. Test-only: excluded from the build.
 *
 * It has one company account, `DRILL_ACCOUNT`, which finished its sign-up. An account is read whatever the mode
 * takes away from other reads, as long as the server can be reached: Fixora asks for it before it sends money.
 *
 * What it does not do as the real provider does: it does not look at the account a request names or at its
 * currency (every amount is in US dollars), and its search finds a new payment at once.
 */
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import type net from 'node:net';

import type { WireInteger } from '@fixora/money';

type Obj = Record<string, unknown>;

/**
 * What the provider does with a request.
 * - `answers`: takes it and answers.
 * - `busy`: 429, does not take it.
 * - `busy-after-taking`: 429 as well, but it took a request that changes something; every read fails with 503.
 * - `gateway-error`: something in front of the provider answers with a 503 page; the request was not taken.
 * - `cuts-after-taking`: takes a request that changes something, then the connection breaks; every read fails with 503.
 * - `silent-after-taking`: the same, but it never answers at all.
 *
 * One read is answered in the three `-after-taking` modes: the look at the charge just before a refund.
 * Without it the refund is not sent at all, and its lost answer could not be rehearsed.
 */
export type ProviderMode =
  | 'answers'
  | 'busy'
  | 'busy-after-taking'
  | 'gateway-error'
  | 'cuts-after-taking'
  | 'silent-after-taking';

/** Money (or a hold on a card) that moved at the provider: once per key, however often it was asked. */
export interface Movement {
  readonly kind: 'HOLD' | 'CHARGE' | 'REFUND' | 'PAYOUT';
  readonly amount: WireInteger;
  readonly key: string;
}

/**
 * What the provider does with the next refund it takes.
 * - `refused`: answers with an error and pays nothing.
 * - `refused-but-paid`: answers with an error, pays it all the same, and the refund it keeps names no request.
 * - `declined`: answers that the refund failed. `payDeclinedRefunds` pays it after all.
 */
export type NextRefund = 'refused' | 'refused-but-paid' | 'declined';

export interface PaymentProviderServer {
  mode: ProviderMode;
  /** Once, for the next refund that is asked for. */
  nextRefund: NextRefund | undefined;
  /** Every refund that was declined is paid after all, under the same name. */
  payDeclinedRefunds(): void;
  /** Every movement, oldest first. */
  readonly moved: readonly Movement[];
  /** The idempotency key of every request that asks for money, taken or not, oldest first. */
  readonly asked: readonly string[];
  /** How many reads the provider answered; those of a company's account are not counted. */
  reads(): number;
  /** Every payout that was sent reaches the bank. */
  payoutsArrive(): void;
  /** Requests this server does not know: a mistake of the suite, so it asserts that there is none. */
  readonly mistakes: readonly string[];
  /** Called once with the next request that moves money, after it moved and before the answer. */
  onNextTaken(hook: () => Promise<void>): void;
  /** The adapter's transport: the global `fetch`, with the provider's address replaced by this server's. */
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  /** Refuses every connection, and breaks the open ones. */
  cut(): Promise<void>;
  /** Listens again on the same port. */
  restore(): Promise<void>;
  close(): Promise<void>;
}

/** The provider's own fee on a charge; a test value. */
export const PROVIDER_FEE = 300;

/** The one company account the server knows: active, and paid out by hand only. */
export const DRILL_ACCOUNT = 'acct_Drill';

const id = (prefix: string): string => `${prefix}_${randomUUID().replaceAll('-', '')}`;
const seconds = (): number => Math.floor(Date.now() / 1000);

export async function createPaymentProviderServer(): Promise<PaymentProviderServer> {
  const objects = new Map<string, Obj>();
  /** What a key was used for, and what was answered: the same key never does something else. */
  const answersByKey = new Map<string, { readonly asked: string; readonly body: Obj }>();
  const moved: Movement[] = [];
  const asked: string[] = [];
  const mistakes: string[] = [];
  const declined: { refund: Obj; key: string }[] = [];
  const sockets = new Set<net.Socket>();
  let mode: ProviderMode = 'answers';
  let taken: (() => Promise<void>) | undefined;
  let nextRefund: NextRefund | undefined;
  let server: http.Server | undefined;
  let port = 0;
  let reads = 0;

  objects.set(DRILL_ACCOUNT, {
    id: DRILL_ACCOUNT,
    object: 'account',
    charges_enabled: true,
    payouts_enabled: true,
    details_submitted: true,
    requirements: {
      disabled_reason: null,
      currently_due: [],
      past_due: [],
      pending_verification: [],
    },
    settings: { payouts: { schedule: { interval: 'manual' } } },
  });

  const metadataOf = (form: URLSearchParams): Obj => ({
    fixora_operation_id: form.get('metadata[fixora_operation_id]'),
  });
  const keep = (object: Obj): Obj => {
    objects.set(String(object.id), object);
    return object;
  };
  const known = (key: string): Obj => {
    const found = objects.get(key);
    if (found === undefined) throw new Error(`payment provider server: no object ${key}`);
    return found;
  };
  const amountOf = (form: URLSearchParams, name = 'amount'): number => Number(form.get(name));

  /** What a changing request does the first time its key arrives. */
  function change(path: string, form: URLSearchParams, key: string): Obj {
    const move = (kind: Movement['kind'], amount: WireInteger): void => {
      moved.push(Object.freeze({ kind, amount, key }));
    };
    const capture = /^\/v1\/payment_intents\/(\w+)\/capture$/.exec(path)?.[1];
    if (capture !== undefined) {
      const amount = amountOf(form, 'amount_to_capture');
      move('CHARGE', amount);
      return keep({
        ...known(capture),
        status: 'succeeded',
        amount_capturable: 0,
        amount_received: amount,
        latest_charge: {
          id: id('ch'),
          object: 'charge',
          application_fee_amount:
            form.get('application_fee_amount') === null
              ? null
              : amountOf(form, 'application_fee_amount'),
          balance_transaction: {
            id: id('txn'),
            object: 'balance_transaction',
            fee_details: [{ amount: PROVIDER_FEE, currency: 'usd', type: 'stripe_fee' }],
          },
        },
      });
    }
    const amount = amountOf(form);
    const base = { amount, currency: 'usd', created: seconds(), metadata: metadataOf(form) };
    switch (path) {
      case '/v1/setup_intents':
        return keep({
          ...base,
          id: id('seti'),
          object: 'setup_intent',
          client_secret: id('drill'),
          status: 'requires_payment_method',
        });
      case '/v1/payment_intents':
        move('HOLD', amount);
        return keep({
          ...base,
          id: id('pi'),
          object: 'payment_intent',
          customer: form.get('customer'),
          status: 'requires_capture',
          amount_capturable: amount,
          amount_received: 0,
        });
      case '/v1/refunds': {
        const special = nextRefund;
        nextRefund = undefined;
        const paid = special === undefined || special === 'refused-but-paid';
        if (paid) move('REFUND', amount);
        const refund = {
          ...base,
          id: id('re'),
          object: 'refund',
          status: paid ? 'succeeded' : 'failed',
          payment_intent: form.get('payment_intent'),
          ...(special === 'refused-but-paid' ? { metadata: {} } : {}),
        };
        if (special !== 'refused') keep(refund);
        if (special === 'declined') declined.push({ refund, key });
        if (special === undefined || special === 'declined') return refund;
        return { error: { type: 'invalid_request_error', message: 'refused by the drill' } };
      }
      case '/v1/payouts':
        move('PAYOUT', amount);
        return keep({ ...base, id: id('po'), object: 'payout', status: 'pending' });
      default:
        throw new Error(`payment provider server: unexpected request ${path}`);
    }
  }

  function read(url: URL): Obj {
    const list = (kind: string): Obj => ({
      object: 'list',
      has_more: false,
      data: [...objects.values()].filter((one) => one.object === kind),
    });
    switch (url.pathname) {
      case '/v1/payment_intents/search': {
        const wanted = /'([0-9a-f-]{36})'$/.exec(url.searchParams.get('query') ?? '')?.[1];
        const { data } = list('payment_intent') as { data: { metadata: Obj }[] };
        return {
          object: 'search_result',
          has_more: false,
          data: data.filter((one) => one.metadata.fixora_operation_id === wanted),
        };
      }
      case '/v1/payment_intents': {
        const { data, ...rest } = list('payment_intent') as { data: Obj[] };
        const of = url.searchParams.get('customer');
        return { ...rest, data: data.filter((one) => of === null || one.customer === of) };
      }
      case '/v1/refunds': {
        const { data, ...rest } = list('refund') as { data: Obj[] };
        const of = url.searchParams.get('payment_intent');
        return { ...rest, data: data.filter((one) => of === null || one.payment_intent === of) };
      }
      case '/v1/payouts':
        return list('payout');
      case '/v1/disputes':
        return list('dispute');
      default:
        return known(url.pathname.split('/').at(-1) ?? '');
    }
  }

  async function answer(request: http.IncomingMessage, response: http.ServerResponse) {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const changes = request.method === 'POST';
    const key = String(request.headers['idempotency-key'] ?? '');
    const now = mode;
    const json = (status: number, body: Obj): void => {
      response.writeHead(status, { 'content-type': 'application/json', 'request-id': id('req') });
      response.end(JSON.stringify(body));
    };
    if (changes && url.pathname !== '/v1/setup_intents') asked.push(key);
    const tooBusy = (): void => {
      json(429, { error: { type: 'invalid_request_error', code: 'rate_limit', message: 'busy' } });
    };
    const ofAccount = !changes && url.pathname === `/v1/accounts/${DRILL_ACCOUNT}`;
    if (now === 'busy' && !ofAccount) {
      tooBusy();
      return;
    }
    const beforeRefund = !changes && url.searchParams.get('expand[0]') === 'latest_charge';
    const answersAnyway = ofAccount || beforeRefund;
    if (now === 'gateway-error' || (now !== 'answers' && !changes && !answersAnyway)) {
      response.writeHead(503, { 'content-type': 'text/html' });
      response.end('<html><body>503 Service Unavailable</body></html>');
      return;
    }
    if (!changes) {
      const found = read(url);
      if (!ofAccount) reads += 1;
      json(200, found);
      return;
    }
    const form = Buffer.concat(chunks).toString('utf8');
    const details = `${url.pathname}?${form}`;
    const earlier = answersByKey.get(key);
    if (earlier !== undefined && earlier.asked !== details) {
      const message = 'this key was used for other details';
      json(400, { error: { type: 'idempotency_error', message } });
      return;
    }
    let body = earlier?.body;
    if (body === undefined) {
      body = change(url.pathname, new URLSearchParams(form), key);
      answersByKey.set(key, { asked: details, body });
      const hook = taken;
      taken = undefined;
      await hook?.();
    }
    if (now === 'cuts-after-taking') {
      request.socket.destroy();
      return;
    }
    if (now === 'silent-after-taking') return;
    if (now === 'busy-after-taking') {
      tooBusy();
      return;
    }
    json('error' in body ? 400 : 200, body);
  }

  const restore = async (): Promise<void> => {
    if (server !== undefined) return;
    const next = http.createServer((request, response) => {
      answer(request, response).catch((error: unknown) => {
        mistakes.push(String(error));
        response.destroy();
      });
    });
    next.on('connection', (socket) => {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
    });
    await new Promise<void>((resolve, reject) => {
      next.once('error', reject);
      next.listen(port, '127.0.0.1', resolve);
    });
    port = (next.address() as net.AddressInfo).port;
    server = next;
  };
  const cut = async (): Promise<void> => {
    const current = server;
    if (current === undefined) return;
    server = undefined;
    const closed = new Promise<void>((resolve) =>
      current.close(() => {
        resolve();
      }),
    );
    for (const socket of sockets) socket.destroy();
    await closed;
  };
  await restore();
  return {
    get mode() {
      return mode;
    },
    set mode(next) {
      mode = next;
    },
    get nextRefund() {
      return nextRefund;
    },
    set nextRefund(next) {
      nextRefund = next;
    },
    payDeclinedRefunds() {
      for (const { refund, key } of declined.splice(0)) {
        refund.status = 'succeeded';
        moved.push(Object.freeze({ kind: 'REFUND', amount: Number(refund.amount), key }));
      }
    },
    moved,
    asked,
    mistakes,
    reads: () => reads,
    payoutsArrive() {
      for (const one of objects.values()) if (one.object === 'payout') one.status = 'paid';
    },
    onNextTaken(hook) {
      taken = hook;
    },
    fetch: (url, init) => {
      const target = new URL(url);
      target.protocol = 'http:';
      target.hostname = '127.0.0.1';
      target.port = String(port);
      return fetch(target, init);
    },
    cut,
    restore,
    close: cut,
  };
}
