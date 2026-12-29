import type { ApiClient, ApiResult, Intent } from '@fixora/api-client';
import { createSessionController } from '@fixora/auth-client';
import { describe, expect, it } from 'vitest';

import { submitCommand } from '../commands';
import { createIntentBook } from '../onboarding-property/intent-book';
import { doc, schema, validate } from '../property-dashboard/contract-schema.test-support';
import { scriptedProvider } from '../test-services';
import {
  DECISION_COPY,
  decisionBody,
  decisionPayload,
  decisionStep,
  sendDecision,
  settleDecision,
} from './decision';
import { CHANGE, V2, WO } from './fixtures.test-support';
import type { PendingChangeView } from './read';

const C = '22222222-2222-4222-8222-222222222222';
const change: PendingChangeView = {
  id: CHANGE,
  version: 2,
  requestedAt: '2030-03-01T15:30:00.000Z',
  baseText: 'Clear the condensate line',
  proposedId: V2,
  proposedText: 'Clear the line and replace the trap',
};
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
const success = { ok: true, status: 200, data: {}, replayed: false, correlationId: C } as const;
const noSleep = () => Promise.resolve();

async function signedIn() {
  const session = createSessionController({ provider: scriptedProvider() });
  await session.restore();
  return session;
}

/** A fake client that records every call with its key and body. */
function recorder(answer: ApiResult<unknown> = success) {
  const calls: { operation: string; input: Record<string, unknown> }[] = [];
  const api = {
    call: (operation: string, input: Record<string, unknown>) => {
      calls.push({ operation, input });
      return Promise.resolve(answer);
    },
  } as unknown as Pick<ApiClient, 'call'>;
  return { api, calls };
}

describe('FIX-HO-012 D-4: the answer sends exactly the change the page rendered', () => {
  it('the body is the change version and the proposed version, valid against the contract, nothing else', () => {
    const body = decisionBody(change);
    expect(body).toEqual({ expected_version: 2, proposed_scope_version_id: V2 });
    expect(validate(schema('ScopeDecisionRequest'), body)).toEqual([]);
  });

  it('approve and reject call their own operation on this work order and change, with the intent key', async () => {
    const intent: Intent = { idempotencyKey: 'key-1', correlationId: C };
    for (const [answer, operation] of [
      ['approve', 'approveScopeChange'],
      ['reject', 'rejectScopeChange'],
    ] as const) {
      const { api, calls } = recorder();
      await sendDecision(api, WO, change, answer, intent);
      expect(calls).toEqual([
        {
          operation,
          input: {
            params: { workOrderId: WO, scopeChangeId: CHANGE },
            body: { expected_version: 2, proposed_scope_version_id: V2 },
            idempotencyKey: 'key-1',
            correlationId: C,
          },
        },
      ]);
      // the published operation takes exactly these path parameters
      const path = (doc.paths as Record<string, unknown>)[
        `/api/v1/work-orders/{workOrderId}/scope-changes/{scopeChangeId}/${answer}`
      ];
      expect(path).toBeDefined();
    }
  });
});

describe('FIX-HO-012 D-8: one intent per answer; a retry or a second tap reuses its key', () => {
  it('the step is the change, the payload the answer with the version and proposal', () => {
    expect(decisionStep(change)).toBe(`scope-change:${CHANGE}`);
    expect(decisionPayload('approve', change)).toBe(`approve:2:${V2}`);
    expect(decisionPayload('reject', change)).not.toBe(decisionPayload('approve', change));
    expect(decisionPayload('approve', { ...change, version: 3 })).not.toBe(
      decisionPayload('approve', change),
    );
  });

  it('after a failed send the same answer reuses the same key; another answer gets a new one', async () => {
    const session = await signedIn();
    const book = createIntentBook();
    const keys: string[] = [];
    const send = (intent: Intent) => {
      keys.push(intent.idempotencyKey);
      return Promise.resolve(failure(503, 'DATABASE_UNAVAILABLE'));
    };
    const once = async (payload: string) => {
      const known = book.intentFor(decisionStep(change), payload);
      const outcome = await submitCommand({
        session,
        send,
        sleep: noSleep,
        ...(known === undefined ? {} : { intent: known }),
      });
      book.record(decisionStep(change), payload, outcome);
      return outcome;
    };
    await once(decisionPayload('approve', change));
    await once(decisionPayload('approve', change));
    const first = keys[0];
    expect(new Set(keys)).toEqual(new Set([first]));
    await once(decisionPayload('reject', change));
    expect(keys.at(-1)).not.toBe(first);
  });
});

