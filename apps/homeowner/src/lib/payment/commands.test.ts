import {
  type ApiClient,
  type ApiResult,
  type CommandOutcome,
  type Intent,
  isUuid,
} from '@fixora/api-client';
import { createSessionController } from '@fixora/auth-client';
import { describe, expect, it } from 'vitest';

import { submitCommand } from '../commands';
import { createIntentBook } from '../onboarding-property/intent-book';
import { schema, validate } from '../property-dashboard/contract-schema.test-support';
import { scriptedProvider } from '../test-services';
import {
  COMMAND_WORDS,
  type CommandDeps,
  attemptAuthorize,
  attemptCreate,
  attemptEntry,
  attemptRaise,
  authorizeBody,
  authorizePayload,
  authorizeStep,
  createPayload,
  createStep,
  createdTarget,
  raiseKey,
  sendAuthorize,
  settleCommand,
  stillUnsettled,
  createOpenTries,
  hasMoved,
} from './commands';
import { PAY, V1, WO, paymentBody } from './fixtures.test-support';
import type { ServicePayment } from './load';
import { type PaymentView, parsePayment } from './read';

const C = '22222222-2222-4222-8222-222222222222';
const REF = 'fixture-method-0b7f6a4e-3c1d-4e2f-9a8b-7c6d5e4f3a2b';
const target = { paymentId: PAY, version: 2 };
const failure = (status: number, code: string) =>
  ({
    ok: false,
    failure: {
      kind: 'api',
      status,
      code,
      message: '',
      retryable: false,
      details: {},
      correlationId: C,
    },
  }) as const satisfies ApiResult<never>;
const accepted = (data: unknown) =>
  ({ ok: true, status: 202, data, replayed: false, correlationId: C }) as const;
const noSleep = () => Promise.resolve();

async function signedIn() {
  const session = createSessionController({ provider: scriptedProvider() });
  await session.restore();
  return session;
}

/** The command book of the screen, over a real session and a scripted network. */
async function book(answers: ApiResult<unknown>[]) {
  const session = await signedIn();
  const intents = createIntentBook();
  // as `useCommandBook`: with the same key, what was unclear stays so
  const last = new Map<string, CommandOutcome<unknown>>();
  const sent: { operation: string; input: Record<string, unknown> }[] = [];
  const api = {
    call: (operation: string, input: Record<string, unknown>) => {
      sent.push({ operation, input });
      return Promise.resolve(answers.shift() ?? accepted({}));
    },
  } as unknown as Pick<ApiClient, 'call'>;
  let read = 0;
  const reread = () => {
    read += 1;
    return Promise.resolve();
  };
  const deps = {
    api,
    reread,
    online: () => true,
    tries: createOpenTries(),
    run: async (
      step: string,
      payload: string,
      send: (intent: Intent) => Promise<ApiResult<unknown>>,
    ) => {
      const known = intents.intentFor(step, payload);
      const outcome = await submitCommand({
        session,
        send,
        refetch: reread,
        sleep: noSleep,
        earlier: last.get(step),
        ...(known === undefined ? {} : { intent: known }),
      });
      intents.record(step, payload, outcome);
      last.set(step, outcome);
      return outcome;
    },
  } satisfies CommandDeps & { readonly reread: () => Promise<void> };
  return { deps, sent, reads: () => read };
}

/** Another approved scope of the same work: another price. */
const V2 = PAY;

describe('FIX-HO-013 D-8: the authorization carries the version read and the provider reference, nothing else', () => {
  it('the body is exactly AuthorizePaymentV2Request (no amount, no card field)', () => {
    const body = authorizeBody(target, V1, REF);
    expect(body).toEqual({
      expected_version: 2,
      scope_version_id: V1,
      payment_method_reference: REF,
    });
    expect(validate(schema('AuthorizePaymentV2Request'), body)).toEqual([]);
  });

  it('authorizePaymentV2 is sent on the payment, with the intent key', async () => {
    const calls: unknown[] = [];
    const api = {
      call: (operation: string, input: unknown) => {
        calls.push({ operation, input });
        return Promise.resolve(accepted({}));
      },
    } as unknown as Pick<ApiClient, 'call'>;
    const intent: Intent = { idempotencyKey: 'key-1', correlationId: C };
    await sendAuthorize(api, target, V1, REF, intent);
    expect(calls).toEqual([
      {
        operation: 'authorizePaymentV2',
        input: {
          params: { paymentId: PAY },
          body: { expected_version: 2, scope_version_id: V1, payment_method_reference: REF },
          idempotencyKey: 'key-1',
          correlationId: C,
        },
      },
    ]);
  });
});

