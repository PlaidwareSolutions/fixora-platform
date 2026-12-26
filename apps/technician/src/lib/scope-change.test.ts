import type { ApiFailure, ApiResult } from '@fixora/api-client';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { POLL_INTERVAL_MS } from './offers';
import {
  CHANGE_POLL_INTERVAL_MS,
  SCOPE_CHANGE_OPERATIONS,
  decisionNews,
  isRequestRefusal,
  loadScopeChange,
  parseScopeChange,
  pollsNow,
  resolvesChange,
  sendScopeChangeIntent,
  settlePath,
  settleRequest,
  startChangePoll,
} from './scope-change';
import { type ScopeChangeIntent, createScopeChangeIntentStore } from './scope-change-intents';

const REQUEST = '99999999-9999-4999-8999-999999999999';
const WORK_ORDER = '66666666-6666-4666-8666-666666666666';
const OTHER = '65555555-6666-4666-8666-666666666666';
const V1 = '11111111-1111-4111-8111-111111111111';
const V2 = '22222222-2222-4222-8222-222222222222';
const CHANGE = '77777777-7777-4777-8777-777777777777';
const PATH = '88888888-8888-4888-8888-888888888888';
const OWNER = '44444444-4444-4444-8444-444444444444';

const failure = (status: number, code: string, details = {}): ApiResult<never> => ({
  ok: false,
  failure: {
    kind: 'api',
    status,
    code,
    message: 'SERVER TEXT MUST NOT BE READ',
    retryable: false,
    details,
    correlationId: 'ref-1',
  } satisfies ApiFailure,
});
const ok = <T>(data: T): ApiResult<T> => ({
  ok: true,
  status: 200,
  data,
  replayed: false,
  correlationId: 'c',
});
function scripted(...answers: ApiResult<unknown>[]) {
  const seen: { operation: string; input: Record<string, unknown> }[] = [];
  const queue = [...answers];
  return {
    seen,
    api: {
      call: (operation: string, input: Record<string, unknown>) => {
        seen.push({ operation, input });
        return Promise.resolve(queue.shift());
      },
    } as never,
  };
}
const session = {
  withRenewal: <T>(run: () => Promise<T>) => run(),
  // G-CMD-RETRY-PERSON-1: a binding that never goes stale (the helpers take a bound session)
  current: () => true,
} as never;

/** A request body's price (test data). */
const PRICE_BODY = {
  lines: [{ kind: 'LABOR' as const, amount: { amount_minor: 14550, currency: 'USD' } }],
  total: { amount_minor: 14550, currency: 'USD' },
};
const PRICE = {
  total: { amount_minor: 12550, currency: 'USD' },
  lines: [{ kind: 'LABOR', amount: { amount_minor: 12550, currency: 'USD' } }],
};
const version = (id: string, n: number, extra: Record<string, unknown> = {}) => ({
  id,
  work_order_id: WORK_ORDER,
  version_number: n,
  based_on_scope_version_id: null,
  work_description: `Scope ${String(n)}`,
  created_at: '2030-01-05T15:00:00Z',
  price: null,
  ...extra,
});
const change = (status: string, extra: Record<string, unknown> = {}) => ({
  id: CHANGE,
  work_order_id: WORK_ORDER,
  base_scope_version_id: V1,
  proposed_scope_version_id: V2,
  status,
  requested_at: '2030-01-05T16:00:00Z',
  decided_at: status === 'PENDING' ? null : '2030-01-05T17:00:00Z',
  version: 1,
  ...extra,
});
const current = (extra: Record<string, unknown> = {}) => ({
  work_order_id: WORK_ORDER,
  work_order_state: 'ANY_WORD',
  current: version(V1, 1),
  pending_change: null,
  work_order_version: 6,
  can_confirm_scope: false,
  can_start_work: false,
  can_request_scope_change: false,
  can_record_rejection_path: false,
  rejection_path: null,
  can_confirm_scope_with_price: false,
  can_request_scope_change_with_price: true,
  ...extra,
});
const history = (changes: unknown[] = [], extra: Record<string, unknown> = {}) => ({
  work_order_id: WORK_ORDER,
  current_scope_version_id: V1,
  versions: [version(V1, 1), version(V2, 2, { based_on_scope_version_id: V1 })],
  changes,
  ...extra,
});
const recorded = (extra: Record<string, unknown> = {}) => ({
  id: PATH,
  work_order_id: WORK_ORDER,
  scope_change_id: CHANGE,
  choice: 'RESUME',
  chosen_at: '2030-01-05T18:00:00Z',
  confirmed_at: null,
  ...extra,
});

