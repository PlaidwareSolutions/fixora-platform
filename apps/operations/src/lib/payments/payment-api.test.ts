import { createApiClient } from '@fixora/api-client';
import { createDraftStore } from '@fixora/staff-shell';
import { describe, expect, it } from 'vitest';

import { scriptedProvider, testServices } from '../test-services';
import {
  COMPANY_ID,
  ITEM_ID,
  OPERATION_ID,
  PAYMENT_ID,
  PAYOUT_ID,
  PERSON_ID,
  READ_ID,
  REFUND_ID,
  payment,
  payout,
  usd,
} from './fixtures';
import { readTypedAmount } from './money';
import {
  type PaymentDeps,
  askRefundAgain,
  askReleaseAgain,
  capturePayment,
  checkCaptureAgain,
  checkPaymentDisputes,
  closeItem,
  evaluatePayout,
  isReason,
  readOpenItems,
  readUnreadableReports,
  readPayment,
  readPayout,
  reasonToSend,
  reconcilePayment,
  reconcilePayout,
  recoverCustomerRecord,
  recoverPayeeAccount,
  proposeRefundOutside,
  refundPayment,
  releasePayout,
  renewSetupAddress,
  retryDeclinedCapture,
  sendRefundAgain,
  confirmRefundOutside,
  withdrawRefundOutside,
  withdrawRefund,
} from './payment-api';
import { createReleaseKeys } from './release-keys';

/**
 * The payment calls through the real client and session controller over a recording `fetch`
 * (FIX-OPSW-008 D-2, D-3, D-15): what the server would receive, and what is kept for asking again.
 */
const ID = '55555555-5555-4555-8555-555555555555';
interface Seen {
  readonly method: string;
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body: unknown;
}
const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const ok = (data: unknown, status = 200): Response =>
  json(status, { data, meta: { request_id: ID, correlation_id: ID } });
const problem = (status: number, code: string, details: unknown = {}): Response =>
  json(status, { error: { code, message: 'SERVER PROSE', retryable: false, details } });

async function setup(responses: (Response | 'lost')[]) {
  const parts = testServices(scriptedProvider());
  await parts.session.restore();
  const seen: Seen[] = [];
  const items = new Map<string, string>();
  /** What the tab held at the moment each request left. */
  const heldAtSend: number[] = [];
  const api = createApiClient({
    baseUrl: 'https://api.example.test',
    client: { app: 'operations-web', version: 't', buildId: 't' },
    credential: () => 'credential.for.test',
    fetch: (url, init) => {
      heldAtSend.push(items.size);
      seen.push({
        method: init?.method ?? 'GET',
        url: typeof url === 'string' ? url : url instanceof URL ? url.href : url.url,
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
      });
      const next = responses.shift();
      if (next === undefined) throw new Error('no scripted response');
      return next === 'lost' ? Promise.reject(new TypeError('network')) : Promise.resolve(next);
    },
  });
  const deps: PaymentDeps = {
    api,
    session: parts.session,
    drafts: createDraftStore(() => 1),
    sleep: () => Promise.resolve(),
  };
  const keys = createReleaseKeys(() => ({
    getItem: (name) => items.get(name) ?? null,
    setItem: (name, value) => void items.set(name, value),
    removeItem: (name) => void items.delete(name),
  }));
  return { deps, seen, keys, items, heldAtSend, asker: { person: PERSON_ID, keys } };
}

const keyOf = (request: Seen | undefined): string | undefined =>
  new Headers(request?.headers).get('idempotency-key') ?? undefined;
const BASE = 'https://api.example.test/api/v1/manage';
const PAYMENT = `${BASE}/payments/${PAYMENT_ID}`;
const PAYOUT = `${BASE}/payouts/${PAYOUT_ID}`;
const waiting = (state: 'RELEASE_PENDING' | 'HOLD' = 'RELEASE_PENDING') =>
  ok(
    { payout: payout({ state, version: 4 }), request: { operation_id: ID, status: 'WAITING' } },
    202,
  );