describe('FIX-HO-013 AC-2, D-8: a double submission or a retry authorizes once (one key)', () => {
  it('steps and payloads: one key per payment, version and reference; one create per failed payment it follows', () => {
    expect(authorizeStep(target)).toBe(`payment-authorize:${PAY}`);
    expect(authorizePayload(target, V1, REF)).toBe(`2:${V1}:${REF}`);
    // G-COM-005-33: another approved price is another request
    expect(authorizePayload(target, PAY, REF)).not.toBe(authorizePayload(target, V1, REF));
    expect(authorizePayload({ ...target, version: 3 }, V1, REF)).not.toBe(
      authorizePayload(target, V1, REF),
    );
    expect(createStep(WO)).toBe(`payment-create:${WO}`);
    expect(createPayload(null)).not.toBe(createPayload(PAY));
  });

  it("MINOR-3: a lost answer, then the screen's resend of the SAME entered reference: the same Idempotency-Key both times", async () => {
    const { deps, sent } = await book([
      failure(503, 'DATABASE_UNAVAILABLE'),
      failure(503, 'DATABASE_UNAVAILABLE'),
      failure(503, 'DATABASE_UNAVAILABLE'),
      accepted({}),
    ]);
    const first = await attemptAuthorize(deps, target, V1, REF);
    expect(first.kind).toBe('unsettled');
    // what the screen keeps after an unsettled send, and what its resend sends (payment-screen.tsx)
    const unsettled = { step: 'authorize', target, reference: REF, seen: V1 } as const;
    const second = await attemptAuthorize(deps, unsettled.target, V1, unsettled.reference);
    expect(second.kind).toBe('accepted');
    const keys = new Set(sent.map((s) => s.input.idempotencyKey));
    expect(keys.size).toBe(1);
    expect(new Set(sent.map((s) => JSON.stringify(s.input.body))).size).toBe(1);
    // bounded: three attempts by the client, then only the person's own send (never a loop)
    expect(sent).toHaveLength(4);
  });

  it('MINOR-3: a NEW card entry after a lost answer would be a new key, which is why the screen keeps the reference', async () => {
    const { deps, sent } = await book([
      failure(503, 'DATABASE_UNAVAILABLE'),
      failure(503, 'DATABASE_UNAVAILABLE'),
      failure(503, 'DATABASE_UNAVAILABLE'),
      accepted({}),
    ]);
    await attemptAuthorize(deps, target, V1, REF);
    await attemptAuthorize(deps, target, V1, `${REF}-other`);
    expect(new Set(sent.map((s) => s.input.idempotencyKey)).size).toBe(2);
  });

  it('offline: nothing is sent and the result is offline, never done', async () => {
    const { deps, sent } = await book([]);
    const offline = { ...deps, online: () => false };
    expect(await attemptAuthorize(offline, target, V1, REF)).toEqual({ kind: 'offline' });
    expect(await attemptCreate(offline, WO, null)).toEqual({ kind: 'offline' });
    expect(sent).toEqual([]);
  });
});