describe('the read as an allowlist (D-3, D-4, D-10)', () => {
  it('reads the two server answers, every change with the server word, and the recorded path', () => {
    const answer = parseScopeChange(
      current({
        can_request_scope_change_with_price: false,
        can_record_rejection_path: false,
        rejection_path: recorded(),
      }),
      history([change('REJECTED')]),
      WORK_ORDER,
    );
    expect(answer.kind).toBe('changes');
    if (answer.kind !== 'changes') return;
    expect(answer.view.canRequest).toBe(false);
    expect(answer.view.canRecordPath).toBe(false);
    expect(answer.view.changes).toEqual([
      {
        id: CHANGE,
        status: 'rejected',
        proposed: {
          id: V2,
          number: 2,
          text: 'Scope 2',
          recordedAt: '2030-01-05T15:00:00Z',
          price: null,
        },
        baseNumber: 1,
        requestedAt: '2030-01-05T16:00:00Z',
        decidedAt: '2030-01-05T17:00:00Z',
      },
    ]);
    expect(answer.view.recordedPath).toEqual({
      changeId: CHANGE,
      choice: 'RESUME',
      chosenAt: '2030-01-05T18:00:00Z',
      confirmedAt: null,
    });
  });

  it('D-4: exactly the server three words are read, each into its own status; any other word is unreadable', () => {
    for (const [word, status] of [
      ['PENDING', 'waiting'],
      ['APPROVED', 'approved'],
      ['REJECTED', 'rejected'],
    ] as const) {
      const answer = parseScopeChange(current(), history([change(word)]), WORK_ORDER);
      expect(answer.kind === 'changes' && answer.view.changes[0]?.status, word).toBe(status);
    }
    for (const word of ['pending', 'WITHDRAWN', 'constructor', 'toString', '', 1, null]) {
      expect(
        parseScopeChange(current(), history([change('PENDING', { status: word })]), WORK_ORDER)
          .kind,
        String(word),
      ).toBe('unreadable');
    }
  });

  it('only the exact boolean true (with a usable version) offers a command', () => {
    for (const value of ['true', 1, {}, null, undefined, false]) {
      const answer = parseScopeChange(
        current({ can_request_scope_change_with_price: value, can_record_rejection_path: value }),
        history(),
        WORK_ORDER,
      );
      expect(answer.kind === 'changes' && answer.view.canRequest, JSON.stringify(value)).toBe(
        false,
      );
      expect(answer.kind === 'changes' && answer.view.canRecordPath, JSON.stringify(value)).toBe(
        false,
      );
    }
    const noVersion = parseScopeChange(
      current({ work_order_version: 0, can_record_rejection_path: true }),
      history(),
      WORK_ORDER,
    );
    expect(noVersion.kind === 'changes' && noVersion.view.canRequest).toBe(false);
    expect(noVersion.kind === 'changes' && noVersion.view.canRecordPath).toBe(false);
    // FIX-TECH-021 D-4: the unpriced statement is never a gate
    const unpriced = parseScopeChange(
      current({ can_request_scope_change: true, can_request_scope_change_with_price: false }),
      history(),
      WORK_ORDER,
    );
    expect(unpriced.kind === 'changes' && unpriced.view.canRequest).toBe(false);
  });

  it('FIX-TECH-021 D-9: a priced version and a priced change are read with their prices, exactly', () => {
    const answer = parseScopeChange(
      current({ current: version(V1, 1, { price: PRICE }) }),
      history([change('PENDING')], {
        versions: [version(V1, 1, { price: PRICE }), version(V2, 2, { price: PRICE })],
      }),
      WORK_ORDER,
    );
    expect(answer.kind === 'changes' && answer.view.changes[0]?.proposed.price?.total).toEqual({
      amountMinor: 12550n,
      currency: 'USD',
    });
    expect(answer.kind === 'changes' && answer.view.scope.current?.price?.total).toEqual({
      amountMinor: 12550n,
      currency: 'USD',
    });
  });

  it('a change or a recorded path naming something the read does not hold is unreadable as a whole', () => {
    for (const bad of [
      history([change('PENDING', { proposed_scope_version_id: OTHER })]),
      history([change('PENDING', { base_scope_version_id: OTHER })]),
      history([change('PENDING', { work_order_id: OTHER })]),
      history([change('PENDING', { requested_at: 'soon' })]),
      history([change('APPROVED', { decided_at: 'later' })]),
      history([change('PENDING', { id: 'x' })]),
      history(['x']),
      history([], { changes: 'none' }),
    ]) {
      expect(parseScopeChange(current(), bad, WORK_ORDER).kind).toBe('unreadable');
    }
    for (const path of [
      recorded({ scope_change_id: OTHER }),
      recorded({ choice: 'resume' }),
      recorded({ chosen_at: 'now' }),
      recorded({ confirmed_at: 'later' }),
      recorded({ work_order_id: OTHER }),
      'RESUME',
    ]) {
      expect(
        parseScopeChange(
          current({ rejection_path: path }),
          history([change('REJECTED')]),
          WORK_ORDER,
        ).kind,
      ).toBe('unreadable');
    }
    // the FIX-TECH-008 allowlist still applies under it
    expect(parseScopeChange(current({ work_order_id: OTHER }), history(), WORK_ORDER).kind).toBe(
      'unreadable',
    );
  });

  it('a path the server holds as confirmed is read with its confirmation instant', () => {
    const answer = parseScopeChange(
      current({ rejection_path: recorded({ confirmed_at: '2030-01-05T19:00:00Z' }) }),
      history([change('REJECTED')]),
      WORK_ORDER,
    );
    expect(answer.kind === 'changes' && answer.view.recordedPath?.confirmedAt).toBe(
      '2030-01-05T19:00:00Z',
    );
  });

  it('the new fields are required in the published contract, so a mocked body cannot drop them', () => {
    const contract = JSON.parse(
      readFileSync(
        resolve(import.meta.dirname, '../../../../contracts/generated/api/openapi.json'),
        'utf8',
      ),
    ) as {
      components: { schemas: Record<string, { required: string[] }> };
    };
    expect(contract.components.schemas.CurrentScopeResponse?.required).toEqual(
      expect.arrayContaining([
        'can_request_scope_change',
        'can_record_rejection_path',
        'rejection_path',
        // FIX-TECH-021 D-4
        'can_request_scope_change_with_price',
      ]),
    );
  });
});

