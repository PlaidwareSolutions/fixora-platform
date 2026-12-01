import type { ApiClient, ApiResult, Intent } from '@fixora/api-client';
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
  authorizeBody,
  authorizePayload,
  authorizeStep,
  createPayload,
  createStep,
  createdTarget,
  sendAuthorize,
  settleCommand,
} from './commands';
import { PAY, WO, paymentBody } from './fixtures.test-support';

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
  const sent: { operation: string; input: Record<string, unknown> }[] = [];
  const api = {
    call: (operation: string, input: Record<string, unknown>) => {
      sent.push({ operation, input });
      return Promise.resolve(answers.shift() ?? accepted({}));
    },
  } as unknown as Pick<ApiClient, 'call'>;
  const deps: CommandDeps = {
    api,
    online: () => true,
    run: async (step, payload, send) => {
      const known = intents.intentFor(step, payload);
      const outcome = await submitCommand({
        session,
        send,
        sleep: noSleep,
        ...(known === undefined ? {} : { intent: known }),
      });
      intents.record(step, payload, outcome);
      return outcome;
    },
  };
  return { deps, sent };
}

describe('FIX-HO-013 D-8: the authorization carries the version read and the provider reference, nothing else', () => {
  it('the body is exactly AuthorizePaymentRequest (no amount, no card field)', () => {
    const body = authorizeBody(target, REF);
    expect(body).toEqual({ expected_version: 2, payment_method_reference: REF });
    expect(validate(schema('AuthorizePaymentRequest'), body)).toEqual([]);
  });

  it('authorizePayment is sent on the payment, with the intent key', async () => {
    const calls: unknown[] = [];
    const api = {
      call: (operation: string, input: unknown) => {
        calls.push({ operation, input });
        return Promise.resolve(accepted({}));
      },
    } as unknown as Pick<ApiClient, 'call'>;
    const intent: Intent = { idempotencyKey: 'key-1', correlationId: C };
    await sendAuthorize(api, target, REF, intent);
    expect(calls).toEqual([
      {
        operation: 'authorizePayment',
        input: {
          params: { paymentId: PAY },
          body: { expected_version: 2, payment_method_reference: REF },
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
    expect(authorizePayload(target, REF)).toBe(`2:${REF}`);
    expect(authorizePayload({ ...target, version: 3 }, REF)).not.toBe(
      authorizePayload(target, REF),
    );
    expect(createStep(WO)).toBe(`payment-create:${WO}`);
    expect(createPayload(null)).not.toBe(createPayload(PAY));
  });

  it('a lost answer, then the person sending again: the same Idempotency-Key both times', async () => {
    const { deps, sent } = await book([
      failure(503, 'DATABASE_UNAVAILABLE'),
      failure(503, 'DATABASE_UNAVAILABLE'),
      failure(503, 'DATABASE_UNAVAILABLE'),
      accepted({}),
    ]);
    const first = await attemptAuthorize(deps, target, REF);
    expect(first.kind).toBe('failed');
    const second = await attemptAuthorize(deps, target, REF);
    expect(second.kind).toBe('accepted');
    const keys = new Set(sent.map((s) => s.input.idempotencyKey));
    expect(keys.size).toBe(1);
    // bounded: three attempts by the client, then only the person's own send (never a loop)
    expect(sent).toHaveLength(4);
  });

  it('offline: nothing is sent and the result is offline, never done', async () => {
    const { deps, sent } = await book([]);
    const offline = { ...deps, online: () => false };
    expect(await attemptAuthorize(offline, target, REF)).toEqual({ kind: 'offline' });
    expect(await attemptCreate(offline, WO, null)).toEqual({ kind: 'offline' });
    expect(sent).toEqual([]);
  });
});

describe('FIX-HO-013 D-8, D-9, D-10: every answer, settled from the server only', () => {
  it('the 202 is "accepted" (asked), and the words say nothing is confirmed (rule 1)', async () => {
    const { deps } = await book([
      accepted({ payment: paymentBody({ state: 'AUTHORIZATION_PENDING' }) }),
    ]);
    expect((await attemptAuthorize(deps, target, REF)).kind).toBe('accepted');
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