describe('FIX-HO-013 D-8, D-9, D-10: every answer, settled from the server only', () => {
  it('the 202 is "accepted" (asked), and the words say nothing is confirmed (rule 1)', async () => {
    const { deps } = await book([
      accepted({ payment: paymentBody({ state: 'AUTHORIZATION_PENDING' }) }),
    ]);
    expect((await attemptAuthorize(deps, target, V1, REF)).kind).toBe('accepted');
    expect(COMMAND_WORDS.sent).toContain('Nothing is confirmed until the card provider answers');
    expect(COMMAND_WORDS.sent).not.toMatch(/\bauthorized\b|charged/i);
  });

  it('409 conflict; the not-available refusals; 403 refused; a stale sign-in the step-up', async () => {
    const session = await signedIn();
    const run = (answer: ApiResult<never>) =>
      submitCommand({ session, send: () => Promise.resolve(answer), sleep: noSleep });
    for (const code of [
      'VERSION_CONFLICT',
      'COMMERCE_INVALID_STATE_TRANSITION',
      'COMMERCE_LIVE_PAYMENT_EXISTS',
    ])
      expect(settleCommand(await run(failure(409, code))), code).toEqual({ kind: 'conflict' });
    for (const [status, code] of [
      [503, 'COMMERCE_PROVIDER_NOT_CONFIGURED'],
      [409, 'COMMERCE_PAYMENT_METHOD_NOT_READY'],
      [409, 'COMMERCE_APPROVED_PRICE_UNAVAILABLE'],
      [409, 'COMMERCE_PARTIES_UNAVAILABLE'],
      [409, 'COMMERCE_PRECONDITION_NOT_MET'],
    ] as const)
      expect(settleCommand(await run(failure(status, code))), code).toEqual({
        kind: 'not_available',
      });
    // G-COM-002-7: not the card and not the work, and a person at Fixora knows
    expect(settleCommand(await run(failure(409, 'COMMERCE_PAYEE_NOT_READY')))).toEqual({
      kind: 'not_available',
      about: 'company',
    });
    for (const said of [
      'Nothing was charged',
      'the work itself is not affected',
      'The reason is not your card',
      'A person at Fixora has been told',
    ])
      expect(COMMAND_WORDS.companyNotReady).toContain(said);
    expect(settleCommand(await run(failure(403, 'AUTH_FORBIDDEN')))).toEqual({ kind: 'refused' });
    const stale = await signedIn();
    const outcome = await submitCommand({
      session: stale,
      send: () => Promise.resolve(failure(401, 'AUTH_RECENT_SIGN_IN_REQUIRED')),
      sleep: noSleep,
    });
    expect(settleCommand(outcome)).toEqual({ kind: 'step_up' });
    expect(COMMAND_WORDS.stepUp).toContain('15 minutes');
    expect(COMMAND_WORDS.notAvailable).toContain('Nothing was charged');
  });

  it('a create answer is read for its CREATED payment of this work order only', () => {
    expect(createdTarget({ payment: paymentBody() }, WO)).toEqual({ paymentId: PAY, version: 2 });
    expect(createdTarget({ payment: paymentBody({ workOrderId: PAY }) }, WO)).toBeUndefined();
    expect(createdTarget({ payment: paymentBody({ state: 'AUTHORIZED' }) }, WO)).toBeUndefined();
    expect(createdTarget({}, WO)).toBeUndefined();
  });
});