describe('the reads and the poll (D-2, D-6)', () => {
  it('reads the current scope then the history of the work order (exactly two calls)', async () => {
    const { api, seen } = scripted(ok(current()), ok(history()));
    const answer = await loadScopeChange(api, WORK_ORDER, 'corr');
    expect(answer.ok && answer.data.kind).toBe('changes');
    expect(seen.map((s) => s.operation)).toEqual([
      'getCurrentScopeAsTechnician',
      'getScopeHistoryAsTechnician',
    ]);
  });

  it('403 or 404 of either read is refused; a 503 is the failure', async () => {
    for (const answers of [
      [failure(403, 'AUTH_FORBIDDEN')],
      [ok(current()), failure(404, 'NOT_FOUND')],
    ]) {
      const { api } = scripted(...answers);
      const answer = await loadScopeChange(api, WORK_ORDER, 'corr');
      expect(answer.ok && answer.data).toEqual({ kind: 'refused' });
    }
    const { api } = scripted(failure(503, 'SERVICE_PORT_UNAVAILABLE'));
    expect((await loadScopeChange(api, WORK_ORDER, 'corr')).ok).toBe(false);
  });

  it('polls only while a change waits and nothing is being sent, at the inbox interval', () => {
    const waiting = parseScopeChange(
      current({ pending_change: change('PENDING'), can_request_scope_change_with_price: false }),
      history([change('PENDING')]),
      WORK_ORDER,
    );
    const idle = parseScopeChange(current(), history(), WORK_ORDER);
    if (waiting.kind !== 'changes' || idle.kind !== 'changes') throw new Error('fixture');
    expect(pollsNow(waiting.view, false)).toBe(true);
    expect(pollsNow(waiting.view, true)).toBe(false);
    expect(pollsNow(idle.view, false)).toBe(false);
    expect(pollsNow(undefined, false)).toBe(false);
    expect(CHANGE_POLL_INTERVAL_MS).toBe(POLL_INTERVAL_MS);
    expect(CHANGE_POLL_INTERVAL_MS).toBe(30_000);
  });
});

