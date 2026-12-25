import { createApiClient } from '@fixora/api-client';
import { createDraftStore } from '@fixora/staff-shell';
import { describe, expect, it } from 'vitest';

import { scriptedProvider, testServices } from '../test-services';
import {
  ITEM_ID,
  OPERATION_ID,
  PAYMENT_ID,
  PAYOUT_ID,
  PERSON_ID,
  READ_ID,
  payment,
  payout,
  usd,
} from './fixtures';
import { readTypedAmount } from './money';
import {
  type PaymentDeps,
  askReleaseAgain,
  capturePayment,
  closeItem,
  evaluatePayout,
  isReason,
  readOpenItems,
  readPayment,
  readPayout,
  reasonToSend,
  reconcilePayment,
  reconcilePayout,
  refundPayment,
  releasePayout,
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
    const { deps, seen, asker } = await setup(Array.from({ length: 9 }, () => ok({}, 202)));
    await capturePayment(deps, PAYMENT_ID, 3, 'why');
    await refundPayment(deps, PAYMENT_ID, 3, amount, 'why');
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
    expect(new Set(seen.map(keyOf)).size).toBe(9);
    expect(JSON.stringify(seen.map((s) => s.body))).not.toMatch(/"state"|"status"/);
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

  it('is kept while the outcome is not known, or only the sign-in was refused', async () => {
    for (const responses of [
      ['lost', 'lost', 'lost'] as const,
      [problem(500, 'INTERNAL_ERROR')],
      [problem(401, 'AUTH_RECENT_SIGN_IN_REQUIRED')],
    ]) {
      const { deps, keys, asker } = await setup([...responses]);
      const result = await releasePayout(deps, asker, PAYOUT_ID, 'release', 3, 'why');
      expect(result.ok).toBe(false);
      expect(keys.read(PERSON_ID, PAYOUT_ID)).toBeDefined();
    }
  });
});