describe('the reads', () => {
  it('the reports nobody could read, from the first page or from the next', async () => {
    const page = { events: [], total: 0, next_after: null };
    const { deps, seen } = await setup([ok(page), ok(page)]);
    expect((await readUnreadableReports(deps, ITEM_ID, null)).ok).toBe(true);
    expect((await readUnreadableReports(deps, ITEM_ID, 'evt_1')).ok).toBe(true);
    const url = `${BASE}/reconciliation-items/${ITEM_ID}/unreadable-events`;
    expect(seen.map((s) => `${s.method} ${s.url}`)).toEqual([
      `GET ${url}`,
      `GET ${url}?after=evt_1`,
    ]);
  });

  it('the open items, as many pages as asked for, as one list', async () => {
    const page = (id: string, next_after?: string | null) =>
      ok({
        items: [{ id }],
        truncated: typeof next_after === 'string',
        ...(next_after === undefined ? {} : { next_after }),
      });
    const url = `${BASE}/reconciliation-items?status=OPEN`;
    const read = async (pages: number, answers: Response[]) => {
      const { deps, seen } = await setup(answers);
      const answer = await readOpenItems(deps, pages);
      return {
        asked: seen.map((s) => s.url),
        ids: answer.ok ? answer.data.items.map((i) => i.id) : undefined,
        next: answer.ok ? answer.data.next_after : undefined,
      };
    };
    expect(await read(1, [page('a', 'a')])).toEqual({ asked: [url], ids: ['a'], next: 'a' });
    expect(await read(2, [page('a', 'a'), page('b', 'b')])).toEqual({
      asked: [url, `${url}&after=a`],
      ids: ['a', 'b'],
      next: 'b',
    });
    // the end comes before the pages do; an older server names no next page
    expect(await read(3, [page('a', 'a'), page('b', null)])).toMatchObject({ ids: ['a', 'b'] });
    expect(await read(3, [page('a')])).toMatchObject({ asked: [url], ids: ['a'] });
    // never a list with a gap in it
    const refused = new Response(
      JSON.stringify({
        error: { code: 'COMMERCE_REQUEST_INVALID', message: 'x', retryable: false, details: {} },
      }),
      { status: 400, headers: { 'content-type': 'application/json' } },
    );
    expect(await read(2, [page('a', 'a'), refused])).toMatchObject({ ids: undefined });
  });

  it('the open items, one payment and one payout', async () => {
    const { deps, seen } = await setup([
      ok({ items: [], truncated: false }),
      ok(payment()),
      ok(payout()),
    ]);
    expect((await readOpenItems(deps)).ok).toBe(true);
    expect((await readPayment(deps, PAYMENT_ID)).ok).toBe(true);
    expect((await readPayout(deps, PAYOUT_ID)).ok).toBe(true);
    expect(seen.map((s) => `${s.method} ${s.url}`)).toEqual([
      `GET ${BASE}/reconciliation-items?status=OPEN`,
      `GET ${PAYMENT}`,
      `GET ${PAYOUT}`,
    ]);
  });
});