const answerOf = (state: string, code = 'X', details = {}, status = 409) =>
  ({
    ok: false,
    state,
    failure: {
      kind: 'api',
      status,
      code,
      message: 'm',
      retryable: false,
      details,
      correlationId: 'ref-9',
    },
    intent: { idempotencyKey: 'k', correlationId: 'c' },
  }) as never;
const success = { ok: true, data: { work_order: {} }, replayed: false } as never;

describe('the request settle table (plan section 3)', () => {
  it.each([
    ['forbidden', 'AUTH_FORBIDDEN', {}, 'request_forbidden'],
    ['not_found', 'SERVICE_WORK_ORDER_NOT_FOUND', {}, 'request_forbidden'],
    ['conflict', 'SERVICE_SCOPE_CHANGE_PENDING', {}, 'request_pending'],
    ['conflict', 'VERSION_CONFLICT', {}, 'request_conflict'],
    ['conflict', 'SERVICE_SCOPE_VERSION_STALE', {}, 'request_conflict'],
    ['conflict', 'SERVICE_INVALID_STATE_TRANSITION', {}, 'request_conflict'],
    ['conflict', 'SERVICE_WRITE_NOT_ALLOWED_IN_STATE', {}, 'request_conflict'],
    [
      'conflict',
      'SERVICE_PRECONDITION_NOT_MET',
      { precondition: 'NO_AUTHORISED_SCOPE' },
      'request_conflict',
    ],
    [
      'conflict',
      'SERVICE_PRECONDITION_NOT_MET',
      { precondition: 'PRICE_REQUIRED' },
      'request_invalid',
    ],
    ['key_reused', 'IDEMPOTENCY_KEY_REUSED', {}, 'request_key_reused'],
    ['conflict', 'SERVICE_IDEMPOTENCY_MISMATCH', {}, 'request_key_reused'],
    ['unavailable', 'SERVICE_PORT_UNAVAILABLE', {}, 'request_not_delivered'],
    ['rate_limited', 'RATE_LIMITED', {}, 'request_not_delivered'],
    ['session_expired', 'AUTH_REQUIRED', {}, 'request_not_delivered'],
    ['provider_unavailable', 'AUTH_PROVIDER_UNAVAILABLE', {}, 'request_not_delivered'],
    ['unavailable', 'DATABASE_COMMIT_UNKNOWN', {}, 'request_unconfirmed'],
    ['timeout', 'API_REQUEST_TIMEOUT', {}, 'request_unconfirmed'],
    ['offline', 'X', {}, 'request_unconfirmed'],
    ['in_progress', 'IDEMPOTENCY_REQUEST_IN_PROGRESS', {}, 'request_unconfirmed'],
    ['unexpected', 'X', {}, 'request_unconfirmed'],
    ['not_registered', 'API_ACTOR_NOT_REGISTERED', {}, 'request_refused'],
    ['account_restricted', 'IDENTITY_ACCOUNT_RESTRICTED', {}, 'request_failed'],
  ])('%s %s %j -> %s', (state, code, details, kind) => {
    expect(settleRequest(answerOf(state, code, details)).kind).toBe(kind);
  });

  it('a 2xx (first answer or replay) is requested; a 400 names the words field only', () => {
    expect(settleRequest(success)).toEqual({ kind: 'requested' });
    expect(
      settleRequest(
        answerOf('validation', 'SERVICE_REQUEST_INVALID', {
          fields: ['work_description', 'other'],
        }),
      ),
    ).toEqual({ kind: 'request_invalid', fields: ['work_description'] });
    // FIX-TECH-021 D-10: the price paths, in words; PRICE_REQUIRED is a price not taken
    expect(
      settleRequest(answerOf('validation', 'SERVICE_REQUEST_INVALID', { fields: ['price.total'] })),
    ).toEqual({ kind: 'request_invalid', fields: ['price_total'] });
    expect(
      settleRequest(
        answerOf('conflict', 'SERVICE_PRECONDITION_NOT_MET', { precondition: 'PRICE_REQUIRED' }),
      ),
    ).toEqual({ kind: 'request_invalid', fields: ['price'] });
    expect(
      settleRequest(answerOf('validation', 'SERVICE_REQUEST_INVALID', { fields: 'x' })),
    ).toEqual({ kind: 'request_invalid', fields: [] });
  });

  it('G-SVC-006-1: a price below the minimum carries the server amount; no minimum in force is its own answer; both keep the words', () => {
    const minimum = { amount_minor: 5000, currency: 'USD' };
    const below = settleRequest(
      answerOf('validation', 'SERVICE_PRICE_BELOW_MINIMUM', { minimum, placeholder: true }),
    );
    expect(below).toEqual({
      kind: 'request_below_minimum',
      minimum: { amountMinor: 5000n, currency: 'USD' },
      placeholder: true,
    });
    // an amount this app cannot read is not shown, and never turns the refusal into anything else
    expect(
      settleRequest(answerOf('validation', 'SERVICE_PRICE_BELOW_MINIMUM', { minimum: '50.00' })),
    ).toEqual({ kind: 'request_below_minimum', minimum: null, placeholder: false });
    const none = settleRequest(
      answerOf('validation', 'SERVICE_MINIMUM_PRICE_NOT_USABLE', { ops_review: true }),
    );
    expect(none).toEqual({ kind: 'request_minimum_unusable' });
    expect([isRequestRefusal(below), isRequestRefusal(none)]).toEqual([true, true]);
  });

  it('only a definitive answer resolves the key; every refusal of a request keeps the words', () => {
    for (const kind of ['request_unconfirmed', 'request_not_delivered'] as const) {
      expect(resolvesChange({ kind }), kind).toBe(false);
    }
    expect(resolvesChange({ kind: 'request_failed', state: 'x', reference: 'r' })).toBe(false);
    for (const kind of [
      'request_forbidden',
      'request_pending',
      'request_conflict',
      'request_key_reused',
      'request_refused',
    ] as const) {
      expect(resolvesChange({ kind }), kind).toBe(true);
      expect(isRequestRefusal({ kind }), kind).toBe(true);
    }
    expect(isRequestRefusal({ kind: 'requested' })).toBe(false);
    expect(isRequestRefusal({ kind: 'path_changed' })).toBe(false);
  });
});