describe('FIX-HO-013 review round 2026-12-01 MAJOR-1: a sent but unsettled answer is never "nothing was sent"', () => {
  const lost = (kind: 'network' | 'timeout') =>
    ({ ok: false, failure: { kind, correlationId: C } }) as const satisfies ApiResult<never>;

  it('a network error after the send, a timeout and an unreadable failure are each "unsettled", never "offline"', async () => {
    for (const answer of [lost('network'), lost('timeout'), failure(500, 'INTERNAL_ERROR')]) {
      const { deps, sent } = await book([answer, answer, answer]);
      const result = await attemptAuthorize(deps, target, V1, REF);
      expect(result.kind, JSON.stringify(answer)).toBe('unsettled');
      expect(sent.length).toBeGreaterThanOrEqual(1);
      const creating = await book([answer, answer, answer]);
      expect((await attemptCreate(creating.deps, WO, null)).kind).toBe('unsettled');
    }
  });

  it('a refusal after a try without an answer is "unsettled", in the same press and in a later one', async () => {
    const refused = failure(403, 'AUTH_FORBIDDEN');
    for (const unclear of [lost('network'), lost('timeout')]) {
      const samePress = await book([unclear, refused]);
      const result = await attemptAuthorize(samePress.deps, target, V1, REF);
      expect(result).toMatchObject({ kind: 'unsettled' });
      expect(samePress.sent).toHaveLength(2);
      const creating = await book([unclear, refused]);
      expect((await attemptCreate(creating.deps, WO, null)).kind).toBe('unsettled');
      const later = await book([unclear, unclear, unclear, refused]);
      expect((await attemptAuthorize(later.deps, target, V1, REF)).kind).toBe('unsettled');
      expect((await attemptAuthorize(later.deps, target, V1, REF)).kind).toBe('unsettled');
      expect(later.sent).toHaveLength(4);
    }
    // refused at once, or after an answer that says it was not taken: nothing was sent, and it is said
    for (const answers of [[refused], [failure(429, 'RATE_LIMITED'), refused]]) {
      const { deps } = await book(answers);
      expect((await attemptAuthorize(deps, target, V1, REF)).kind).toBe('refused');
    }
  });

  it('a press while offline is "unsettled" as long as an earlier try without an answer is open', async () => {
    const gone = () => [lost('network'), lost('network'), lost('network')];
    const away = <T extends CommandDeps>(deps: T): T => ({ ...deps, online: () => false });
    const authorizing = await book(gone());
    await attemptAuthorize(authorizing.deps, target, V1, REF);
    expect(await attemptAuthorize(away(authorizing.deps), target, V1, REF)).toMatchObject({
      kind: 'unsettled',
      reference: C,
    });
    // another card or another approved price does not close it; another version of the payment does
    for (const [scope, reference] of [
      [V1, `${REF}-other`],
      [PAY, REF],
    ] as const)
      expect((await attemptAuthorize(away(authorizing.deps), target, scope, reference)).kind).toBe(
        'unsettled',
      );
    const moved = { ...target, version: target.version + 1 };
    expect(await attemptAuthorize(away(authorizing.deps), moved, V1, REF)).toEqual({
      kind: 'offline',
    });
    const creating = await book(gone());
    await attemptCreate(creating.deps, WO, null);
    expect((await attemptCreate(away(creating.deps), WO, null)).kind).toBe('unsettled');
    expect(await attemptCreate(away(creating.deps), WO, PAY)).toEqual({ kind: 'offline' });
    const raising = await book(gone());
    await attemptRaise(raising.deps, target, V1);
    expect((await attemptRaise(away(raising.deps), target, V1)).kind).toBe('unsettled');
    // nothing more went out, and a refusal at once leaves nothing open
    expect([authorizing.sent, creating.sent, raising.sent].map((s) => s.length)).toEqual([3, 3, 3]);
    const refused = await book([failure(403, 'AUTH_FORBIDDEN')]);
    await attemptAuthorize(refused.deps, target, V1, REF);
    expect(await attemptAuthorize(away(refused.deps), target, V1, REF)).toEqual({
      kind: 'offline',
    });
  });

  it('after a price change or another card no later refusal ends the try without an answer, or says that nothing was sent', async () => {
    const gone = [lost('network'), lost('network'), lost('network')];
    const refused = failure(403, 'AUTH_FORBIDDEN');
    const changed = failure(409, 'VERSION_CONFLICT');
    const offline = <T extends CommandDeps>(deps: T): T => ({ ...deps, online: () => false });
    const moved = { ...target, version: 10 * target.version + 1 };
    for (const attempt of [attemptAuthorize, attemptRaise]) {
      const { deps } = await book([...gone, refused, changed, refused, refused, refused]);
      const first = { kind: 'unsettled', reference: C };
      expect(await attempt(deps, target, V1, REF)).toMatchObject(first);
      // the new price, then another card: each another key, refused for itself
      expect(await attempt(deps, target, V2, REF)).toMatchObject({ ...first, state: 'forbidden' });
      expect(await attempt(deps, target, V2, `${REF}-b`)).toMatchObject({
        ...first,
        state: 'conflict',
      });
      expect(await attempt(deps, target, V2, `${REF}-c`)).toMatchObject(first);
      expect(await attempt(offline(deps), target, V2, REF)).toMatchObject(first);
      // the first one again, refused before Fixora looked at it: still open
      expect(await attempt(deps, target, V1, REF)).toMatchObject(first);
      // a version that only begins with the same digit is another one, and so is another payment
      expect(await attempt(offline(deps), moved, V1, REF)).toEqual({ kind: 'offline' });
      expect(await attempt(offline(deps), { ...target, paymentId: WO }, V1, REF)).toEqual({
        kind: 'offline',
      });
      expect((await attempt(deps, moved, V1, REF)).kind).toBe('refused');
    }
  });

  it('"cannot be taken now, nothing was charged" is not said while a try is open, and the try stays', async () => {
    for (const [status, code] of [
      [503, 'COMMERCE_PROVIDER_NOT_CONFIGURED'],
      [409, 'COMMERCE_APPROVED_PRICE_UNAVAILABLE'],
      [409, 'COMMERCE_PAYEE_NOT_READY'],
    ] as const)
      for (const attempt of [attemptAuthorize, attemptRaise]) {
        const refused = failure(status, code);
        const gone = [lost('network'), lost('network'), lost('network')];
        const { deps } = await book([...gone, refused, refused, refused]);
        await attempt(deps, target, V1, REF);
        const said = await attempt(deps, target, V2, REF);
        expect(said, code).toMatchObject({ kind: 'unsettled', reference: C });
        expect(await attempt({ ...deps, online: () => false }, target, V2, REF)).toMatchObject({
          kind: 'unsettled',
        });
      }
  });

  it('a refusal that no provider is configured opens no try by itself, and ends none', async () => {
    const off = failure(503, 'COMMERCE_PROVIDER_NOT_CONFIGURED');
    const plain = await book([off, off, off]);
    expect((await attemptAuthorize(plain.deps, target, V1, REF)).kind).toBe('not_available');
    const offline = { ...plain.deps, online: () => false };
    expect(await attemptAuthorize(offline, target, V1, REF)).toEqual({ kind: 'offline' });
    const after = await book([lost('network'), off, off]);
    expect((await attemptAuthorize(after.deps, target, V1, REF)).kind).toBe('unsettled');
  });

  it('only an answer under its own key ends a try without an answer', async () => {
    const gone = [lost('network'), lost('network'), lost('network')];
    const changed = failure(409, 'VERSION_CONFLICT');
    const { deps } = await book([...gone, changed, changed]);
    await attemptAuthorize(deps, target, V1, REF);
    expect(await attemptAuthorize(deps, target, V1, REF)).toEqual({ kind: 'conflict' });
    expect(await attemptAuthorize(deps, target, V2, REF)).toEqual({ kind: 'conflict' });
  });

  it('no answer and then a stale sign-in: the sign-in is asked for, and the try stays open', async () => {
    const stale = failure(401, 'AUTH_RECENT_SIGN_IN_REQUIRED');
    for (const attempt of [attemptAuthorize, attemptRaise]) {
      const unclear = await book([lost('network'), stale, stale]);
      expect(await attempt(unclear.deps, target, V1, REF)).toEqual({
        kind: 'step_up',
        open: { reference: C },
      });
      const plain = await book([stale, stale]);
      expect(await attempt(plain.deps, target, V1, REF)).toEqual({ kind: 'step_up' });
    }
  });

  it('only the pre-send offline check says nothing was sent; the unsettled words never do, and say not to enter the card again', () => {
    expect(COMMAND_WORDS.offline).toContain('nothing was sent');
    for (const words of [COMMAND_WORDS.unsettledAuthorize, COMMAND_WORDS.unsettledCreate]) {
      expect(words).not.toMatch(/nothing was sent|not sent/i);
      expect(words).toContain('could not confirm');
      expect(words).not.toMatch(/\bauthorized\b(?! twice)|charged/i);
    }
    expect(COMMAND_WORDS.unsettledAuthorize).toContain(
      'Do not enter your card again until this page updates',
    );
  });

  const view = (o: Parameters<typeof paymentBody>[0]): PaymentView => {
    const answer = parsePayment(paymentBody(o), PAY, WO);
    if (answer.kind !== 'payment') throw new Error('fixture unreadable');
    return answer.view;
  };
  const data = (payment: PaymentView | null): ServicePayment => ({
    kind: 'payment',
    workOrderId: WO,
    workMoves: true,
    scope: null,
    payment,
    raise: null,
    earlier: [],
    beside: [],
  });

  it('stays unsettled while the read still shows what it showed before the send; settles on any change', () => {
    const authorize = { step: 'authorize', target, reference: REF, seen: V1 } as const;
    expect(stillUnsettled(data(view({})), authorize)).toBe(true);
    expect(stillUnsettled(data(view({ state: 'AUTHORIZATION_PENDING' })), authorize)).toBe(false);
    expect(stillUnsettled(data({ ...view({}), id: WO }), authorize)).toBe(false);
    expect(stillUnsettled(data({ ...view({}), version: 3 }), authorize)).toBe(false);
    expect(stillUnsettled(data(null), authorize)).toBe(false);
    expect(stillUnsettled({ kind: 'none' }, authorize)).toBe(false);
    const create = { step: 'create', after: null } as const;
    expect(stillUnsettled(data(null), create)).toBe(true);
    expect(stillUnsettled(data(view({})), create)).toBe(false);
    const again = { step: 'create', after: PAY } as const;
    expect(stillUnsettled(data(view({ state: 'AUTH_FAILED' })), again)).toBe(true);
  });

  it('"nothing was charged" goes once the read shows more than at the press', () => {
    const at = target;
    expect(hasMoved(data(view({})), at)).toBe(false);
    expect(hasMoved(data(null), at)).toBe(false);
    expect(hasMoved(data({ ...view({ state: 'AUTHORIZED' }), version: 3 }), at)).toBe(true);
    // the new payment is not read yet, and the one before it still shows
    expect(hasMoved(data({ ...view({ state: 'AUTH_FAILED' }), id: WO }), at)).toBe(false);
    expect(hasMoved(data({ ...view({ state: 'AUTHORIZED' }), id: WO }), at)).toBe(true);
    expect(hasMoved(data(null), { after: null })).toBe(false);
    // the work ended meanwhile: the page lists what was charged for it
    expect(hasMoved({ kind: 'ended', past: [] }, at)).toBe(true);
    expect(hasMoved(data(view({})), { after: PAY })).toBe(false);
    expect(hasMoved(data(view({})), { after: null })).toBe(true);
  });
});