describe('FIX-HO-012 D-4, D-5: the server answer and what the page says', () => {
  const intent: Intent = { idempotencyKey: 'k', correlationId: C };
  it('200 is recorded for the answer sent; nothing is recorded before it', () => {
    expect(settleDecision({ ok: true, data: {}, replayed: false, intent }, 'approve')).toEqual({
      kind: 'recorded',
      answer: 'approve',
    });
    expect(settleDecision({ ok: true, data: {}, replayed: true, intent }, 'reject')).toEqual({
      kind: 'recorded',
      answer: 'reject',
    });
  });

  it('every 409 (stale, already decided, a race) is a conflict; a stale sign-in is the step-up; a refusal is the shared state', async () => {
    const session = await signedIn();
    const run = (answer: ApiResult<never>) =>
      submitCommand({ session, send: () => Promise.resolve(answer), sleep: noSleep });
    for (const code of [
      'SERVICE_SCOPE_VERSION_STALE',
      'SERVICE_INVALID_STATE_TRANSITION',
      'VERSION_CONFLICT',
    ])
      expect(settleDecision(await run(failure(409, code)), 'approve'), code).toEqual({
        kind: 'conflict',
      });
    expect(settleDecision(await run(failure(403, 'AUTH_FORBIDDEN')), 'approve')).toMatchObject({
      kind: 'failed',
      state: 'forbidden',
      reference: C,
    });
    // refused after a try without an answer: nobody can say that nothing was changed
    const answers = [failure(503, 'DATABASE_COMMIT_UNKNOWN'), failure(403, 'AUTH_FORBIDDEN')];
    const late = await submitCommand({
      session,
      send: () => Promise.resolve(answers.shift() ?? failure(500, 'X')),
      sleep: noSleep,
    });
    expect(settleDecision(late, 'approve')).toMatchObject({ kind: 'failed', state: 'key_reused' });
    expect(
      settleDecision(await run(failure(404, 'SERVICE_SCOPE_CHANGE_NOT_FOUND')), 'reject'),
    ).toMatchObject({ kind: 'failed', state: 'not_found' });
    const stale = createSessionController({ provider: scriptedProvider() });
    await stale.restore();
    const outcome = await submitCommand({
      session: stale,
      send: () => Promise.resolve(failure(401, 'AUTH_RECENT_SIGN_IN_REQUIRED')),
      sleep: noSleep,
    });
    expect(settleDecision(outcome, 'approve')).toEqual({ kind: 'step_up' });
  });

  it('the words say what the server recorded and promise nothing; the step-up states the 15-minute rule of ADR-0014', () => {
    const all = [
      DECISION_COPY.recorded.approve,
      DECISION_COPY.recorded.reject,
      DECISION_COPY.conflict,
      DECISION_COPY.stepUp,
    ].join(' ');
    expect(/\$|\bprice|\bamount|\bcost|\bpay|\bfee\b|\bcharge/i.test(all)).toBe(false);
    expect(/\bwill\b|\bsoon\b|\bguarantee/i.test(all)).toBe(false);
    expect(DECISION_COPY.conflict).toContain('Nothing was recorded from this answer');
    expect(DECISION_COPY.stepUp).toContain('15 minutes');
  });
});
