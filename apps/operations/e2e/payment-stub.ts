import type {
  KeptHoldOptionsResponse,
  ReconciliationItemListResponse,
  RecoverCustomerRecordResponse,
  PayeeOnboardingAddressResponse,
  PayeeOnboardingResponse,
  PayeeSetupResponse,
  RecoverPayeeAccountResponse,
  StaffPaymentResponse,
  StaffPayoutResponse,
  UnreadableProviderEventListResponse,
} from '@fixora/api-client';

import type { ApiAnswer, ApiRequestView, MeAnswer } from './fixtures';

/**
 * A real-shaped stand-in for Commerce's staff payment routes (FIX-OPSW-008; rule R-1). It keeps state,
 * answers with the contract's envelopes and codes, and applies the server's rules where the screens
 * depend on them: the state each command needs, the expected version (the item's own for a close), the
 * fresh sign-in checked before the key is read, idempotency by key and body, the second person after a
 * dispute, a lost record that is looked for, confirmed or asked for again, and a release that stays
 * pending until the same request is sent again. It checks what it is
 * sent: the bearer, the `Idempotency-Key`, the closed body fields and the query; anything else is a
 * violation a test asserts is empty. It proves this app against the contract; it does not prove the
 * server or any provider.
 */

type Writable<T> = { -readonly [K in keyof T]: T[K] };
export type StubPayment = Writable<StaffPaymentResponse>;
export type StubPayout = Writable<StaffPayoutResponse>;
export type StubItem = StaffPaymentResponse['reconciliation_items'][number];
export type StubIntent = StaffPaymentResponse['intents'][number];
export type StubRelease = StaffPayoutResponse['release_requests'][number];