describe('FIX-HO-013 Part 2, P2-2: the card-entry request', () => {
  it('preparePaymentEntry is sent on the payment with an empty body and no Idempotency-Key', async () => {
    const { deps, sent } = await book([
      { ok: true, status: 201, data: { payment_id: PAY }, replayed: false, correlationId: C },
    ]);
    expect(await attemptEntry(deps, target)).toEqual({
      kind: 'answered',
      data: { payment_id: PAY },
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.operation).toBe('preparePaymentEntry');
    expect(Object.keys(sent[0]?.input ?? {}).sort()).toEqual(['body', 'correlationId', 'params']);
    expect(sent[0]?.input).toMatchObject({ params: { paymentId: PAY }, body: {} });
    expect(validate(schema('PreparePaymentEntryRequest'), sent[0]?.input.body)).toEqual([]);
  });

  it('offline: nothing is sent', async () => {
    const { deps, sent } = await book([]);
    expect(await attemptEntry({ ...deps, online: () => false }, target)).toEqual({
      kind: 'offline',
    });
    expect(sent).toEqual([]);
  });

  it("each of the server's answers is what it is: no provider, try again, held, stale sign-in, conflict, refused", async () => {
    const cases: [number, string, string][] = [
      [503, 'COMMERCE_PROVIDER_NOT_CONFIGURED', 'not_configured'],
      [409, 'COMMERCE_PAYMENT_ENTRY_HELD', 'not_available'],
      [409, 'COMMERCE_PAYMENT_METHOD_NOT_READY', 'not_available'],
      [409, 'COMMERCE_PARTIES_UNAVAILABLE', 'not_available'],
      [409, 'COMMERCE_PAYEE_NOT_READY', 'not_available'],
      [409, 'COMMERCE_OPERATION_NOT_ALLOWED_IN_STATE', 'conflict'],
      [403, 'AUTHZ_FORBIDDEN', 'refused'],
      [401, 'AUTH_RECENT_SIGN_IN_REQUIRED', 'step_up'],
    ];
    for (const [status, code, kind] of cases) {
      // a 503 is tried again by the command runner; every attempt gets the same answer here
      const { deps } = await book(Array.from({ length: 8 }, () => failure(status, code)));
      expect((await attemptEntry(deps, target)).kind, code).toBe(kind);
    }
    const { deps } = await book([
      failure(503, 'COMMERCE_PAYMENT_ENTRY_UNAVAILABLE'),
      failure(503, 'COMMERCE_PAYMENT_ENTRY_UNAVAILABLE'),
      failure(503, 'COMMERCE_PAYMENT_ENTRY_UNAVAILABLE'),
      failure(503, 'COMMERCE_PAYMENT_ENTRY_UNAVAILABLE'),
    ]);
    expect(await attemptEntry(deps, target)).toEqual({ kind: 'try_again', reference: C });
  });

  it('the company cannot be paid yet: the card entry says so (G-COM-002-7)', async () => {
    const { deps } = await book([failure(409, 'COMMERCE_PAYEE_NOT_READY')]);
    expect(await attemptEntry(deps, target)).toEqual({ kind: 'not_available', about: 'company' });
  });

  it('a lost answer is "try again", never a payment result: the request authorizes nothing', async () => {
    const { deps } = await book([
      { ok: false, failure: { kind: 'network', correlationId: C } },
      { ok: false, failure: { kind: 'network', correlationId: C } },
      { ok: false, failure: { kind: 'network', correlationId: C } },
      { ok: false, failure: { kind: 'network', correlationId: C } },
    ]);
    expect((await attemptEntry(deps, target)).kind).toBe('try_again');
    expect(COMMAND_WORDS.entryTryAgain).toMatch(/Nothing was authorized or charged/);
    expect(COMMAND_WORDS.entryUnavailable).not.toMatch(/was sent|authorized\b(?! here)/);
  });
});

describe('FIX-HO-013 H-5: raising the hold to the approved price', () => {
  const RAISE = '99999999-9999-4999-8999-99999999999b';
  // ends in zeros, so that the keys below are easy to read
  const SCOPE = '12121212-1212-4212-8212-000000000000';
  const OTHER_SCOPE = '12121212-1212-4212-8212-000000000010';

  it('the same key on a repeated click and after a reload; another version is another request', async () => {
    const first = await book([failure(500, 'INTERNAL'), accepted({})]);
    await attemptRaise(first.deps, target, SCOPE);
    await attemptRaise(first.deps, target, SCOPE);
    // a reload: a new command book, nothing kept in the browser
    const reloaded = await book([accepted({})]);
    await attemptRaise(reloaded.deps, target, SCOPE);
    await attemptRaise(reloaded.deps, { ...target, version: 3 }, SCOPE);
    await attemptRaise(reloaded.deps, target, OTHER_SCOPE);
    const keys = [...first.sent, ...reloaded.sent].map((s) => s.input.idempotencyKey);
    expect(keys.length).toBeGreaterThanOrEqual(4);
    expect(new Set(keys.slice(0, -2))).toEqual(new Set([RAISE]));
    expect(keys.at(-2)).toBe('99999999-9999-4999-8999-99999999999c');
    // G-COM-005-33: another approved price is another request, at the same payment version
    expect(keys.at(-1)).toBe('99999999-9999-4999-8999-9999999999ab');
    // the client library sends a uuid only
    expect(keys.every(isUuid)).toBe(true);
    const top = { paymentId: `${PAY.slice(0, -12)}ffffffffffff`, version: 1 };
    expect(raiseKey(top, SCOPE)).toBe(`${PAY.slice(0, -12)}000000000000`);
  });

  it('the body is the version the server stated and the scope that was shown, nothing else (no amount, no card)', async () => {
    const { deps, sent } = await book([accepted({})]);
    expect((await attemptRaise(deps, target, SCOPE)).kind).toBe('accepted');
    expect(sent).toHaveLength(1);
    expect(sent[0]?.operation).toBe('adjustAuthorizationV2');
    expect(sent[0]?.input.params).toEqual({ paymentId: PAY });
    expect(sent[0]?.input.body).toEqual({ expected_version: 2, scope_version_id: SCOPE });
    expect(validate(schema('AdjustAuthorizationRequest'), sent[0]?.input.body)).toEqual([]);
  });

  it('G-HO-013-H5-1: another card sends its reference, under the key of its own request', async () => {
    const { deps, sent } = await book([failure(500, 'INTERNAL'), accepted({}), accepted({})]);
    await attemptRaise(deps, target, SCOPE, 'pm_test_2');
    await attemptRaise(deps, target, SCOPE, 'pm_test_2');
    await attemptRaise(deps, target, SCOPE, 'pm_test_3');
    const bodies = sent.map((s) => s.input.body);
    expect(bodies[0]).toEqual({
      expected_version: 2,
      scope_version_id: SCOPE,
      payment_method_reference: 'pm_test_2',
    });
    expect(validate(schema('AdjustAuthorizationRequest'), bodies[0])).toEqual([]);
    const keys = sent.map((s) => s.input.idempotencyKey);
    // the same card again is the same request; another card is not, nor is a raise of the old hold
    expect(keys[1]).toBe(keys[0]);
    expect(keys.at(-1)).not.toBe(keys[0]);
    expect(keys).not.toContain(RAISE);
  });

  it('G-HO-013-H5-1: card entry for a new hold that is no longer offered: the page reads again', async () => {
    for (const code of ['COMMERCE_PRECONDITION_NOT_MET', 'COMMERCE_AMOUNT_NOT_ALLOWED']) {
      const { deps } = await book([failure(409, code)]);
      expect((await attemptEntry(deps, target)).kind, code).toBe('conflict');
    }
  });

  it('offline: nothing is sent', async () => {
    const { deps, sent } = await book([]);
    expect(await attemptRaise({ ...deps, online: () => false }, target, SCOPE)).toEqual({
      kind: 'offline',
    });
    expect(sent).toEqual([]);
  });

  it('an offer that is out of date is a conflict (the page re-reads); one still running is unsettled', async () => {
    for (const [status, code] of [
      [409, 'COMMERCE_PRECONDITION_NOT_MET'],
      [422, 'COMMERCE_AMOUNT_NOT_ALLOWED'],
      [409, 'COMMERCE_APPROVED_PRICE_UNAVAILABLE'],
    ] as const) {
      const { deps, reads } = await book([failure(status, code)]);
      expect((await attemptRaise(deps, target, SCOPE)).kind, code).toBe('conflict');
      // said only once the page was read again, so that a new try carries what stands now
      expect(reads(), code).toBe(1);
    }
    const inProgress = failure(409, 'IDEMPOTENCY_REQUEST_IN_PROGRESS');
    const running = await book([inProgress, inProgress, inProgress]);
    expect((await attemptRaise(running.deps, target, SCOPE)).kind).toBe('unsettled');
    const off = failure(503, 'COMMERCE_PROVIDER_NOT_CONFIGURED');
    const noProvider = await book([off, off, off]);
    expect((await attemptRaise(noProvider.deps, target, SCOPE)).kind).toBe('not_available');
  });

  it('a lost answer stays unsettled until Fixora shows another version', () => {
    const answer = parsePayment(paymentBody({ state: 'AUTHORIZED', holds: [18550] }), PAY, WO);
    if (answer.kind !== 'payment') throw new Error('fixture unreadable');
    const at = (version: number): ServicePayment => ({
      kind: 'payment',
      workOrderId: WO,
      workMoves: true,
      scope: null,
      payment: { ...answer.view, version },
      raise: null,
      earlier: [],
      beside: [],
    });
    expect(stillUnsettled(at(2), { step: 'raise', target })).toBe(true);
    expect(stillUnsettled(at(3), { step: 'raise', target })).toBe(false);
  });
});