describe('the path settle table (plan section 3)', () => {
  it.each([
    ['forbidden', 'AUTH_FORBIDDEN', 'path_forbidden'],
    ['not_found', 'X', 'path_forbidden'],
    ['conflict', 'SERVICE_WRITE_CONFLICT', 'path_changed'],
    ['conflict', 'VERSION_CONFLICT', 'path_changed'],
    ['conflict', 'SERVICE_WRITE_NOT_ALLOWED_IN_STATE', 'path_changed'],
    ['key_reused', 'IDEMPOTENCY_KEY_REUSED', 'path_key_reused'],
    ['validation', 'SERVICE_REQUEST_INVALID', 'path_invalid'],
    ['unavailable', 'SERVICE_PORT_UNAVAILABLE', 'path_not_delivered'],
    ['provider_unavailable', 'AUTH_PROVIDER_UNAVAILABLE', 'path_not_delivered'],
    ['unavailable', 'DATABASE_COMMIT_UNKNOWN', 'path_unconfirmed'],
    ['timeout', 'X', 'path_unconfirmed'],
    ['not_registered', 'API_ACTOR_NOT_REGISTERED', 'path_refused'],
    ['account_restricted', 'IDENTITY_ACCOUNT_RESTRICTED', 'path_failed'],
  ])('%s %s -> %s', (state, code, kind) => {
    expect(settlePath(answerOf(state, code)).kind).toBe(kind);
  });

  it('a 2xx is recorded; an unknown answer keeps its key', () => {
    expect(settlePath(success)).toEqual({ kind: 'path_recorded' });
    expect(resolvesChange({ kind: 'path_unconfirmed' })).toBe(false);
    expect(resolvesChange({ kind: 'path_not_delivered' })).toBe(false);
    expect(resolvesChange({ kind: 'path_failed', state: 'x', reference: 'r' })).toBe(false);
    expect(resolvesChange({ kind: 'path_changed' })).toBe(true);
  });
});