describe('the commands: one route, a closed body and a request code each; none names a state', () => {
  it('sends exactly what each contract takes', async () => {
    const amount = readTypedAmount('50.00', 'USD');
    if (amount === undefined) throw new Error('fixture');
    const { deps, seen, asker } = await setup(Array.from({ length: 12 }, () => ok({}, 202)));
    await capturePayment(deps, PAYMENT_ID, 3, 'why');
    await retryDeclinedCapture(deps, PAYMENT_ID, 4, 'why');
    await checkCaptureAgain(deps, PAYMENT_ID, 5, 'why');
    await checkPaymentDisputes(deps, PAYMENT_ID, 6, 'why');
    await refundPayment(deps, asker, PAYMENT_ID, 3, amount, 'why');
    await reconcilePayment(deps, PAYMENT_ID, 3, OPERATION_ID, 'READ', 'why');
    await closeItem(deps, PAYMENT_ID, ITEM_ID, 1, 'why');
    await evaluatePayout(deps, PAYOUT_ID, 3);
    await releasePayout(deps, asker, PAYOUT_ID, 'release', 3, 'why');
    await releasePayout(deps, asker, PAYOUT_ID, 'retry', 5, 'why');
    await reconcilePayout(deps, PAYOUT_ID, 3, OPERATION_ID, 'READ', 'why');
    await reconcilePayout(deps, PAYOUT_ID, 3, OPERATION_ID, 'CONFIRM', 'why', READ_ID);
    const reason = 'why';
    expect(seen.map((s) => [s.method, s.url, s.body])).toEqual([
      ['POST', `${PAYMENT}/capture/v2`, { expected_version: 3, reason }],
      ['POST', `${PAYMENT}/capture/retry`, { expected_version: 4, reason }],
      ['POST', `${PAYMENT}/capture/check-again`, { expected_version: 5, reason }],
      ['POST', `${PAYMENT}/disputes/check`, { expected_version: 6, reason }],
      ['POST', `${PAYMENT}/refunds`, { expected_version: 3, amount: usd(5000), reason }],
      [
        'POST',
        `${PAYMENT}/reconcile`,
        { expected_version: 3, operation_id: OPERATION_ID, action: 'READ', reason },
      ],
      [
        'POST',
        `${PAYMENT}/reconciliation-items/${ITEM_ID}/resolve`,
        { expected_version: 1, reason },
      ],
      ['POST', `${PAYOUT}/evaluate`, { expected_version: 3 }],
      ['POST', `${PAYOUT}/release`, { expected_version: 3, reason }],
      ['POST', `${PAYOUT}/retry`, { expected_version: 5, reason }],
      [
        'POST',
        `${PAYOUT}/reconcile`,
        { expected_version: 3, operation_id: OPERATION_ID, action: 'READ', reason },
      ],
      [
        'POST',
        `${PAYOUT}/reconcile`,
        {
          expected_version: 3,
          operation_id: OPERATION_ID,
          action: 'CONFIRM',
          reason,
          provider_read_id: READ_ID,
        },
      ],
    ]);
    expect(new Set(seen.map(keyOf)).size).toBe(12);
    expect(JSON.stringify(seen.map((s) => s.body))).not.toMatch(/"state"|"status"/);
  });

  it('a refund that did not go through: each step names the refund or the read, and no amount', async () => {
    const { deps, seen } = await setup(Array.from({ length: 3 }, () => ok({}, 202)));
    await sendRefundAgain(deps, PAYMENT_ID, REFUND_ID, 6, 'why');
    await withdrawRefund(deps, PAYMENT_ID, REFUND_ID, 6, 'why');
    await reconcilePayment(deps, PAYMENT_ID, 6, OPERATION_ID, 'CONFIRM', 'why', READ_ID);
    const body = { expected_version: 6, reason: 'why' };
    expect(seen.map((s) => [s.method, s.url, s.body])).toEqual([
      ['POST', `${PAYMENT}/refunds/${REFUND_ID}/retry`, body],
      ['POST', `${PAYMENT}/refunds/${REFUND_ID}/withdraw`, body],
      [
        'POST',
        `${PAYMENT}/reconcile`,
        { ...body, operation_id: OPERATION_ID, action: 'CONFIRM', provider_read_id: READ_ID },
      ],
    ]);
    expect(new Set(seen.map(keyOf)).size).toBe(3);
  });

  it('money given back another way: one step names the refund and what was given, the others exactly that record', async () => {
    const { deps, seen } = await setup([ok({}), ok({}), ok({})]);
    const amount = readTypedAmount('20.00', 'USD');
    if (amount === undefined) throw new Error('a readable amount');
    await proposeRefundOutside(deps, PAYMENT_ID, REFUND_ID, 6, {
      amount,
      givenBackOn: '2026-12-22',
      reference: 'BOOK-17',
      reason: 'why',
    });
    await confirmRefundOutside(deps, PAYMENT_ID, REFUND_ID, READ_ID, 7, 'why');
    await withdrawRefundOutside(deps, PAYMENT_ID, REFUND_ID, READ_ID, 7, 'why');
    const records = `${PAYMENT}/refunds/${REFUND_ID}/outside-records`;
    expect(seen.map((s) => [s.method, s.url, s.body])).toEqual([
      [
        'POST',
        records,
        {
          expected_version: 6,
          amount: { amount_minor: 2000, currency: 'USD' },
          given_back_on: '2026-12-22',
          reference: 'BOOK-17',
          reason: 'why',
        },
      ],
      ['POST', `${records}/${READ_ID}/confirm`, { expected_version: 7, reason: 'why' }],
      ['POST', `${records}/${READ_ID}/withdraw`, { expected_version: 7, reason: 'why' }],
    ]);
    expect(new Set(seen.map(keyOf)).size).toBe(3);
  });

  it('a lost answer is retried under the same code, and is a refusal, never a success', async () => {
    const { deps, seen } = await setup(['lost', 'lost', 'lost']);
    const result = await capturePayment(deps, PAYMENT_ID, 3, 'why');
    expect(result.ok).toBe(false);
    expect(new Set(seen.map(keyOf)).size).toBe(1);
  });

  it('a reason is one line with something in it', () => {
    expect(reasonToSend('  first\n\nsecond\t ')).toBe('first second');
    expect(isReason(' \n ')).toBe(false);
    expect(isReason('x')).toBe(true);
    expect(isReason('x'.repeat(501))).toBe(false);
  });
});