export const ME_ID = '11111111-1111-4111-8111-111111111111';
const NIL = '00000000-0000-4000-8000-000000000000';
const uuid = (n: number): string => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`;
export const paymentId = (n: number): string => uuid(9100 + n);
export const payoutId = (n: number): string => uuid(9200 + n);
export const itemId = (n: number): string => uuid(9300 + n);
export const operationId = (n: number): string => uuid(9400 + n);
export const caseId = (n: number): string => uuid(9500 + n);
export const COMPANY_ID = uuid(9600);
const PAYER_ID = uuid(9601);
const QUEUE_ID = uuid(9602);
const AT = '2026-12-20T10:00:00.000Z';
export const usd = (amount_minor: number) => ({ amount_minor, currency: 'USD' });

export const PAYMENT_KEYS = [
  'payment.staff-read',
  'payment.capture',
  'payment.refund',
  'payment.reconcile',
  'payout.evaluate',
  'payout.release',
  'payee.onboard',
  'ops-queue.read',
] as const;

export const meWith = (permissions: readonly string[]): MeAnswer => ({
  status: 200,
  body: {
    data: {
      registered: true,
      user_id: ME_ID,
      account_status: 'ACTIVE',
      version: 1,
      households: [],
      permissions: ['diagnostic.review.read', ...permissions],
    },
    meta: {},
  },
});
export const PAYMENTS_ME = meWith(PAYMENT_KEYS);

export const stubPayment = (n: number, overrides: Partial<StubPayment> = {}): StubPayment => ({
  id: paymentId(n),
  work_order_id: uuid(9700 + n),
  state: 'AUTHORIZED',
  version: 3,
  currency: 'USD',
  state_changed_at: AT,
  created_at: '2026-12-20T09:00:00.000Z',
  authorizations: [
    {
      id: uuid(9710 + n),
      sequence_number: 1,
      scope_version_id: uuid(9720 + n),
      amount: usd(30000),
      authorized_at: AT,
    },
  ],
  capture: null,
  refunds: [],
  requests: [],
  payer_user_id: PAYER_ID,
  payee_organization_id: COMPANY_ID,
  fee_splits: [],
  hold_release: null,
  hold_release_request: null,
  replaced_hold_releases: [],
  unfinished_work_charge: null,
  charge_difference: null,
  charge_in_doubt: false,
  dispute_return: null,
  dispute_left_aside: null,
  recorded_charge: false,
  kept_hold_decisions: [],
  reported_charge: null,
  intents: [],
  reconciliation_items: [],
  disputes: [],
  dispute_check: null,
  payouts: [],
  payouts_truncated: false,
  ...overrides,
});

export const stubPayout = (n: number, overrides: Partial<StubPayout> = {}): StubPayout => ({
  id: payoutId(n),
  payment_id: paymentId(n),
  payment_capture_id: uuid(9730 + n),
  payee_organization_id: COMPANY_ID,
  payee_share: usd(27000),
  processing_fee: usd(900),
  amount: usd(26100),
  state: 'HOLD',
  version: 3,
  state_changed_at: AT,
  created_at: AT,
  release_requests: [],
  way_out: null,
  way_out_refused: null,
  stuck_step: null,
  unmatched_dispute_open: false,
  set_up_by_user_ids: [],
  ...overrides,
});

export const stubItem = (n: number, overrides: Partial<StubItem> = {}): StubItem => ({
  about: 'PAYMENT',
  about_dispute: false,
  id: itemId(n),
  kind: 'DISPUTE_NOT_RECORDED',
  status: 'OPEN',
  difference: usd(0),
  detected_at: '2026-12-21T10:00:00.000Z',
  resolved_by_user_id: null,
  resolved_at: null,
  version: 1,
  ...overrides,
});

export const stubIntent = (n: number, overrides: Partial<StubIntent> = {}): StubIntent => ({
  operation_id: operationId(n),
  command: 'CapturePayment',
  amount: usd(30000),
  asked_by_user_id: ME_ID,
  asked_at: '2026-12-21T09:00:00.000Z',
  resolution: null,
  resolved_at: null,
  reconciliation_item_id: null,
  refund_id: null,
  provider_answer: { status: 'UNKNOWN', amount: null, needs_confirmation: false },
  provider_read: null,
  not_taken: null,
  not_taken_at: null,
  not_taken_by_user_id: null,
  refund_shown: null,
  ...overrides,
});

export const OTHER_STAFF_ID = uuid(9603);
export const stubRelease = (n: number, overrides: Partial<StubRelease> = {}): StubRelease => ({
  operation_id: operationId(n),
  asked_by_user_id: ME_ID,
  asked_at: '2026-12-21T09:00:00.000Z',
  resolution: null,
  resolved_at: null,
  reconciliation_item_id: null,
  provider_read: null,
  outcome_step: null,
  outcome: null,
  provider_answer: { status: 'NOT_ASKED', amount: null, needs_confirmation: false },
  ...overrides,
});

/** What the provider knows about one lost record, and what the server knows about its request. */
export interface LostAsk {
  /** The company of an onboarding item; absent for a customer record. */
  companyId?: string;
  /** What a look answers while the request is open. */
  look: RecoverCustomerRecordResponse['result'];
  /** When the provider made the one it shows. */
  madeAt?: string;
  /** What sending again answers; `RECORDED` stores the record. */
  repeat: RecoverCustomerRecordResponse['result'];
  windowOver?: boolean;
  /** The provider refused the request, so it is never sent again and its item may be closed at once. */
  refused?: boolean;
  /** The request has ended: the item may be closed. */
  ended?: boolean;
  /** The hosted setup address that comes with a stored repeat, once. */
  address?: string;
}

/** `mayEndUntaken`: not taken, and not to be sent again any more. */
const mayClose = ({ ended, look, windowOver, refused }: LostAsk): boolean =>
  ended === true || (look === 'NOT_TAKEN' && (windowOver === true || refused === true));

export interface Recorded {
  readonly method: string;
  readonly path: string;
  readonly query: Readonly<Record<string, string>>;
  readonly key: string | undefined;
  readonly body: unknown;
}

const err = (status: number, code: string, details: Record<string, unknown> = {}): ApiAnswer => ({
  status,
  body: {
    error: { code, message: 'SERVER PROSE THAT MUST NOT BE SHOWN', retryable: false, details },
  },
});
const ok = (data: unknown, status = 200): ApiAnswer => ({
  status,
  body: { data, meta: { request_id: NIL, correlation_id: NIL } },
});

interface Amount {
  readonly amount_minor: number;
  readonly currency: string;
}
const isOtherAmount = (seen: unknown, stored: Amount | undefined): boolean => {
  if (seen === undefined) return false;
  const { amount_minor: minor, currency } = seen as Amount;
  return minor !== stored?.amount_minor || currency !== stored.currency;
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const FIELDS: Readonly<Record<string, readonly string[]>> = {
  capture: ['expected_version', 'reason'],
  'capture-retry': ['expected_version', 'reason'],
  'capture-check': ['expected_version', 'reason'],
  refund: ['amount', 'expected_version', 'reason'],
  'payment-reconcile': ['action', 'expected_version', 'operation_id', 'reason'],
  resolve: ['expected_version', 'reason'],
  'dispute-check': ['expected_version', 'reason'],
  'resolve-loose': ['expected_version', 'reason'],
  'settle-outside': ['action', 'expected_version', 'reason'],
  'refund-retry': ['expected_version', 'reason'],
  'refund-withdraw': ['expected_version', 'reason'],
  'refund-given-back': ['amount', 'expected_version', 'given_back_on', 'reason', 'reference'],
  'refund-given-back-confirm': ['expected_version', 'reason'],
  'refund-given-back-withdraw': ['expected_version', 'reason'],
  'kept-free': ['expected_version', 'reason'],
  'kept-propose': ['amount', 'charged_for', 'evidence', 'expected_version', 'reason'],
  'kept-confirm': ['decision_id', 'expected_version', 'reason'],
  'kept-withdraw': ['decision_id', 'expected_version', 'reason'],
  evaluate: ['expected_version'],
  release: ['expected_version', 'reason'],
  'customer-record': ['action', 'expected_version', 'reason'],
  'payee-account': ['action', 'expected_version', 'reason'],
  retry: ['expected_version', 'reason'],
  repeat: ['expected_version', 'reason'],
  'start-again': ['expected_version', 'reason'],
  'payout-reconcile': ['action', 'expected_version', 'operation_id', 'reason'],
};
/** What the person who confirms had on the screen: the server compares it when it is sent. */
const SEEN: Readonly<Record<string, string>> = {
  'refund-given-back-confirm': 'amount',
  'kept-confirm': 'amount',
};
const ROUTES: readonly (readonly [string, RegExp])[] = [
  [
    'customer-record',
    /^\/api\/v1\/manage\/payments\/([0-9a-f-]{36})\/reconciliation-items\/([0-9a-f-]{36})\/customer-record$/,
  ],
  ['payee-account', /^\/api\/v1\/manage\/reconciliation-items\/([0-9a-f-]{36})\/payee-account$/],
  ['company-setup', /^\/api\/v1\/manage\/payees\/([0-9a-f-]{36})\/onboarding$/],
  ['setup-address', /^\/api\/v1\/manage\/payees\/([0-9a-f-]{36})\/onboarding-address$/],
  ['resolve-loose', /^\/api\/v1\/manage\/reconciliation-items\/([0-9a-f-]{36})\/resolve$/],
  ['settle-outside', /^\/api\/v1\/manage\/reconciliation-items\/([0-9a-f-]{36})\/settle-outside$/],
  ['capture', /^\/api\/v1\/manage\/payments\/([0-9a-f-]{36})\/capture\/v2$/],
  ['capture-retry', /^\/api\/v1\/manage\/payments\/([0-9a-f-]{36})\/capture\/retry$/],
  ['capture-check', /^\/api\/v1\/manage\/payments\/([0-9a-f-]{36})\/capture\/check-again$/],
  ['refund', /^\/api\/v1\/manage\/payments\/([0-9a-f-]{36})\/refunds$/],
  ['dispute-check', /^\/api\/v1\/manage\/payments\/([0-9a-f-]{36})\/disputes\/check$/],
  [
    'refund-retry',
    /^\/api\/v1\/manage\/payments\/([0-9a-f-]{36})\/refunds\/([0-9a-f-]{36})\/retry$/,
  ],
  [
    'refund-withdraw',
    /^\/api\/v1\/manage\/payments\/([0-9a-f-]{36})\/refunds\/([0-9a-f-]{36})\/withdraw$/,
  ],
  [
    'refund-given-back',
    /^\/api\/v1\/manage\/payments\/([0-9a-f-]{36})\/refunds\/([0-9a-f-]{36})\/outside-records$/,
  ],
  [
    // the record names its refund
    'refund-given-back-confirm',
    /^\/api\/v1\/manage\/payments\/([0-9a-f-]{36})\/refunds\/[0-9a-f-]{36}\/outside-records\/([0-9a-f-]{36})\/confirm$/,
  ],
  [
    'refund-given-back-withdraw',
    /^\/api\/v1\/manage\/payments\/([0-9a-f-]{36})\/refunds\/[0-9a-f-]{36}\/outside-records\/([0-9a-f-]{36})\/withdraw$/,
  ],
  ['kept-free', /^\/api\/v1\/manage\/payments\/([0-9a-f-]{36})\/kept-hold\/release$/],
  ['kept-propose', /^\/api\/v1\/manage\/payments\/([0-9a-f-]{36})\/kept-hold\/charge$/],
  ['kept-confirm', /^\/api\/v1\/manage\/payments\/([0-9a-f-]{36})\/kept-hold\/charge\/confirm$/],
  ['kept-withdraw', /^\/api\/v1\/manage\/payments\/([0-9a-f-]{36})\/kept-hold\/charge\/withdraw$/],
  ['payment-reconcile', /^\/api\/v1\/manage\/payments\/([0-9a-f-]{36})\/reconcile$/],
  [
    'resolve',
    /^\/api\/v1\/manage\/payments\/([0-9a-f-]{36})\/reconciliation-items\/([0-9a-f-]{36})\/resolve$/,
  ],
  ['evaluate', /^\/api\/v1\/manage\/payouts\/([0-9a-f-]{36})\/evaluate$/],
  ['release', /^\/api\/v1\/manage\/payouts\/([0-9a-f-]{36})\/release$/],
  ['repeat', /^\/api\/v1\/manage\/payouts\/([0-9a-f-]{36})\/repeat$/],
  ['start-again', /^\/api\/v1\/manage\/payouts\/([0-9a-f-]{36})\/start-again$/],
  ['retry', /^\/api\/v1\/manage\/payouts\/([0-9a-f-]{36})\/retry$/],
  ['payout-reconcile', /^\/api\/v1\/manage\/payouts\/([0-9a-f-]{36})\/reconcile$/],
];

/** Less than the hold: it is recorded as it is. */
export const REPORTED_AMOUNT = { amount_minor: 4500, currency: 'USD' };

/** OD-COM-002-06: whoever helped to set up the company does not send its payout. */
const setUpByMe = (payout: StubPayout): boolean =>
  (payout.set_up_by_user_ids ?? []).includes(ME_ID);

export class PaymentStub {
  payments: StubPayment[] = [];
  payouts: StubPayout[] = [];
  /** Items tied to no payment, listed beside the payments' own open items. */
  looseItems: StubItem[] = [];
  /** The reports of a loose item nobody could read (G-COM-006-3): the list shows ten of them. */
  unreadable: UnreadableProviderEventListResponse['events'] = [];
  /** What the provider's report behind an item is about, by the item's id (G-COM-004-9). */
  readonly providerRecords = new Map<
    string,
    ReconciliationItemListResponse['items'][number]['provider_record']
  >();
  /** The lost records, by the identifier of their item. */
  readonly lost = new Map<string, LostAsk>();
  truncated = false;
  cases: { id: string; subject_type: 'PAYMENT' | 'PAYOUT'; subject_id: string }[] = [];
  recentSignIn = true;
  /** The provider's answers are applied when a request is made; off: the outcome stays unknown. */
  providerAnswers = false;
  /** What the provider's list says that the bank gave back of a recorded charge, once it is checked. */
  bankGaveBack: StubIntent['amount'] | undefined = undefined;
  /** What the check leaves aside for a dispute that the provider does not show. */
  leftAside: StubIntent['amount'] | undefined = undefined;
  /** What the provider shows when the disputes are checked; none: the read was interrupted. */
  disputesShown: NonNullable<StubPayment['dispute_check']>['finding'] | undefined = 'ALL_WON';
  /** What the provider's own record shows about a refund whose request was closed. */
  refundRead: 'SUCCEEDED' | 'DECLINED' | 'NOTHING' = 'NOTHING';
  /** The provider paid another amount than Fixora asked for: two people are needed (G-COM-005-17). */
  refundPaidAmount: StubIntent['amount'] | undefined = undefined;
  /** The same about a charge or a hold whose request was closed. */
  requestRead: 'SUCCEEDED' | 'DECLINED' | 'NOTHING' = 'NOTHING';
  /** What the provider shows of a hold that was reported as charged; `null` for nothing clear. */
  reportedShows: 'GONE' | 'HELD' | 'CHARGED' | null = 'GONE';
  /** What the recorded charge is for; `ENDED`: the job ended, so nothing is measured (G-COM-005-16). */
  chargeIsFor: 'ENDED' | 'APPROVED_PRICE' | 'OTHER_PAYMENT' = 'ENDED';
  /** What the read of a refused release shows when it needs a second person (`REPORTED_AMOUNT` if charged). */
  releaseShows: 'GONE' | 'CHARGED' | null = null;
  /** The tries to charge carried different fees: the server lets nobody record the charge. */
  feesDiffer = false;
  /** The hold of another amount was reported as charged. */
  holdCharged = false;
  /** Something reported the refund as paid: it is not sent again. */
  refundReportedPaid = false;
  /** Nobody checked the earlier refund with the provider yet: no new one goes out. */
  refundNotChecked = false;
  /** Something reported a request that the provider's records had not shown (G-COM-002-16). */
  arrivedAfterAll = false;
  /** What the next question about the whole list of refunds finds. */
  refundListMatches = true;
  /** What a look at the list finds that Fixora never asked for. */
  refundInList: ReturnType<typeof usd> | undefined;
  /** The server's safety reads give no answer, so a release stays pending and is not sent. */
  safetyReadsFail = false;
  /** Who stated how an item ended outside Fixora, and whether this person asked for its money. */
  statedBy = OTHER_STAFF_ID;
  askedByMe = false;
  /** What the server says about the kept hold of payment 1; the proposal follows from the decisions. */
  keptHold: Partial<KeptHoldOptionsResponse> = {};
  /** Outside Production one person may do both steps. */
  onePersonMayDecide = false;
  ineligible: string[] = [];
  /** The precondition a repeat is refused for, although the last read offered it. */
  repeatRefused: string | undefined;
  /** The same for a payout that is started again. */
  startRefused: string | undefined;
  /** What the provider shows when a person asks about a payout. */
  readFinds: 'PAID' | 'FAILED' | 'NOTHING' = 'PAID';
  /** How many payouts that name no request the same list shows (G-COM-005-19). */
  unnamedPayouts = 0;
  /** Until when that list settles nothing, because the last attempt is too recent. */
  tooEarlyUntil: string | undefined;
  /** A report arrives before the finding is confirmed. */
  reportSinceRead = false;
  /** Another request of the payout may have paid too. */
  otherRequestUndecided = false;
  /** The server refuses to charge again, for this precondition. */
  captureRetryRefused: string | undefined;
  /** What the provider shows for a charge whose amount differed, when it is read again. */
  chargeShown: 'equal' | 'other' = 'other';
  /** The fee of the charge is recorded: its amounts agreed, whatever an item shows. */
  feeRecorded = false;
  /**
   * The server answers first and reads the provider later: the page's own re-read still shows the older
   * read, the next one shows the new. With `readsWait` it takes until the test says so.
   */
  readsWait = false;
  private readonly waitingReads: (() => void)[] = [];
  /** Every matching request gets this answer, before anything is done. */
  failAll: { match: RegExp; answer: ApiAnswer } | undefined;
  /** The answers to "Make a new setup address", in turn: an address, or the code of a refusal. */
  setupAddresses: string[] = [];
  /** How far the setup of the company is, and the answers to its start, in turn, as above. */
  companySetup: PayeeSetupResponse['state'] = 'HAS_ACCOUNT';
  setupStarts: string[] = [];
  /** Whether this environment makes setup addresses at all. */
  addressesAvailable = true;
  /** The command is done, and its answer is lost: the caller gets a 503 this many times. */
  loseAnswers = 0;
  readonly requests: Recorded[] = [];
  readonly violations: string[] = [];
  private readonly stored = new Map<string, { fingerprint: string; answer: ApiAnswer }>();
  private counter = 50;

  requestsTo(pattern: RegExp): Recorded[] {
    return this.requests.filter((r) => pattern.test(`${r.method} ${r.path}`));
  }

  payment(n: number): StubPayment {
    const found = this.payments.find((p) => p.id === paymentId(n));
    if (found === undefined) throw new Error('payment stub: no such payment');
    return found;
  }

  payout(n: number): StubPayout {
    const found = this.payouts.find((p) => p.id === payoutId(n));
    if (found === undefined) throw new Error('payment stub: no such payout');
    return found;
  }

  handler = (request: ApiRequestView): ApiAnswer | undefined => {
    const { method, path, query } = request;
    if (path === '/api/v1/me' || path === '/api/v1/manage/diagnostic-reviews') return undefined;
    const key = request.headers['idempotency-key'];
    this.requests.push({ method, path, query, key, body: request.body });
    if (!/^Bearer [A-Za-z0-9._-]+$/.test(request.headers.authorization ?? '')) {
      this.violations.push(`${method} ${path}: no bearer credential`);
    }
    if (this.failAll?.match.test(`${method} ${path}`) === true) return this.failAll.answer;
    const answer = method === 'GET' ? this.read(request) : this.write(request, key);
    if (answer === undefined) this.violations.push(`${method} ${path}: not a payment route`);
    if (method === 'POST' && this.loseAnswers > 0) {
      this.loseAnswers -= 1;
      return err(503, 'SERVICE_UNAVAILABLE');
    }
    return answer;
  };

  private read({ path, query }: ApiRequestView): ApiAnswer | undefined {
    if (path === '/api/v1/manage/reconciliation-items') {
      if (JSON.stringify(query) !== '{"status":"OPEN"}') {
        this.violations.push(`${path}: query ${JSON.stringify(query)}`);
      }
      const view = (item: StubItem, payment_id: string | null, payout_id: string | null) => ({
        id: item.id,
        kind: item.kind,
        status: item.status,
        difference: item.difference,
        detected_at: item.detected_at,
        version: item.version,
        payment_id,
        payout_id,
        payee_organization_id: this.lost.get(item.id)?.companyId ?? null,
        ...(item.kind === 'UNREADABLE_PROVIDER_EVENT'
          ? {
              unreadable_events: this.unreadable.slice(0, 10),
              unreadable_events_total: this.unreadable.length,
            }
          : { unreadable_events: [], unreadable_events_total: 0 }),
        provider_record: this.providerRecords.get(item.id) ?? null,
        ...(item.outside === undefined ? {} : { outside: item.outside }),
        ...(item.outside?.statement?.stands === true
          ? { waits_for_second_person: true as const }
          : {}),
      });
      return ok({
        items: [
          ...this.payments.flatMap((p) =>
            p.reconciliation_items
              .filter((i) => i.status === 'OPEN')
              .map((i) => view(i, p.id, null)),
          ),
          ...this.looseItems.filter((i) => i.status === 'OPEN').map((i) => view(i, null, null)),
        ],
        truncated: this.truncated,
      });
    }
    if (path === '/api/v1/manage/ops/queues') {
      return ok({
        queues: [
          {
            id: QUEUE_ID,
            queue_key: 'PAYMENT',
            open_case_count: this.cases.length,
            oldest_opened_at: null,
            my_case_count: 0,
            untaken_incident_count: 0,
            newest_untaken_incident_opened_at: null,
          },
        ],
      });
    }
    if (/^\/api\/v1\/manage\/reconciliation-items\/[0-9a-f-]{36}\/unreadable-events$/.test(path)) {
      const from = this.unreadable.findIndex((one) => one.event_id === query.after) + 1;
      const events = this.unreadable.slice(from, from + 50);
      return ok({
        events,
        total: this.unreadable.length,
        next_after: from + 50 < this.unreadable.length ? (events.at(-1)?.event_id ?? null) : null,
      });
    }
    if (path === `/api/v1/manage/ops/queues/${QUEUE_ID}/cases`) {
      return ok({
        queue: { id: QUEUE_ID, queue_key: 'PAYMENT' },
        cases: this.cases.map((c) => ({
          ...c,
          case_kind: 'PAYMENT',
          ops_queue_id: QUEUE_ID,
          state: 'OPEN',
          state_changed_at: AT,
          opened_at: AT,
          version: 1,
        })),
        has_more: false,
      });
    }
    if (Object.keys(query).length > 0) this.violations.push(`${path}: query`);
    const setup = /^\/api\/v1\/manage\/payees\/([^/]+)\/onboarding$/.exec(path);
    if (setup !== null) {
      return ok({
        payee_organization_id: setup[1] ?? '',
        state: this.companySetup,
        addresses_available: this.addressesAvailable,
      } satisfies PayeeSetupResponse);
    }
    const kept = /^\/api\/v1\/manage\/payments\/([^/]+)\/kept-hold$/.exec(path);
    if (kept !== null) {
      const found = this.payments.find((p) => p.id === kept[1]);
      return found === undefined ? err(404, 'COMMERCE_PAYMENT_NOT_FOUND') : ok(this.options(found));
    }
    const id = /^\/api\/v1\/manage\/(payments|payouts)\/([^/]+)$/.exec(path);
    if (id === null) return undefined;
    if (id[1] === 'payments') {
      const found = this.payments.find((p) => p.id === id[2]);
      if (found === undefined) return err(404, 'COMMERCE_PAYMENT_NOT_FOUND');
      const answer = ok({ ...found });
      if (!this.readsWait) this.finishReads();
      return answer;
    }
    const found = this.payouts.find((p) => p.id === id[2]);
    return found === undefined ? err(404, 'COMMERCE_PAYOUT_NOT_FOUND') : ok(found);
  }

  private write(request: ApiRequestView, key: string | undefined): ApiAnswer | undefined {
    const { path, body } = request;
    for (const [name, pattern] of ROUTES) {
      const match = pattern.exec(path);
      if (match === null) continue;
      // the pipeline checks the fresh sign-in before the key is read: nothing is stored
      if (!this.recentSignIn) return err(401, 'AUTH_RECENT_SIGN_IN_REQUIRED');
      if (name === 'customer-record' || name === 'payee-account') {
        // neither route reads an Idempotency-Key: the contract declares none
        if (key !== undefined) this.violations.push(`${path}: an Idempotency-Key`);
        return this.recover(name, match[1] ?? '', match[2], body as Record<string, unknown>);
      }
      if (name === 'company-setup') {
        if (key !== undefined) this.violations.push(`${path}: an Idempotency-Key`);
        return this.startSetup(match[1] ?? '', body as Record<string, unknown>);
      }
      if (name === 'setup-address') {
        if (key !== undefined) this.violations.push(`${path}: an Idempotency-Key`);
        return this.renew(match[1] ?? '', body as Record<string, unknown>);
      }
      if (key === undefined || !UUID.test(key)) {
        this.violations.push(`${path}: no Idempotency-Key`);
        return err(400, 'IDEMPOTENCY_KEY_REQUIRED');
      }
      const fields = body as Record<string, unknown>;
      const allowed = FIELDS[name] ?? [];
      const sent = Object.keys(fields).sort();
      const extra = sent.filter((f) => !allowed.includes(f));
      const confirmsRead =
        name.endsWith('-reconcile') &&
        ['CONFIRM', 'CONFIRM_NOT_TAKEN', 'RECORD_FOUND_REFUND', 'TAKE_BACK_FOUND_REFUND'].includes(
          String(fields.action),
        );
      // what is stated, or the statement that is confirmed or taken back
      const ends =
        name !== 'settle-outside'
          ? undefined
          : fields.action === 'STATE'
            ? 'finding'
            : 'statement_id';
      const seen = fields.action === 'CONFIRM' && ends !== undefined ? 'finding' : SEEN[name];
      if (
        (ends !== undefined && !sent.includes(ends)) ||
        allowed.some((f) => !sent.includes(f)) ||
        extra.some((f) => !(confirmsRead && f === 'provider_read_id') && f !== ends && f !== seen)
      ) {
        this.violations.push(`${path}: body fields ${JSON.stringify(sent)}`);
        return err(400, 'COMMERCE_REQUEST_INVALID', { fields: sent });
      }
      const reason = fields.reason;
      if (allowed.includes('reason')) {
        if (typeof reason !== 'string' || reason.trim() === '' || reason.length > 500) {
          this.violations.push(`${path}: a reason the server would refuse`);
        } else if (reason.includes('4111')) {
          return err(400, 'COMMERCE_REQUEST_INVALID', {
            fields: ['reason'],
            problem: 'REASON_LOOKS_LIKE_CARD_NUMBER',
          });
        }
      }
      const fingerprint = `${path}|${JSON.stringify(body)}`;
      const earlier = this.stored.get(key);
      if (earlier !== undefined) {
        if (earlier.fingerprint !== fingerprint) return err(409, 'IDEMPOTENCY_KEY_REUSED');
        // the stored answer, and the release is advanced again (review of #749)
        if (['release', 'retry', 'repeat', 'start-again'].includes(name))
          this.advance(match[1] ?? '');
        return { ...earlier.answer, headers: { 'idempotency-replayed': 'true' } };
      }
      const answer = this.run(name, match[1] ?? '', match[2] ?? '', fields);
      if (answer.status < 300) this.stored.set(key, { fingerprint, answer });
      return answer;
    }
    return undefined;
  }

  /**
   * `StartPayeeOnboarding`: `NO_ADDRESS` makes the account without one. A refusal leaves the state the server
   * would leave.
   */
  private startSetup(companyId: string, fields: Record<string, unknown>): ApiAnswer {
    const { reason } = fields;
    if (Object.keys(fields).join() !== 'reason' || typeof reason !== 'string' || !reason.trim()) {
      this.violations.push(`company-setup: body ${JSON.stringify(fields)}`);
    }
    if (this.companySetup === 'NOT_AVAILABLE' || this.companySetup === 'NEEDS_PERSON') {
      this.violations.push(`company-setup: a start while ${this.companySetup}`);
    }
    if (this.companySetup === 'HAS_ACCOUNT') return err(409, 'COMMERCE_PAYEE_ALREADY_ONBOARDED');
    const next = this.setupStarts.shift() ?? 'COMMERCE_PAYEE_ONBOARDING_UNAVAILABLE';
    if (next === 'AUTH_FORBIDDEN') return err(403, next);
    if (next === 'COMMERCE_PRECONDITION_NOT_MET')
      return err(409, next, { precondition: 'PAYOUT_SENT_BY_YOU' });
    if (next === 'COMMERCE_PAYEE_ONBOARDING_HELD') this.companySetup = 'NEEDS_PERSON';
    if (next === 'COMMERCE_PAYEE_ONBOARDING_UNAVAILABLE') this.companySetup = 'STARTED';
    if (next.startsWith('COMMERCE_')) return err(next.endsWith('_UNAVAILABLE') ? 503 : 409, next);
    this.companySetup = 'HAS_ACCOUNT';
    return ok(
      {
        payee_organization_id: companyId,
        provider: 'stripe',
        onboarding:
          next === 'NO_ADDRESS' ? null : { url: next, valid_until: '2026-12-25T11:00:00.000Z' },
      } satisfies PayeeOnboardingResponse,
      201,
    );
  }

  /** `RenewPayeeOnboardingAddress`: each request is answered anew, and nothing is kept of it. */
  private renew(companyId: string, fields: Record<string, unknown>): ApiAnswer {
    const { reason } = fields;
    if (Object.keys(fields).join() !== 'reason' || typeof reason !== 'string' || !reason.trim()) {
      this.violations.push(`setup-address: body ${JSON.stringify(fields)}`);
    }
    const next = this.setupAddresses.shift() ?? 'COMMERCE_PAYEE_NOT_ONBOARDED';
    if (next === 'AUTH_FORBIDDEN') return err(403, next);
    if (next.startsWith('COMMERCE_'))
      return err(/_(UNAVAILABLE|REFUSED)$/.test(next) ? 503 : 409, next);
    return ok(
      {
        payee_organization_id: companyId,
        onboarding: { url: next, valid_until: '2026-12-25T11:00:00.000Z' },
      } satisfies PayeeOnboardingAddressResponse,
      201,
    );
  }

  /** `RecoverCustomerRecord` and `RecoverPayeeAccount`, in the order of the server's own checks. */
  private recover(
    name: 'customer-record' | 'payee-account',
    first: string,
    inner: string | undefined,
    fields: Record<string, unknown>,
  ): ApiAnswer {
    const { action, reason, provider_created_at: seenAt } = fields;
    const wanted = ['action', 'expected_version', 'reason'];
    if (action === 'CONFIRM' && seenAt !== undefined) wanted.splice(2, 0, 'provider_created_at');
    if (
      JSON.stringify(Object.keys(fields).sort()) !== JSON.stringify(wanted) ||
      !['LOOK', 'CONFIRM', 'REPEAT'].includes(String(action))
    ) {
      this.violations.push(`${name}: body fields ${JSON.stringify(fields)}`);
      return err(400, 'COMMERCE_REQUEST_INVALID', { fields: Object.keys(fields) });
    }
    if (typeof reason !== 'string' || reason.trim() === '' || reason.length > 500) {
      this.violations.push(`${name}: a reason the server would refuse`);
    }
    const payment = inner === undefined ? undefined : this.payments.find((p) => p.id === first);
    if (inner !== undefined && payment === undefined) return err(404, 'COMMERCE_PAYMENT_NOT_FOUND');
    const id = inner ?? first;
    const item = (payment?.reconciliation_items ?? this.looseItems).find((i) => i.id === id);
    const ask = this.lost.get(id);
    const about = (inner === undefined) === (ask?.companyId !== undefined);
    if (item === undefined || (inner === undefined && !about)) {
      return err(404, 'COMMERCE_RECONCILIATION_ITEM_NOT_FOUND');
    }
    const refused = (why: string) =>
      err(409, 'COMMERCE_RECONCILIATION_NOT_APPLICABLE', { reason: why });
    if (fields.expected_version !== item.version) {
      return err(409, 'VERSION_CONFLICT', { current_version: item.version });
    }
    if (ask === undefined || !about) return refused('NOT_RECOVERABLE');
    if (item.status !== 'OPEN' || ask.ended === true) return refused('RESOLVED');
    if (item.kind !== 'PROVIDER_OUTCOME_UNKNOWN') return refused('NOT_RECOVERABLE');
    if (action === 'REPEAT' && ask.windowOver === true) {
      return err(409, 'COMMERCE_PRECONDITION_NOT_MET', { precondition: 'REPEAT_WINDOW_OVER' });
    }
    const answered = ask.look === 'ANSWERED';
    if (action === 'CONFIRM' && seenAt === undefined && !answered && ask.look !== 'NOT_TAKEN') {
      return err(400, 'COMMERCE_REQUEST_INVALID', { fields: ['provider_created_at'] });
    }
    const shown = ask.look === 'FOUND' ? (ask.madeAt ?? AT) : null;
    const result =
      action === 'REPEAT'
        ? ask.repeat
        : action === 'CONFIRM' && answered
          ? ask.repeat
          : action === 'CONFIRM' && shown !== null && seenAt === shown
            ? 'RECORDED'
            : ask.look;
    if (result === 'NOT_TAKEN' && action !== 'LOOK' && ask.refused === true) ask.ended = true;
    if (result === 'RECORDED' || (result === 'CONFLICT' && action !== 'LOOK')) {
      this.closeLost(item, payment, result === 'CONFLICT');
    }
    const common = {
      reconciliation_item_id: id,
      result,
      provider_created_at: result === 'FOUND' ? shown : null,
    };
    if (inner !== undefined) {
      return ok({ payment_id: first, ...common } satisfies RecoverCustomerRecordResponse);
    }
    const hosted = action === 'REPEAT' && result === 'RECORDED' ? ask.address : undefined;
    return ok({
      payee_organization_id: ask.companyId ?? NIL,
      ...common,
      onboarding:
        hosted === undefined ? null : { url: hosted, valid_until: '2026-12-25T11:00:00.000Z' },
    } satisfies RecoverPayeeAccountResponse);
  }

  /** A stored record closes the item; two different answers replace it with one that says so. */
  private closeLost(item: StubItem, payment: StubPayment | undefined, conflict: boolean): void {
    const closed: StubItem = {
      ...item,
      status: 'RESOLVED',
      resolved_by_user_id: ME_ID,
      resolved_at: AT,
      version: item.version + 1,
    };
    this.counter += 1;
    const replacement = stubItem(this.counter, {
      kind: 'PROVIDER_ANSWER_CONFLICT',
      about: item.about,
    });
    const items = (all: readonly StubItem[]): StubItem[] => [
      ...all.map((i) => (i === item ? closed : i)),
      ...(conflict ? [replacement] : []),
    ];
    if (payment === undefined) this.looseItems = items(this.looseItems);
    else payment.reconciliation_items = items(payment.reconciliation_items);
    const ask = this.lost.get(item.id);
    if (conflict && ask !== undefined) this.lost.set(replacement.id, { ...ask });
  }

  /** What the server does after its answer: the safety reads, then the provider. */
  private advance(id: string): void {
    const payout = this.payouts.find((p) => p.id === id);
    const latest = payout?.release_requests.at(-1);
    if (payout === undefined || latest?.resolution !== null) return;
    if (this.safetyReadsFail) return;
    const rest = payout.release_requests.slice(0, -1);
    payout.release_requests = [
      ...rest,
      {
        ...latest,
        provider_answer: { status: 'PENDING', amount: null, needs_confirmation: false },
        ...(this.providerAnswers ? { resolution: 'APPLIED' as const, resolved_at: AT } : {}),
      },
    ];
    if (this.providerAnswers) {
      payout.state = 'RELEASED';
      payout.version += 1;
    }
  }

  private readonly waiting = (view: Record<string, unknown>): ApiAnswer =>
    ok({ ...view, request: { operation_id: operationId(this.counter), status: 'WAITING' } }, 202);

  private run(name: string, id: string, inner: string, fields: Record<string, unknown>): ApiAnswer {
    if (/^(evaluate|release|retry|repeat|start-again|payout-reconcile)$/.test(name)) {
      return this.runPayout(name, id, fields);
    }
    if (name === 'resolve-loose') return this.resolveLoose(id, fields);
    if (name === 'settle-outside') return this.settleOutside(id, fields);
    const payment = this.payments.find((p) => p.id === id);
    if (payment === undefined) return err(404, 'COMMERCE_PAYMENT_NOT_FOUND');
    if (name === 'resolve') return this.resolve(payment, inner, fields);
    if (fields.expected_version !== payment.version) {
      return err(409, 'VERSION_CONFLICT', { current_version: payment.version });
    }
    this.counter += 1;
    if (name.startsWith('kept-')) return this.decideKeptHold(name, payment, fields);
    if (name === 'capture') {
      if (payment.state !== 'AUTHORIZED') return err(409, 'COMMERCE_INVALID_STATE_TRANSITION');
      const amount = payment.authorizations.at(-1)?.amount ?? usd(0);
      payment.state = this.providerAnswers ? 'CAPTURED' : 'CAPTURE_PENDING';
      payment.version += this.providerAnswers ? 2 : 1;
      if (this.providerAnswers) payment.capture = { id: uuid(9800), amount, captured_at: AT };
      payment.intents = [
        ...payment.intents,
        stubIntent(this.counter, {
          amount,
          ...(this.providerAnswers
            ? {
                resolution: 'APPLIED' as const,
                resolved_at: AT,
                provider_answer: {
                  status: 'CONFIRMED' as const,
                  amount,
                  needs_confirmation: false,
                },
              }
            : {}),
        }),
      ];
      return this.waiting({ payment });
    }
    if (name === 'dispute-check') {
      if (payment.state !== 'DISPUTED' && payment.dispute_return?.undecided !== true) {
        return err(409, 'COMMERCE_RECONCILIATION_NOT_APPLICABLE', { reason: 'NOT_DISPUTED' });
      }
      const answer = ok({ payment: { ...payment } }, 202);
      // the read follows the answer
      if (this.disputesShown !== undefined) {
        payment.dispute_check = {
          finding: this.disputesShown,
          allows_payout: this.disputesShown === 'ALL_WON',
          checked_at: `2026-12-22T1${String(this.counter % 10)}:00:00.000Z`,
        };
        if (payment.dispute_return !== null && this.bankGaveBack !== undefined) {
          payment.dispute_return = { undecided: false, amount: { ...this.bankGaveBack } };
        }
        payment.dispute_left_aside = this.leftAside ?? null;
      }
      return answer;
    }
    if (name === 'capture-retry') {
      if (payment.state !== 'CAPTURE_PENDING') {
        return err(409, 'COMMERCE_OPERATION_NOT_ALLOWED_IN_STATE');
      }
      const proven = payment.intents
        .filter((i) => i.command === 'CapturePayment')
        .every((i) => i.resolution === 'RECONCILIATION' && i.provider_answer.status === 'DECLINED');
      const precondition = this.captureRetryRefused ?? (proven ? undefined : 'DECLINE_NOT_PROVEN');
      if (precondition !== undefined) {
        return err(409, 'COMMERCE_PRECONDITION_NOT_MET', { precondition });
      }
      payment.version += 1;
      payment.reconciliation_items = payment.reconciliation_items.map((i) =>
        i.status === 'OPEN'
          ? { ...i, status: 'RESOLVED' as const, resolved_by_user_id: ME_ID, resolved_at: AT }
          : i,
      );
      payment.intents = [
        ...payment.intents,
        stubIntent(this.counter, {
          amount: payment.authorizations.at(-1)?.amount ?? usd(0),
          asked_at: '2026-12-21T12:00:00.000Z',
        }),
      ];
      return this.waiting({ payment });
    }
    if (name === 'capture-check') {
      if (!this.amountDiffers(payment)) {
        return err(409, 'COMMERCE_RECONCILIATION_NOT_APPLICABLE', { reason: 'NOTHING_TO_CHECK' });
      }
      const request = { payment_capture_id: payment.capture?.id ?? NIL, status: 'WAITING' };
      const answer = ok({ payment: { ...payment }, request }, 202);
      // the read follows the answer
      if (this.chargeShown === 'equal') this.setUpPayout(payment);
      return answer;
    }
    const asksForMoney = ['refund', 'refund-retry', 'refund-given-back'].includes(name);
    if (asksForMoney && this.judgedByMe(payment)) {
      return err(409, 'COMMERCE_PRECONDITION_NOT_MET', { precondition: 'SECOND_PERSON_NEEDED' });
    }
    if (name === 'refund') {
      if (payment.state !== 'CAPTURED' && payment.state !== 'PARTIALLY_REFUNDED') {
        return err(409, 'COMMERCE_OPERATION_NOT_ALLOWED_IN_STATE');
      }
      const amount = fields.amount as { amount_minor: number; currency: string };
      if (amount.amount_minor > (payment.capture?.amount.amount_minor ?? 0)) {
        return err(409, 'COMMERCE_AMOUNT_NOT_ALLOWED', { rule: 'REFUND_EXCEEDS_REFUNDABLE' });
      }
      payment.version += 1;
      payment.refunds = [
        ...payment.refunds,
        {
          id: uuid(9810 + this.counter),
          payment_id: payment.id,
          amount,
          status: 'REQUESTED',
          requested_at: AT,
          completed_at: null,
        },
      ];
      payment.intents = [
        ...payment.intents,
        stubIntent(this.counter, {
          command: 'RefundPayment',
          amount,
          refund_id: uuid(9810 + this.counter),
        }),
      ];
      return this.waiting({ payment, refund_id: uuid(9810 + this.counter) });
    }
    if (name === 'refund-retry' || name === 'refund-withdraw') {
      return this.moveRefund(name, payment, inner);
    }
    if (name === 'refund-given-back') return this.writeGivenBack(payment, inner, fields);
    if (name === 'refund-given-back-confirm') return this.confirmGivenBack(payment, inner, fields);
    if (name === 'refund-given-back-withdraw') return this.withdrawGivenBack(payment, inner);
    const release = payment.hold_release_request;
    if (release && release.operation_id === fields.operation_id && release.resolution !== null) {
      return this.reconcileRefusedRelease(payment, release, fields);
    }
    const intent = payment.intents.find((i) => i.operation_id === fields.operation_id);
    if (intent === undefined) return err(404, 'COMMERCE_INTENT_NOT_FOUND');
    // neither step is for the payer: not the question, not the confirmation
    if (payment.payer_user_id === ME_ID) return err(403, 'COMMERCE_ACTOR_NOT_PERMITTED');
    const refused = (reason: string) =>
      err(409, 'COMMERCE_RECONCILIATION_NOT_APPLICABLE', { reason });
    const refund = payment.refunds.find((r) => r.id === intent.refund_id);
    if (
      refund !== undefined &&
      (refund.in_question === true ||
        (intent.resolution === 'RECONCILIATION' && refund.status === 'REQUESTED'))
    ) {
      return this.reconcileClosedRefund(payment, refund, intent, fields);
    }
    if (fields.action === 'READ' && payment.refund_list_operation_id === intent.operation_id) {
      if (this.refundInList !== undefined) {
        payment.found_refunds = [
          {
            id: uuid(9870 + this.counter),
            operation_id: intent.operation_id,
            amount: this.refundInList,
            read_at: AT,
            read_by_user_id: ME_ID,
          },
        ];
      } else if (this.refundListMatches) delete payment.refund_list_operation_id;
      return this.waiting({ payment });
    }
    if (fields.action === 'CONFIRM_NOT_TAKEN') return this.endUnarrived(payment, intent, fields);
    if (fields.action === 'RECORD_FOUND_REFUND') {
      const one = payment.found_refunds?.find((f) => f.id === fields.provider_read_id);
      if (one === undefined) return refused('READ_REPLACED');
      if (one.read_by_user_id === ME_ID) return refused('SECOND_PERSON_NEEDED');
      if (payment.failed_found_refunds !== undefined) return refused('RECORDED_REFUND_FAILED');
      delete payment.found_refunds;
      payment.refunds = [
        ...payment.refunds,
        {
          id: uuid(9890 + this.counter),
          payment_id: payment.id,
          amount: one.amount,
          status: 'COMPLETED',
          requested_at: AT,
          completed_at: AT,
        },
      ];
      payment.state = 'PARTIALLY_REFUNDED';
      payment.version += 1;
      return ok({ payment, result: 'APPLIED' });
    }
    if (fields.action === 'TAKE_BACK_FOUND_REFUND') {
      const look = payment.failed_found_refunds?.find((f) => f.id === fields.provider_read_id);
      if (look === undefined) return refused('READ_REPLACED');
      if ([look.read_by_user_id, look.recorded_by_user_id].includes(ME_ID)) {
        return refused('SECOND_PERSON_NEEDED');
      }
      delete payment.failed_found_refunds;
      payment.refunds = payment.refunds.map((r) =>
        r.id === look.refund_id
          ? { ...r, status: 'REQUESTED', completed_at: null, failed_at: AT, taken_back: true }
          : r,
      );
      payment.state = 'CAPTURED';
      payment.version += 1;
      return ok({ payment, result: 'APPLIED' });
    }
    const waits =
      (intent.command === 'CapturePayment' && payment.state === 'CAPTURE_PENDING') ||
      (intent.command === 'AuthorizePayment' && payment.state === 'AUTHORIZATION_PENDING');
    if (waits && intent.resolution === 'RECONCILIATION') {
      return this.reconcileClosedRequest(payment, intent, fields);
    }
    const reported = payment.reported_charge;
    if (reported !== null && reported.operation_id === intent.operation_id) {
      if (fields.action === 'READ') {
        this.readProvider(payment, intent.operation_id, this.requestRead);
        payment.reported_charge = {
          ...reported,
          read_by_user_id: ME_ID,
          shown: this.reportedShows,
          charged_amount: this.reportedShows === 'CHARGED' ? { ...REPORTED_AMOUNT } : null,
        };
        return this.waiting({ payment });
      }
      if (reported.read_by_user_id === ME_ID) return refused('SECOND_PERSON_NEEDED');
      payment.reported_charge = null;
      // a false report leaves the kept hold for staff to decide about
      if (payment.state === 'AUTH_FAILED' || reported.shown === 'CHARGED') {
        this.closeItems(payment, itemId(1));
      }
      if (reported.shown === 'CHARGED') {
        payment.version += 1;
        payment.state = 'CAPTURED';
        payment.capture = { id: uuid(9800), amount: { ...REPORTED_AMOUNT }, captured_at: AT };
        payment.charge_difference = this.recordedAs(intent.amount);
        payment.dispute_return = { undecided: false, amount: usd(0) };
        payment.recorded_charge = true;
      }
      return ok({ payment, result: 'APPLIED' });
    }
    if (intent.resolution !== null) return refused('RESOLVED');
    const replace = (change: Partial<StubIntent>): void => {
      payment.intents = payment.intents.map((i) => (i === intent ? { ...i, ...change } : i));
    };
    if (fields.action === 'SEND_AGAIN') {
      const { status } = intent.provider_answer;
      if (
        intent.command === 'AuthorizePayment' ||
        (status !== 'NOT_APPLIED' && status !== 'NOT_ASKED')
      ) {
        return refused('NOTHING_TO_SEND');
      }
      if (this.refundNotChecked) {
        return err(409, 'COMMERCE_PRECONDITION_NOT_MET', {
          precondition: 'EARLIER_REFUND_NOT_CHECKED',
        });
      }
      replace({
        provider_answer: { status: 'IN_PROGRESS', amount: null, needs_confirmation: false },
      });
      return this.waiting({ payment });
    }
    if (fields.action === 'READ') {
      // the first question found nothing, so the hold itself is read
      if (intent.provider_read !== null) {
        this.readProvider(payment, intent.operation_id, this.requestRead);
        return this.waiting({ payment });
      }
      replace({
        provider_answer: { status: 'CONFIRMED', amount: intent.amount, needs_confirmation: true },
      });
      return this.waiting({ payment });
    }
    if (!intent.provider_answer.needs_confirmation) return refused('NOTHING_TO_CONFIRM');
    replace({ resolution: 'APPLIED', resolved_at: AT });
    payment.state = 'CAPTURED';
    payment.version += 1;
    payment.capture = { id: uuid(9800), amount: intent.amount, captured_at: AT };
    return ok({ payment, result: 'APPLIED' });
  }

  private options(payment: StubPayment): KeptHoldOptionsResponse {
    const held = payment.authorizations.at(-1)?.amount ?? null;
    const waits = payment.kept_hold_decisions.find((d) => d.status === 'PROPOSED');
    const mine = waits?.proposed_by_user_id === ME_ID;
    return {
      payment_id: payment.id,
      payment_version: payment.version,
      held,
      limit: held,
      release_refusal: waits === undefined ? null : 'DECISION_OPEN',
      charge_refusal: waits === undefined ? null : 'DECISION_OPEN',
      records: [
        { kind: 'MATERIAL', id: uuid(9900), recorded_at: AT, label: 'P trap' },
        { kind: 'VISIT', id: uuid(9901), recorded_at: AT, label: null },
      ],
      proposal:
        waits === undefined
          ? null
          : {
              decision: waits,
              reason: 'The old trap was removed and a new one fitted',
              proposed_by_you: mine,
              confirm_refusal: mine && !this.onePersonMayDecide ? 'SECOND_PERSON_NEEDED' : null,
            },
      ...this.keptHold,
    };
  }

  /** The decision about a kept hold, in the order of the server's own checks. */
  private decideKeptHold(
    name: string,
    payment: StubPayment,
    fields: Record<string, unknown>,
  ): ApiAnswer {
    const refused = (precondition: string) =>
      err(409, 'COMMERCE_PRECONDITION_NOT_MET', { precondition });
    const decision = {
      id: uuid(9910 + this.counter),
      proposed_by_user_id: ME_ID,
      proposed_at: AT,
      decided_by_user_id: null,
      decided_at: null,
      ended_at: null,
    };
    const waits = payment.kept_hold_decisions.find((d) => d.status === 'PROPOSED');
    const replace = (change: Partial<StubPayment['kept_hold_decisions'][number]>): void => {
      payment.kept_hold_decisions = payment.kept_hold_decisions.map((d) =>
        d === waits ? { ...d, ...change } : d,
      );
    };
    if (name === 'kept-free') {
      if (waits !== undefined) return refused('DECISION_OPEN');
      payment.version += 1;
      payment.kept_hold_decisions = [
        { ...decision, outcome: 'RELEASE', status: 'DECIDED', charge: null, decided_at: AT },
      ];
      payment.hold_release = 'PENDING';
      this.closeItems(payment, itemId(1));
      return this.waiting({ payment });
    }
    if (name === 'kept-propose') {
      const amount = fields.amount as { amount_minor: number; currency: string };
      const held = payment.authorizations.at(-1)?.amount ?? usd(0);
      if (amount.amount_minor > held.amount_minor) {
        return err(409, 'COMMERCE_AMOUNT_NOT_ALLOWED', { rule: 'CHARGE_ABOVE_LIMIT' });
      }
      const charge = {
        amount,
        held,
        limit: held,
        charged_for: fields.charged_for as 'WORK',
        evidence: fields.evidence as { kind: 'VISIT'; id: string },
      };
      payment.kept_hold_decisions = [
        ...payment.kept_hold_decisions,
        { ...decision, outcome: 'CHARGE', status: 'PROPOSED', charge },
      ];
      return ok({ payment, decision_id: decision.id });
    }
    if (waits === undefined || waits.id !== fields.decision_id) return refused('DECISION_ENDED');
    if (name === 'kept-withdraw') {
      replace({ status: 'WITHDRAWN', ended_at: AT });
      return ok({ payment, decision_id: waits.id });
    }
    if (waits.proposed_by_user_id === ME_ID && !this.onePersonMayDecide) {
      return refused('SECOND_PERSON_NEEDED');
    }
    if (isOtherAmount(fields.amount, waits.charge?.amount)) return refused('AMOUNT_NOT_AS_SEEN');
    replace({ status: 'DECIDED', decided_by_user_id: ME_ID, decided_at: AT });
    payment.state = 'CAPTURE_PENDING';
    payment.version += 1;
    this.closeItems(payment, itemId(1));
    payment.intents = [
      ...payment.intents,
      stubIntent(this.counter, { amount: waits.charge?.amount ?? usd(0) }),
    ];
    return this.waiting({ payment, decision_id: waits.id });
  }

  private readonly amountDiffers = (payment: StubPayment): boolean =>
    !this.feeRecorded &&
    payment.payouts.length === 0 &&
    payment.reconciliation_items.some(
      (i) => i.kind === 'PAYOUT_NOT_CREATED' && i.difference.amount_minor !== 0,
    );

  private setUpPayout(payment: StubPayment): void {
    const { id, amount, version, state_changed_at } = stubPayout(1);
    payment.payouts = [{ id, amount, version, state: 'NOT_ELIGIBLE', state_changed_at }];
    payment.reconciliation_items = payment.reconciliation_items.map((i) =>
      i.kind === 'PAYOUT_NOT_CREATED' && i.status === 'OPEN'
        ? { ...i, status: 'RESOLVED' as const, resolved_by_user_id: ME_ID, resolved_at: AT }
        : i,
    );
  }

  /** `ResolveUnmatchedReconciliationItem`: the version is checked before the status, as the server does. */
  /** Two people end an alert about money (FIX-COM-005 box 4): `statedBy` is who stated it. */
  private settleOutside(id: string, fields: Record<string, unknown>): ApiAnswer {
    const refused = (reason: string) =>
      err(409, 'COMMERCE_RECONCILIATION_NOT_APPLICABLE', { reason });
    const payment = this.payments.find((p) => p.reconciliation_items.some((i) => i.id === id));
    const item = (payment?.reconciliation_items ?? this.looseItems).find((i) => i.id === id);
    if (item === undefined) return err(404, 'COMMERCE_RECONCILIATION_ITEM_NOT_FOUND');
    if (fields.expected_version !== item.version) {
      return err(409, 'VERSION_CONFLICT', { current_version: item.version });
    }
    if (item.status !== 'OPEN') return refused('RESOLVED');
    if (item.outside === undefined) return refused('ONE_PERSON_CLOSES');
    const waits = item.outside.statement;
    let next: StubItem;
    if (fields.action === 'STATE') {
      if (waits?.stands === true) return refused('ALREADY_STATED');
      this.counter += 1;
      this.statedBy = ME_ID;
      const finding = fields.finding as NonNullable<typeof waits>['finding'];
      const statement = { id: operationId(this.counter), finding, stated_at: AT, stands: true };
      next = { ...item, outside: { statement } };
    } else {
      if (waits === null || fields.statement_id !== waits.id) return refused('STATEMENT_REPLACED');
      if (fields.action === 'WITHDRAW') {
        if (this.statedBy !== ME_ID) return refused('NOT_YOUR_STATEMENT');
        next = { ...item, outside: { statement: null } };
      } else {
        if (!waits.stands) return refused('STATEMENT_VOID');
        if (this.statedBy === ME_ID) return refused('SECOND_PERSON_NEEDED');
        if (fields.finding !== undefined && fields.finding !== waits.finding) {
          return refused('FINDING_NOT_AS_SEEN');
        }
        if (this.askedByMe) return refused('OWN_ACT');
        const closed = { status: 'RESOLVED', resolved_by_user_id: ME_ID, resolved_at: AT } as const;
        const rest: Omit<StubItem, 'outside'> & { outside?: unknown } = { ...item };
        delete rest.outside;
        next = { ...(rest as Omit<StubItem, 'outside'>), ...closed };
      }
    }
    next = { ...next, version: item.version + 1 };
    const swap = (items: readonly StubItem[]) => items.map((i) => (i === item ? next : i));
    if (payment === undefined) this.looseItems = swap(this.looseItems);
    else payment.reconciliation_items = swap(payment.reconciliation_items);
    return ok({
      reconciliation_item: {
        id,
        kind: next.kind,
        status: next.status,
        resolved_at: next.resolved_at,
        version: next.version,
        statement: next.outside?.statement ?? null,
      },
    });
  }

  private resolveLoose(id: string, fields: Record<string, unknown>): ApiAnswer {
    const refused = (reason: string) =>
      err(409, 'COMMERCE_RECONCILIATION_NOT_APPLICABLE', { reason });
    if (this.payments.some((p) => p.reconciliation_items.some((i) => i.id === id))) {
      return refused('NOT_UNMATCHED');
    }
    const item = this.looseItems.find((i) => i.id === id);
    if (item === undefined) return err(404, 'COMMERCE_RECONCILIATION_ITEM_NOT_FOUND');
    const ask = this.lost.get(id);
    if (!item.kind.startsWith('UNMATCHED_') && ask === undefined) return refused('NOT_UNMATCHED');
    if (fields.expected_version !== item.version) {
      return err(409, 'VERSION_CONFLICT', { current_version: item.version });
    }
    if (item.status !== 'OPEN') return refused('RESOLVED');
    if (ask !== undefined && !mayClose(ask)) return refused('INTENT_OPEN');
    const closed: StubItem = {
      ...item,
      status: 'RESOLVED',
      resolved_by_user_id: ME_ID,
      resolved_at: AT,
      version: item.version + 1,
    };
    this.looseItems = this.looseItems.map((i) => (i === item ? closed : i));
    const { id: closedId, kind, status, resolved_by_user_id, resolved_at, version } = closed;
    return ok({
      reconciliation_item: {
        id: closedId,
        kind,
        status,
        resolved_by_user_id,
        resolved_at,
        version,
      },
    });
  }

  /** A refund the provider declined is sent again, or one that was never sent is withdrawn. */
  private moveRefund(name: string, payment: StubPayment, id: string): ApiAnswer {
    const refund = payment.refunds.find((r) => r.id === id);
    if (refund === undefined) return err(404, 'COMMERCE_REFUND_NOT_FOUND');
    const refused = (precondition: string) =>
      err(409, 'COMMERCE_PRECONDITION_NOT_MET', { precondition });
    const request = payment.intents.find((i) => i.refund_id === id);
    if (refund.status !== 'REQUESTED' || refund.failed_at !== undefined) {
      return refused('REFUND_NOT_REQUESTED');
    }
    const sent = request?.provider_answer.status !== 'NOT_ASKED';
    if (name === 'refund-withdraw' && sent) return refused('REFUND_SENT');
    if (name === 'refund-retry' && this.refundReportedPaid) return refused('REFUND_REPORTED_PAID');
    if (name === 'refund-retry' && this.refundNotChecked) {
      return refused('EARLIER_REFUND_NOT_CHECKED');
    }
    payment.version += 1;
    payment.refunds = payment.refunds.map((r) => (r === refund ? { ...r, failed_at: AT } : r));
    this.closeItems(payment, request?.reconciliation_item_id);
    if (name === 'refund-withdraw') return ok({ payment, refund_id: id });
    const next = uuid(9810 + this.counter);
    payment.refunds = [
      ...payment.refunds,
      {
        id: next,
        payment_id: payment.id,
        amount: refund.amount,
        status: 'REQUESTED',
        requested_at: AT,
        completed_at: null,
      },
    ];
    payment.intents = [
      ...payment.intents,
      stubIntent(this.counter, {
        command: 'RefundPayment',
        amount: refund.amount,
        refund_id: next,
      }),
    ];
    return this.waiting({ payment, refund_id: next });
  }

  /** G-COM-005-40: money of a refund given back another way, written down by the person who is signed in. */
  private writeGivenBack(
    payment: StubPayment,
    id: string,
    fields: Record<string, unknown>,
  ): ApiAnswer {
    const refund = payment.refunds.find((r) => r.id === id);
    if (refund === undefined) return err(404, 'COMMERCE_REFUND_NOT_FOUND');
    const amount = fields.amount as StubIntent['amount'];
    const refused = (precondition: string) =>
      err(409, 'COMMERCE_PRECONDITION_NOT_MET', { precondition });
    if (refund.not_paid !== 'OWED') return refused('REFUND_NOT_OWED');
    const owed = refund.still_owed_amount ?? refund.amount;
    if (amount.amount_minor > owed.amount_minor) return refused('MORE_THAN_OWED');
    const record = {
      id: uuid(9850 + this.counter),
      standing: 'WAITING' as const,
      amount,
      given_back_on: String(fields.given_back_on),
      reference: String(fields.reference),
      proposed_by_user_id: ME_ID,
      proposed_at: AT,
      confirmed_by_user_id: null,
      confirmed_at: null,
      withdrawn_by_user_id: null,
      withdrawn_at: null,
    };
    const earlier = (refund.outside_records ?? []).map((r) =>
      r.standing === 'WAITING' ? { ...r, standing: 'REPLACED' as const } : r,
    );
    payment.version += 1;
    payment.refunds = payment.refunds.map((r) =>
      r === refund ? { ...r, outside_records: [...earlier, record] } : r,
    );
    return ok({ payment, refund_id: id });
  }

  private confirmGivenBack(
    payment: StubPayment,
    recordId: string,
    fields: Record<string, unknown>,
  ): ApiAnswer {
    const refund = payment.refunds.find((r) => r.outside_records?.some((o) => o.id === recordId));
    const record = refund?.outside_records?.find((o) => o.id === recordId);
    const refused = (precondition: string) =>
      err(409, 'COMMERCE_PRECONDITION_NOT_MET', { precondition });
    if (refund === undefined || record?.standing !== 'WAITING') {
      return refused('OUTSIDE_RECORD_REPLACED');
    }
    if (record.proposed_by_user_id === ME_ID) return refused('SECOND_PERSON_NEEDED');
    if (isOtherAmount(fields.amount, record.amount)) return refused('AMOUNT_NOT_AS_SEEN');
    const { still_owed_amount: owed = refund.amount, ...rest } = refund;
    const left = owed.amount_minor - record.amount.amount_minor;
    const next: StubPayment['refunds'][number] = {
      ...rest,
      ...(left === 0
        ? { not_paid: 'CLOSED', covered: true, given_back: true }
        : { not_paid: 'OWED', still_owed_amount: { ...owed, amount_minor: left } }),
      given_back_outside: [
        ...(refund.given_back_outside ?? []),
        { amount: record.amount, given_back_on: record.given_back_on },
      ],
      outside_records: (refund.outside_records ?? []).map((o) =>
        o === record
          ? { ...o, standing: 'CONFIRMED', confirmed_by_user_id: ME_ID, confirmed_at: AT }
          : o,
      ),
    };
    payment.version += 1;
    payment.refunds = payment.refunds.map((r) => (r === refund ? next : r));
    if (left === 0) {
      const request = payment.intents.find((i) => i.refund_id === refund.id);
      this.closeItems(payment, request?.reconciliation_item_id);
    }
    return ok({ payment, refund_id: refund.id });
  }

  private withdrawGivenBack(payment: StubPayment, recordId: string): ApiAnswer {
    const refund = payment.refunds.find((r) => r.outside_records?.some((o) => o.id === recordId));
    const record = refund?.outside_records?.find((o) => o.id === recordId);
    if (refund === undefined || record?.standing !== 'WAITING') {
      return err(409, 'COMMERCE_PRECONDITION_NOT_MET', { precondition: 'OUTSIDE_RECORD_REPLACED' });
    }
    const taken = { withdrawn_by_user_id: ME_ID, withdrawn_at: AT };
    payment.version += 1;
    payment.refunds = payment.refunds.map((r) =>
      r === refund
        ? {
            ...r,
            outside_records: (r.outside_records ?? []).map((o) =>
              o === record ? { ...o, standing: 'WITHDRAWN' as const, ...taken } : o,
            ),
          }
        : r,
    );
    return ok({ payment, refund_id: refund.id });
  }

  /** What the server states about a recorded charge of `REPORTED_AMOUNT` where `authorized` was authorized. */
  private recordedAs(authorized: StubIntent['amount']): StubPayment['charge_difference'] {
    if (this.chargeIsFor === 'ENDED') return null;
    const { amount_minor: charged, currency } = REPORTED_AMOUNT;
    const owed =
      this.chargeIsFor === 'OTHER_PAYMENT'
        ? charged
        : Math.max(charged - authorized.amount_minor, 0);
    return {
      reason: this.chargeIsFor,
      authorized: { ...authorized },
      owed_back: { amount_minor: owed, currency },
      dispute_undecided: false,
      other_payment_charged: false,
    };
  }

  /** Stored after the page read the payment once more (`readsWait`). */
  private readProvider(
    payment: StubPayment,
    operation: string,
    found: NonNullable<StubIntent['provider_read']>['found'],
    refund_shown: StubIntent['refund_shown'] = null,
    failed: Partial<Pick<StubIntent, 'refund_failed'>> = {},
  ): void {
    const provider_read = { id: uuid(9950 + this.counter), found, read_at: AT };
    const store = (): void => {
      payment.intents = payment.intents.map((i) =>
        i.operation_id === operation ? { ...i, provider_read, refund_shown, ...failed } : i,
      );
    };
    this.waitingReads.push(store);
  }

  finishReads(): void {
    for (const store of this.waitingReads.splice(0)) store();
  }

  /** A request that never arrived: ended by another person than the one who asked (G-COM-002-16). */
  private endUnarrived(
    payment: StubPayment,
    intent: StubIntent,
    fields: Record<string, unknown>,
  ): ApiAnswer {
    const refused = (reason: string) =>
      err(409, 'COMMERCE_RECONCILIATION_NOT_APPLICABLE', { reason });
    const read = intent.not_taken?.read ?? null;
    if (read?.nothing_taken !== true) return refused('NOTHING_TO_CONFIRM');
    if (fields.provider_read_id !== read.id) return refused('READ_REPLACED');
    if (read.read_by_user_id === ME_ID) return refused('SECOND_PERSON_NEEDED');
    if (this.arrivedAfterAll) return refused('REPORT_DISAGREES');
    payment.intents = payment.intents.map((i) =>
      i === intent
        ? { ...i, resolution: 'RECONCILIATION', resolved_at: AT, not_taken: null, not_taken_at: AT }
        : i,
    );
    payment.version += 1;
    if (intent.command === 'AuthorizePayment' || read.hold_gone) payment.state = 'AUTH_FAILED';
    this.closeItems(payment, intent.reconciliation_item_id);
    return ok({ payment, result: 'APPLIED' });
  }

  /** A refund whose request was closed: asked about, then recorded as paid by naming the read. */
  private reconcileClosedRefund(
    payment: StubPayment,
    refund: StubPayment['refunds'][number],
    intent: StubIntent,
    fields: Record<string, unknown>,
  ): ApiAnswer {
    if (fields.action === 'READ') {
      this.readProvider(
        payment,
        intent.operation_id,
        this.refundRead,
        this.refundRead !== 'SUCCEEDED'
          ? null
          : {
              amount: this.refundPaidAmount ?? intent.amount,
              needs_second_person: this.refundPaidAmount !== undefined,
              read_by_user_id: ME_ID,
            },
        // recorded as paid, and failed since (G-COM-005-37)
        refund.in_question === true && this.refundRead === 'DECLINED'
          ? { refund_failed: { read_by_user_id: ME_ID } }
          : {},
      );
      return this.waiting({ payment });
    }
    if (fields.provider_read_id !== intent.provider_read?.id) {
      return err(409, 'COMMERCE_RECONCILIATION_NOT_APPLICABLE', { reason: 'READ_REPLACED' });
    }
    const { refund_failed: failed, ...rest } = intent;
    if (failed !== undefined) {
      if (failed.read_by_user_id === ME_ID) {
        return err(409, 'COMMERCE_RECONCILIATION_NOT_APPLICABLE', {
          reason: 'SECOND_PERSON_NEEDED',
        });
      }
      const { id, payment_id, amount, requested_at } = refund;
      payment.version += 1;
      payment.state = 'CAPTURED';
      payment.refunds = payment.refunds.map((r) =>
        r === refund
          ? {
              id,
              payment_id,
              amount,
              requested_at,
              status: 'REQUESTED' as const,
              completed_at: null,
              not_paid: 'OWED' as const,
            }
          : r,
      );
      payment.intents = payment.intents.map((i) =>
        i === intent
          ? { ...rest, resolution: 'RECONCILIATION' as const, resolved_at: AT, not_taken_at: AT }
          : i,
      );
      this.closeItems(payment, intent.reconciliation_item_id);
      return ok({ payment, result: 'APPLIED' });
    }
    const shown = intent.refund_shown;
    if (shown?.needs_second_person === true && shown.read_by_user_id === ME_ID) {
      return err(409, 'COMMERCE_RECONCILIATION_NOT_APPLICABLE', { reason: 'SECOND_PERSON_NEEDED' });
    }
    const given = shown?.amount ?? refund.amount;
    payment.version += 1;
    payment.state = 'PARTIALLY_REFUNDED';
    payment.refunds = payment.refunds.map((r) =>
      r === refund
        ? {
            // recorded as paid: it is no longer given up
            id: r.id,
            payment_id: r.payment_id,
            amount: given,
            status: 'COMPLETED' as const,
            requested_at: r.requested_at,
            completed_at: AT,
            ...(given.amount_minor === r.amount.amount_minor ? {} : { asked_amount: r.amount }),
          }
        : r,
    );
    this.closeItems(payment, intent.reconciliation_item_id);
    return ok({ payment, result: 'APPLIED' });
  }

  /** The hold of an ended job that the provider refused to free: read, then recorded as gone. */
  private reconcileRefusedRelease(
    payment: StubPayment,
    release: NonNullable<StubPayment['hold_release_request']>,
    fields: Record<string, unknown>,
  ): ApiAnswer {
    if (fields.action === 'READ') {
      const provider_read = {
        id: uuid(9950 + this.counter),
        found: this.requestRead,
        read_at: AT,
      };
      this.waitingReads.push(() => {
        payment.hold_release_request = { ...release, provider_read };
        if (this.releaseShows === null) return;
        payment.reported_charge = {
          operation_id: release.operation_id,
          read_by_user_id: ME_ID,
          shown: this.releaseShows,
          charged_amount: this.releaseShows === 'CHARGED' ? { ...REPORTED_AMOUNT } : null,
        };
      });
      return this.waiting({ payment });
    }
    const byTwo = payment.reported_charge;
    if (byTwo?.read_by_user_id === ME_ID) {
      return err(409, 'COMMERCE_RECONCILIATION_NOT_APPLICABLE', { reason: 'SECOND_PERSON_NEEDED' });
    }
    payment.reported_charge = null;
    if (byTwo?.shown === 'CHARGED') {
      payment.version += 1;
      payment.state = 'CAPTURED';
      payment.hold_release = null;
      payment.capture = { id: uuid(9800), amount: { ...REPORTED_AMOUNT }, captured_at: AT };
      this.closeItems(payment, release.reconciliation_item_id);
      return ok({ payment, result: 'APPLIED' });
    }
    if (release.provider_read?.found === 'SUCCEEDED') {
      payment.version += 1;
      payment.state = 'CAPTURED';
      payment.hold_release = null;
      payment.capture = { id: uuid(9800), amount: release.amount, captured_at: AT };
      this.closeItems(payment, release.reconciliation_item_id);
      return ok({ payment, result: 'APPLIED' });
    }
    if (release.provider_read?.found !== 'DECLINED') {
      return err(409, 'COMMERCE_RECONCILIATION_NOT_APPLICABLE', { reason: 'NOTHING_TO_CONFIRM' });
    }
    payment.version += 1;
    payment.state = 'CREATED';
    payment.hold_release = 'RELEASED';
    this.closeItems(payment, release.reconciliation_item_id);
    return ok({ payment, result: 'APPLIED' });
  }

  /** A charge or a hold whose request was closed: asked about, then settled by naming the read. */
  private reconcileClosedRequest(
    payment: StubPayment,
    intent: StubIntent,
    fields: Record<string, unknown>,
  ): ApiAnswer {
    const refused = (reason: string) =>
      err(409, 'COMMERCE_RECONCILIATION_NOT_APPLICABLE', { reason });
    if (fields.action === 'READ') {
      this.readProvider(payment, intent.operation_id, this.requestRead);
      return this.waiting({ payment });
    }
    const read = intent.provider_read;
    if (read === null) return refused('NOTHING_TO_CONFIRM');
    if (fields.provider_read_id !== read.id) return refused('READ_REPLACED');
    const charge = intent.command === 'CapturePayment';
    // a hold that is gone ends its payment, also one that waits for its charge (G-COM-005-14)
    const gone = read.found === 'DECLINED';
    if (!gone && !(charge && read.found === 'SUCCEEDED')) return refused('NOTHING_TO_CONFIRM');
    const judged = payment.reconciliation_items.some(
      (i) => i.kind === 'PROVIDER_ANSWER_CONFLICT' && i.resolved_by_user_id === ME_ID,
    );
    if (gone && this.holdCharged) return refused('CHARGE_REPORTED');
    if (!gone && this.feesDiffer) return refused('FEES_DIFFER');
    if (judged) return refused('SECOND_PERSON_NEEDED');
    payment.version += 1;
    payment.state = gone ? 'AUTH_FAILED' : 'CAPTURED';
    if (!gone) payment.capture = { id: uuid(9800), amount: intent.amount, captured_at: AT };
    this.closeItems(payment, intent.reconciliation_item_id);
    return ok({ payment, result: 'APPLIED' });
  }

  /** This person confirmed that an earlier refund paid nothing, and it is not given back (OD-COM-002-05). */
  private judgedByMe(payment: StubPayment): boolean {
    return payment.refunds.some(
      (r) =>
        r.completed_at === null &&
        r.given_back !== true &&
        payment.intents.some((i) => i.refund_id === r.id && i.not_taken_by_user_id === ME_ID),
    );
  }

  private closeItems(payment: StubPayment, id: string | null | undefined): void {
    payment.reconciliation_items = payment.reconciliation_items.map((i) =>
      i.id === id && i.status === 'OPEN'
        ? {
            ...i,
            status: 'RESOLVED' as const,
            resolved_by_user_id: ME_ID,
            resolved_at: AT,
            version: i.version + 1,
          }
        : i,
    );
  }

  private resolve(payment: StubPayment, id: string, fields: Record<string, unknown>): ApiAnswer {
    const item = payment.reconciliation_items.find((i) => i.id === id);
    if (item === undefined) return err(404, 'COMMERCE_RECONCILIATION_ITEM_NOT_FOUND');
    if (fields.expected_version !== item.version) {
      return err(409, 'VERSION_CONFLICT', { current_version: item.version });
    }
    const ask = this.lost.get(id);
    if (ask !== undefined && !mayClose(ask)) {
      return err(409, 'COMMERCE_RECONCILIATION_NOT_APPLICABLE', { reason: 'INTENT_OPEN' });
    }
    if (item.difference.amount_minor !== 0 && this.amountDiffers(payment)) {
      return err(409, 'COMMERCE_RECONCILIATION_NOT_APPLICABLE', { reason: 'AMOUNT_DIFFERS' });
    }
    const closed: StubItem = {
      ...item,
      status: 'RESOLVED',
      resolved_by_user_id: ME_ID,
      resolved_at: AT,
      version: item.version + 1,
    };
    payment.reconciliation_items = payment.reconciliation_items.map((i) =>
      i === item ? closed : i,
    );
    return ok({ payment, reconciliation_item: closed });
  }

  private runPayout(name: string, id: string, fields: Record<string, unknown>): ApiAnswer {
    const payout = this.payouts.find((p) => p.id === id);
    if (payout === undefined) return err(404, 'COMMERCE_PAYOUT_NOT_FOUND');
    if (fields.expected_version !== payout.version) {
      return err(409, 'VERSION_CONFLICT', { current_version: payout.version });
    }
    if (name !== 'evaluate' && name !== 'payout-reconcile' && setUpByMe(payout)) {
      return err(409, 'COMMERCE_PRECONDITION_NOT_MET', { precondition: 'PAYEE_SET_UP_BY_YOU' });
    }
    if (name === 'evaluate') {
      if (payout.state !== 'NOT_ELIGIBLE') return err(409, 'COMMERCE_INVALID_STATE_TRANSITION');
      const eligible = this.ineligible.length === 0;
      if (eligible) {
        payout.state = 'HOLD';
        payout.version += 2;
      }
      return ok({ payout, eligibility: { eligible, reasons: this.ineligible, rule: null } });
    }
    if (name === 'release' || name === 'retry') {
      if (payout.state !== (name === 'release' ? 'HOLD' : 'FAILED')) {
        return err(409, 'COMMERCE_INVALID_STATE_TRANSITION');
      }
      if (this.ineligible.length > 0) {
        return err(409, 'COMMERCE_PAYOUT_NOT_ELIGIBLE', { reasons: this.ineligible });
      }
      const payment = this.payments.find((p) => p.id === payout.payment_id);
      if (
        payment?.reconciliation_items.some(
          (i) => i.kind.startsWith('DISPUTE_') && i.resolved_by_user_id === ME_ID,
        ) === true
      ) {
        return err(409, 'COMMERCE_PRECONDITION_NOT_MET', { precondition: 'SECOND_PERSON_NEEDED' });
      }
      this.counter += 1;
      payout.state = 'RELEASE_PENDING';
      payout.version += 1;
      payout.release_requests = [...payout.release_requests, stubRelease(this.counter)];
      const answer = this.waiting({ payout: { ...payout } });
      this.advance(id);
      return answer;
    }
    const latest = payout.release_requests.at(-1);
    if (name === 'repeat') {
      const refused = (precondition: string): ApiAnswer =>
        err(409, 'COMMERCE_PRECONDITION_NOT_MET', { precondition });
      if (this.repeatRefused !== undefined) return refused(this.repeatRefused);
      if (payout.way_out !== 'SEND_SAME_AGAIN' || latest === undefined) {
        return refused('REPEAT_NOT_APPLICABLE');
      }
      if (latest.asked_by_user_id === ME_ID) return refused('SECOND_PERSON_NEEDED');
      if (this.ineligible.length > 0) {
        return err(409, 'COMMERCE_PAYOUT_NOT_ELIGIBLE', { reasons: this.ineligible });
      }
      // the version does not move, and the request is open again
      payout.way_out = null;
      payout.release_requests = [
        ...payout.release_requests.slice(0, -1),
        { ...latest, resolution: null, resolved_at: null, reconciliation_item_id: null },
      ];
      const answer = this.waiting({ payout: { ...payout } });
      this.advance(id);
      return answer;
    }
    if (name === 'start-again') {
      const refused = (precondition: string): ApiAnswer =>
        err(409, 'COMMERCE_PRECONDITION_NOT_MET', { precondition });
      if (payout.state !== 'RELEASE_PENDING') {
        return err(409, 'COMMERCE_OPERATION_NOT_ALLOWED_IN_STATE');
      }
      if (this.ineligible.length > 0) {
        return err(409, 'COMMERCE_PAYOUT_NOT_ELIGIBLE', { reasons: this.ineligible });
      }
      if (this.startRefused !== undefined) return refused(this.startRefused);
      if (payout.stuck_step !== 'START_NEW') return refused('EARLIER_REQUEST_UNDECIDED');
      // the state stays; the version moves, and the replaced request keeps its record
      this.counter += 1;
      payout.version += 1;
      payout.stuck_step = null;
      payout.release_requests = [...payout.release_requests, stubRelease(this.counter)];
      const answer = this.waiting({ payout: { ...payout } });
      this.advance(id);
      return answer;
    }
    const undecided = payout.release_requests.find(
      (one) => one.operation_id === fields.operation_id && one.outcome_step !== null,
    );
    if (undecided !== undefined) return this.settleUndecided(payout, undecided, fields);
    if (latest === undefined || latest.operation_id !== fields.operation_id) {
      return err(404, 'COMMERCE_INTENT_NOT_FOUND');
    }
    if (fields.action === 'READ') {
      payout.release_requests = [
        ...payout.release_requests.slice(0, -1),
        {
          ...latest,
          provider_read: {
            id: uuid(9900),
            found: this.readFinds,
            read_at: AT,
            read_by_user_id: null,
          },
        },
      ];
      if (payout.stuck_step !== null) {
        payout.stuck_step = this.readFinds === 'NOTHING' ? 'ASK_PROVIDER' : 'CONFIRM_FOUND';
      }
      return this.waiting({ payout });
    }
    if (fields.provider_read_id !== latest.provider_read?.id) {
      return err(409, 'COMMERCE_RECONCILIATION_NOT_APPLICABLE', { reason: 'READ_REPLACED' });
    }
    if (this.reportSinceRead) {
      this.reportSinceRead = false;
      payout.stuck_step = 'ASK_PROVIDER';
      return err(409, 'COMMERCE_RECONCILIATION_NOT_APPLICABLE', { reason: 'REPORT_SINCE_READ' });
    }
    payout.state = latest.provider_read?.found === 'FAILED' ? 'FAILED' : 'PAID';
    payout.version += 1;
    payout.stuck_step = null;
    return ok({ payout, result: 'APPLIED' });
  }

  /** Two people settle a request whose reports contradict each other (G-COM-005-19). */
  private settleUndecided(
    payout: StubPayout,
    request: StubRelease,
    fields: Record<string, unknown>,
  ): ApiAnswer {
    const change = (to: Partial<StubRelease>) => {
      payout.release_requests = payout.release_requests.map((one) =>
        one.operation_id === request.operation_id ? { ...one, ...to } : one,
      );
    };
    const refused = (reason: string): ApiAnswer =>
      err(409, 'COMMERCE_RECONCILIATION_NOT_APPLICABLE', { reason });
    if (fields.action === 'READ') {
      const found = this.readFinds;
      change({
        provider_read: {
          id: uuid(9901),
          found,
          read_at: AT,
          read_by_user_id: ME_ID,
          ...(this.unnamedPayouts > 0 && { unnamed_payouts: this.unnamedPayouts }),
          ...(this.tooEarlyUntil !== undefined && { too_early_until: this.tooEarlyUntil }),
        },
        outcome_step: found === 'NOTHING' ? 'ASK_PROVIDER' : 'CONFIRM_FOUND',
      });
      return this.waiting({ payout });
    }
    const read = request.provider_read;
    if (read === null || fields.provider_read_id !== read.id) return refused('READ_REPLACED');
    if (read.read_by_user_id === ME_ID) return refused('SECOND_PERSON_NEEDED');
    if (this.otherRequestUndecided) return refused('OTHER_REQUEST_UNDECIDED');
    change({ outcome_step: null, outcome: read.found === 'PAID' ? 'PAID' : 'NOT_PAID' });
    if (read.found === 'PAID') payout.state = 'PAID';
    else if (request.operation_id === payout.release_requests.at(-1)?.operation_id) {
      payout.state = 'FAILED';
    }
    payout.version += 1;
    return ok({ payout, result: 'APPLIED' });
  }
}