describe('the sends (D-8, D-10)', () => {
  const store = createScopeChangeIntentStore(undefined);
  const request = (
    store.begin(REQUEST, OWNER, WORK_ORDER, 'request', {
      expected_version: 6,
      work_description: 'Clear the line and replace the trap.',
      price: PRICE_BODY,
    }) as { intent: ScopeChangeIntent }
  ).intent;

  it('FIX-TECH-021 D-8: calls requestScopeChangeV2 with the stored words, price, version and key; a retried timeout keeps all four', async () => {
    const { api, seen } = scripted(
      { ok: false, failure: { kind: 'timeout', correlationId: 'x' } },
      ok({ work_order: { id: WORK_ORDER } }),
    );
    const outcome = await sendScopeChangeIntent(api, session, request, {
      sleep: () => Promise.resolve(),
    });
    expect(outcome.ok).toBe(true);
    expect(SCOPE_CHANGE_OPERATIONS).toEqual(['requestScopeChangeV2', 'recordRejectionPathChoice']);
    expect(seen.map((s) => s.operation)).toEqual(['requestScopeChangeV2', 'requestScopeChangeV2']);
    for (const call of seen) {
      // FIX-TECH-021 D-8: the words, the version and the stored price, always; no other field
      expect(call.input).toEqual({
        params: { workOrderId: WORK_ORDER },
        body: {
          expected_version: 6,
          work_description: 'Clear the line and replace the trap.',
          price: PRICE_BODY,
        },
        idempotencyKey: request.idempotencyKey,
        correlationId: request.correlationId,
      });
    }
  });

  it('calls recordRejectionPathChoice with the stored choice, version and key on every retry', async () => {
    const other = createScopeChangeIntentStore(undefined);
    const path = (
      other.begin(REQUEST, OWNER, WORK_ORDER, 'path', {
        expected_version: 9,
        choice: 'CANCEL',
      }) as {
        intent: ScopeChangeIntent;
      }
    ).intent;
    const { api, seen } = scripted(
      { ok: false, failure: { kind: 'timeout', correlationId: 'x' } },
      ok({ work_order: { id: WORK_ORDER } }),
    );
    await sendScopeChangeIntent(api, session, path, { sleep: () => Promise.resolve() });
    expect(seen).toHaveLength(2);
    for (const call of seen) {
      expect(call).toEqual({
        operation: 'recordRejectionPathChoice',
        input: {
          params: { workOrderId: WORK_ORDER },
          body: { expected_version: 9, choice: 'CANCEL' },
          idempotencyKey: path.idempotencyKey,
          correlationId: path.correlationId,
        },
      });
    }
  });
});