describe('asking for a payout again (D-15)', () => {
  it('keeps the request before it leaves, and while it is only accepted', async () => {
    const { deps, seen, keys, heldAtSend, asker } = await setup([waiting()]);
    await releasePayout(deps, asker, PAYOUT_ID, 'release', 3, 'why');
    expect(heldAtSend).toEqual([1]);
    expect(keys.read(PERSON_ID, PAYOUT_ID)).toEqual({
      kind: 'release',
      key: keyOf(seen[0]),
      version: 3,
      reason: 'why',
    });
  });

  it('after a reload sends the same code and the same body', async () => {
    const first = await setup([waiting(), waiting()]);
    await releasePayout(first.deps, first.asker, PAYOUT_ID, 'release', 3, 'why');
    const held = first.keys.read(PERSON_ID, PAYOUT_ID);
    if (held === undefined) throw new Error('nothing kept');
    // a new page remembers no draft and no request
    const deps = { ...first.deps, drafts: createDraftStore(() => 1) };
    const again = await askReleaseAgain(deps, first.asker, PAYOUT_ID, held);
    expect(again.ok).toBe(true);
    expect(first.seen).toHaveLength(2);
    expect(keyOf(first.seen[1])).toBe(keyOf(first.seen[0]));
    expect(first.seen[1]?.url).toBe(first.seen[0]?.url);
    expect(first.seen[1]?.body).toEqual(first.seen[0]?.body);
  });

  it('is removed as soon as the server refuses for good', async () => {
    for (const refusal of [
      problem(409, 'COMMERCE_PRECONDITION_NOT_MET', { precondition: 'SECOND_PERSON_NEEDED' }),
      problem(400, 'COMMERCE_REQUEST_INVALID', { problem: 'REASON_LOOKS_LIKE_CARD_NUMBER' }),
      problem(409, 'VERSION_CONFLICT', { current_version: 9 }),
    ]) {
      const { deps, items, asker } = await setup([refusal]);
      await releasePayout(deps, asker, PAYOUT_ID, 'release', 3, 'why');
      expect(items.size).toBe(0);
    }
  });

  it('is removed when the only attempt was refused before anything started', async () => {
    for (const refusal of [
      problem(401, 'AUTH_RECENT_SIGN_IN_REQUIRED'),
      problem(403, 'AUTH_MULTI_FACTOR_REQUIRED'),
      problem(403, 'AUTH_FORBIDDEN'),
    ]) {
      const { deps, items, asker } = await setup([refusal]);
      const result = await releasePayout(deps, asker, PAYOUT_ID, 'release', 3, 'why');
      expect(result.ok).toBe(false);
      expect(items.size).toBe(0);
    }
  });

  it('asked again, a refusal of the sign-in or the access keeps it', async () => {
    for (const refusal of [
      problem(401, 'AUTH_RECENT_SIGN_IN_REQUIRED'),
      problem(403, 'AUTH_FORBIDDEN'),
    ]) {
      const { deps, keys, asker } = await setup(['lost', 'lost', 'lost', refusal]);
      await releasePayout(deps, asker, PAYOUT_ID, 'release', 3, 'why');
      const held = keys.read(PERSON_ID, PAYOUT_ID);
      if (held === undefined) throw new Error('nothing kept');
      await askReleaseAgain(deps, asker, PAYOUT_ID, held);
      expect(keys.read(PERSON_ID, PAYOUT_ID)).toEqual(held);
    }
  });

  it('is kept while an attempt has no answer', async () => {
    for (const responses of [
      ['lost', 'lost', 'lost'] as const,
      [problem(500, 'INTERNAL_ERROR')],
      // the first attempt got no answer; the refusal of the second says nothing of it
      ['lost', problem(401, 'AUTH_RECENT_SIGN_IN_REQUIRED')] as const,
      ['lost', problem(403, 'AUTH_FORBIDDEN')] as const,
    ]) {
      const { deps, keys, asker } = await setup([...responses]);
      const result = await releasePayout(deps, asker, PAYOUT_ID, 'release', 3, 'why');
      expect(result.ok).toBe(false);
      expect(keys.read(PERSON_ID, PAYOUT_ID)).toBeDefined();
    }
  });
});