describe('review m2: a decision between two reads is news', () => {
  const viewOf = (status: string) => {
    const answer = parseScopeChange(current(), history([change(status)]), WORK_ORDER);
    if (answer.kind !== 'changes') throw new Error('fixture');
    return answer.view;
  };
  it('waiting then approved or rejected is announced with the version; nothing else is', () => {
    expect(decisionNews(viewOf('PENDING'), viewOf('APPROVED'))).toBe(
      'The homeowner approved the change to version 2.',
    );
    expect(decisionNews(viewOf('PENDING'), viewOf('REJECTED'))).toBe(
      'The homeowner rejected the change to version 2.',
    );
    expect(decisionNews(viewOf('PENDING'), viewOf('PENDING'))).toBeUndefined();
    expect(decisionNews(viewOf('APPROVED'), viewOf('APPROVED'))).toBeUndefined();
    expect(decisionNews(undefined, viewOf('APPROVED'))).toBeUndefined();
  });
});

describe('review m8: the poll driver (fake clock)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });
  const flush = async () => {
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  };

  it('two calls per 30 s tick; none while hidden; none once a decision ends the wait or a send is unresolved; none after stop', async () => {
    vi.useFakeTimers();
    const { api, seen } = scripted(
      ...Array.from({ length: 20 }, (_, i) => (i % 2 === 0 ? ok(current()) : ok(history()))),
    );
    let visible = true;
    let waiting = true;
    const applied: unknown[] = [];
    const stop = startChangePoll({
      intervalMs: CHANGE_POLL_INTERVAL_MS,
      isVisible: () => visible,
      shouldPoll: () => waiting,
      load: () => loadScopeChange(api, WORK_ORDER, 'corr'),
      apply: (answer) => applied.push(answer),
    });
    // nothing at start: the screen has just read
    await flush();
    expect(seen).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(CHANGE_POLL_INTERVAL_MS - 1);
    expect(seen).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    await flush();
    expect(seen.map((s) => s.operation)).toEqual([
      'getCurrentScopeAsTechnician',
      'getScopeHistoryAsTechnician',
    ]);
    expect(applied).toHaveLength(1);
    visible = false;
    await vi.advanceTimersByTimeAsync(CHANGE_POLL_INTERVAL_MS * 2);
    expect(seen).toHaveLength(2);
    visible = true;
    waiting = false; // a decision was read, or a send is unresolved
    await vi.advanceTimersByTimeAsync(CHANGE_POLL_INTERVAL_MS * 2);
    expect(seen).toHaveLength(2);
    waiting = true;
    await vi.advanceTimersByTimeAsync(CHANGE_POLL_INTERVAL_MS);
    await flush();
    expect(seen).toHaveLength(4);
    stop();
    await vi.advanceTimersByTimeAsync(CHANGE_POLL_INTERVAL_MS * 3);
    expect(seen).toHaveLength(4);
  });

  it('one tick at a time, and no answer is applied after stop', async () => {
    vi.useFakeTimers();
    let release: (() => void) | undefined;
    let loads = 0;
    const applied: unknown[] = [];
    const stop = startChangePoll({
      intervalMs: 1000,
      isVisible: () => true,
      shouldPoll: () => true,
      load: () => {
        loads += 1;
        return new Promise((resolve) => {
          release = () => {
            resolve(ok({ kind: 'refused' as const }));
          };
        });
      },
      apply: (answer) => applied.push(answer),
    });
    await vi.advanceTimersByTimeAsync(3500);
    expect(loads).toBe(1);
    stop();
    release?.();
    await flush();
    expect(applied).toHaveLength(0);
  });
});