describe('a stuck payout (section 4d, P-3, P-4)', () => {
  const start = async (responses: (Response | 'lost')[]) => {
    const parts = await setup(responses);
    const result = await releasePayout(parts.deps, parts.asker, PAYOUT_ID, 'start', 3, 'Fixed');
    return { ...parts, result };
  };

  it('starts a new request on its own route, kept before it leaves', async () => {
    const { seen, result, heldAtSend, keys } = await start([waiting()]);
    expect(result.ok).toBe(true);
    expect(seen.map((s) => [s.method, s.url, s.body])).toEqual([
      ['POST', `${PAYOUT}/start-again`, { expected_version: 3, reason: 'Fixed' }],
    ]);
    expect(heldAtSend).toEqual([1]);
    expect(keys.read(PERSON_ID, PAYOUT_ID)).toMatchObject({ kind: 'start', key: keyOf(seen[0]) });
  });

  it.each([
    ['a lost connection', 'lost' as const],
    ['a server that failed', problem(503, 'SERVICE_UNAVAILABLE')],
  ])(
    '%s: sent once, kept, and asked again only by a person, as the same request',
    async (_, one) => {
      const { deps, asker, seen, keys, result } = await start([one, waiting()]);
      expect(result.ok).toBe(false);
      expect(seen).toHaveLength(1);
      const held = keys.read(PERSON_ID, PAYOUT_ID);
      if (held === undefined) throw new Error('nothing kept');
      const reloaded = { ...deps, drafts: createDraftStore(() => 1) };
      expect((await askReleaseAgain(reloaded, asker, PAYOUT_ID, held)).ok).toBe(true);
      expect(seen).toHaveLength(2);
      expect(keyOf(seen[1])).toBe(keyOf(seen[0]));
      expect([seen[1]?.url, seen[1]?.body]).toEqual([seen[0]?.url, seen[0]?.body]);
    },
  );

  it('a refusal for good leaves nothing to ask about', async () => {
    const { items } = await start([
      problem(409, 'COMMERCE_PRECONDITION_NOT_MET', { precondition: 'EARLIER_REQUEST_UNDECIDED' }),
    ]);
    expect(items.size).toBe(0);
  });

  it.each(['READ', 'CONFIRM'] as const)(
    '%s: a lost answer sends nothing by itself; pressing again is the same request',
    async (action) => {
      const { deps, seen } = await setup(['lost', ok({}, 202)]);
      const ask = () =>
        reconcilePayout(
          deps,
          PAYOUT_ID,
          3,
          OPERATION_ID,
          action,
          'why',
          action === 'CONFIRM' ? READ_ID : undefined,
        );
      expect((await ask()).ok).toBe(false);
      expect(seen).toHaveLength(1);
      expect((await ask()).ok).toBe(true);
      expect(keyOf(seen[1])).toBe(keyOf(seen[0]));
    },
  );
});

describe('asking for a refund again (D-15)', () => {
  const fifty = () => {
    const amount = readTypedAmount('50.00', 'USD');
    if (amount === undefined) throw new Error('fixture');
    return amount;
  };

  it('a lost refund is asked again with the same code and body, also at a newer version and after a reload', async () => {
    const first = await setup(['lost', 'lost', 'lost', ok({ payment: payment() }, 202)]);
    const { deps, asker, keys, seen, heldAtSend, items } = first;
    expect((await refundPayment(deps, asker, PAYMENT_ID, 3, fifty(), 'why')).ok).toBe(false);
    expect(heldAtSend).toEqual([1, 1, 1]);
    const held = createReleaseKeys(() => ({
      getItem: (name) => items.get(name) ?? null,
      setItem: () => undefined,
      removeItem: () => undefined,
    })).readRefund(PERSON_ID, PAYMENT_ID);
    if (held === undefined) throw new Error('nothing kept');
    expect(keys.read(PERSON_ID, PAYMENT_ID)).toBeUndefined();
    const reloaded = { ...deps, drafts: createDraftStore(() => 1) };
    expect((await askRefundAgain(reloaded, asker, PAYMENT_ID, held)).ok).toBe(true);
    expect(new Set(seen.map(keyOf)).size).toBe(1);
    expect(new Set(seen.map((s) => JSON.stringify(s.body))).size).toBe(1);
    // answered: nothing is left to ask about
    expect(items.size).toBe(0);
  });

  it('the server’s refusal of the request itself settles it', async () => {
    const { deps, asker, keys, items } = await setup([
      'lost',
      'lost',
      'lost',
      problem(409, 'VERSION_CONFLICT', { current_version: 4 }),
    ]);
    await refundPayment(deps, asker, PAYMENT_ID, 3, fifty(), 'why');
    const held = keys.readRefund(PERSON_ID, PAYMENT_ID);
    if (held === undefined) throw new Error('nothing kept');
    const again = await askRefundAgain(deps, asker, PAYMENT_ID, held);
    expect(again).toMatchObject({ ok: false, refusal: { settled: true, earlier: 'refund' } });
    expect(items.size).toBe(0);
  });

  it('a refusal of a request with no earlier attempt speaks of none', async () => {
    const { deps, asker } = await setup([problem(409, 'VERSION_CONFLICT', { current_version: 4 })]);
    const result = await refundPayment(deps, asker, PAYMENT_ID, 3, fifty(), 'why');
    expect(result.ok ? undefined : result.refusal).not.toHaveProperty('earlier');
  });
});

describe('a lost customer record or company account (section 4c, L-4)', () => {
  const MADE = '2026-12-20T09:59:58.123Z';
  const customer = (result: string) =>
    ok({
      payment_id: PAYMENT_ID,
      reconciliation_item_id: ITEM_ID,
      result,
      provider_created_at: null,
    });

  it('sends the item’s version, the step and the reason, the time only to confirm, and no key', async () => {
    const { deps, seen, items } = await setup([
      customer('NONE'),
      customer('RECORDED'),
      ok({ result: 'STILL_UNCLEAR' }),
      ok({ result: 'RECORDED' }),
    ]);
    await recoverCustomerRecord(deps, PAYMENT_ID, ITEM_ID, 2, { action: 'LOOK' }, 'Lost');
    await recoverCustomerRecord(
      deps,
      PAYMENT_ID,
      ITEM_ID,
      2,
      { action: 'CONFIRM', createdAt: MADE },
      'Seen',
    );
    await recoverPayeeAccount(deps, ITEM_ID, 4, { action: 'REPEAT' }, 'None found');
    // the request has its answer: there is no time to send
    const confirm = { action: 'CONFIRM', createdAt: null } as const;
    await recoverPayeeAccount(deps, ITEM_ID, 4, confirm, 'Answered');
    const path = `${PAYMENT}/reconciliation-items/${ITEM_ID}/customer-record`;
    expect(seen.map((r) => [r.method, r.url, r.body])).toEqual([
      ['POST', path, { expected_version: 2, action: 'LOOK', reason: 'Lost' }],
      [
        'POST',
        path,
        { expected_version: 2, action: 'CONFIRM', reason: 'Seen', provider_created_at: MADE },
      ],
      [
        'POST',
        `${BASE}/reconciliation-items/${ITEM_ID}/payee-account`,
        { expected_version: 4, action: 'REPEAT', reason: 'None found' },
      ],
      [
        'POST',
        `${BASE}/reconciliation-items/${ITEM_ID}/payee-account`,
        { expected_version: 4, action: 'CONFIRM', reason: 'Answered' },
      ],
    ]);
    expect(seen.map(keyOf)).toEqual([undefined, undefined, undefined, undefined]);
    expect(items.size).toBe(0);
  });

  it('a new setup address: the reason only, no key, and nothing kept (G-COM-002-11 a)', async () => {
    const { deps, seen, items } = await setup([ok({}, 201), 'lost', ok({}, 201)]);
    await renewSetupAddress(deps, COMPANY_ID, 'It ran out');
    expect(seen.map((r) => [r.method, r.url, r.body, keyOf(r)])).toEqual([
      [
        'POST',
        `${BASE}/payees/${COMPANY_ID}/onboarding-address`,
        { reason: 'It ran out' },
        undefined,
      ],
    ]);
    const lost = await renewSetupAddress(deps, COMPANY_ID, 'It ran out');
    expect(lost.ok).toBe(false);
    // one press, one request: never sent again by itself
    expect(seen).toHaveLength(2);
    expect(items.size).toBe(0);
  });

  it.each([
    ['a lost connection', 'lost' as const],
    ['a server that failed', problem(503, 'SERVICE_UNAVAILABLE')],
    ['a busy server', problem(429, 'RATE_LIMITED')],
  ])('%s: never sent again by itself', async (_, first) => {
    const { deps, seen } = await setup([first, ok({ result: 'RECORDED' })]);
    const result = await recoverPayeeAccount(deps, ITEM_ID, 1, { action: 'REPEAT' }, 'None found');
    expect(result.ok).toBe(false);
    expect(seen).toHaveLength(1);
  });
});
