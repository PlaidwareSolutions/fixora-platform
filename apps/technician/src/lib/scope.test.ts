import type { ApiFailure, ApiResult } from '@fixora/api-client';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  MAX_WORK_DESCRIPTION,
  SCOPE_OPERATIONS,
  isConfirmRefusal,
  loadScope,
  parseScope,
  resolvesScope,
  scopeText,
  sendScopeIntent,
  settleConfirm,
  settleStart,
} from './scope';
import { type ScopeIntent, createScopeIntentStore } from './scope-intents';

const REQUEST = '99999999-9999-4999-8999-999999999999';
const WORK_ORDER = '66666666-6666-4666-8666-666666666666';
const OTHER = '65555555-6666-4666-8666-666666666666';
const V1 = '11111111-1111-4111-8111-111111111111';
const V2 = '22222222-2222-4222-8222-222222222222';
const CHANGE = '77777777-7777-4777-8777-777777777777';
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

const PRICE = {
  total: { amount_minor: 12550, currency: 'USD' },
  lines: [{ kind: 'LABOR', amount: { amount_minor: 12550, currency: 'USD' } }],
};
/** A request body's price (test data): LABOR 100.00 and MATERIALS 25.50 USD. */
const PRICE_BODY = {
  lines: [
    { kind: 'LABOR' as const, amount: { amount_minor: 10000, currency: 'USD' } },
    { kind: 'MATERIALS' as const, amount: { amount_minor: 2550, currency: 'USD' } },
  ],
  total: { amount_minor: 12550, currency: 'USD' },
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
const current = (extra: Record<string, unknown> = {}) => ({
  work_order_id: WORK_ORDER,
  work_order_state: 'ANY_WORD',
  current: null,
  pending_change: null,
  work_order_version: 6,
  can_confirm_scope: false,
  can_confirm_scope_with_price: true,
  can_start_work: false,
  ...extra,
});
const history = (versions: unknown[] = [], extra: Record<string, unknown> = {}) => ({
  work_order_id: WORK_ORDER,
  current_scope_version_id: null,
  versions,
  changes: [],
  ...extra,
});

describe('the read as an allowlist (D-3, D-4, D-10)', () => {
  it('reads the version, the two server answers, the current version and the history', () => {
    const answer = parseScope(
      current({
        current: version(V1, 1),
        can_confirm_scope_with_price: false,
        can_start_work: true,
      }),
      history([version(V1, 1)]),
      WORK_ORDER,
    );
    const v1 = {
      id: V1,
      number: 1,
      text: 'Scope 1',
      recordedAt: '2030-01-05T15:00:00Z',
      price: null,
    };
    expect(answer).toEqual({
      kind: 'scope',
      view: {
        workOrderId: WORK_ORDER,
        version: 6,
        canConfirm: false,
        canStart: true,
        current: v1,
        proposedId: null,
        workInProgress: false,
        history: [v1],
      },
    });
  });

  it('review m5: the work-in-progress word is read exactly, for display only', () => {
    for (const [word, expected] of [
      ['IN_PROGRESS', true],
      ['in_progress', false],
      ['ARRIVED', false],
      [undefined, false],
    ] as const) {
      const answer = parseScope(current({ work_order_state: word }), history(), WORK_ORDER);
      expect(answer.kind === 'scope' && answer.view.workInProgress, String(word)).toBe(expected);
    }
  });

  it('only the exact boolean true (with a usable version) offers a command', () => {
    for (const extra of [
      { can_confirm_scope_with_price: 'true', can_start_work: 1 },
      { can_confirm_scope_with_price: true, can_start_work: true, work_order_version: 0 },
      { can_confirm_scope_with_price: true, can_start_work: true, work_order_version: 1.5 },
      { can_confirm_scope_with_price: undefined, can_start_work: undefined },
      // FIX-TECH-021 D-4: the unpriced statement is never a gate
      { can_confirm_scope: true, can_confirm_scope_with_price: false },
    ]) {
      const answer = parseScope(current(extra), history(), WORK_ORDER);
      expect(answer.kind === 'scope' && [answer.view.canConfirm, answer.view.canStart]).toEqual([
        false,
        false,
      ]);
    }
  });

  it('FIX-TECH-021 D-9: a priced version is read whole through readPrice, exactly', () => {
    const answer = parseScope(
      current({ current: version(V1, 1, { price: PRICE }) }),
      history([version(V1, 1, { price: PRICE })]),
      WORK_ORDER,
    );
    expect(answer.kind === 'scope' && answer.view.current?.price).toEqual({
      lines: [{ kind: 'LABOR', amount: { amountMinor: 12550n, currency: 'USD' } }],
      total: { amountMinor: 12550n, currency: 'USD' },
    });
  });

  it('FIX-TECH-021 D-9: a version whose price is missing or not a whole, exact price makes the read unreadable', () => {
    const usd = (minor: number) => ({ amount_minor: minor, currency: 'USD' });
    const bad: unknown[] = [
      undefined, // the key is required in the answer
      { total: usd(100), lines: [] },
      { total: usd(101), lines: [{ kind: 'LABOR', amount: usd(100) }] },
      { total: usd(100), lines: [{ kind: 'FEE', amount: usd(100) }] },
      { total: usd(0), lines: [{ kind: 'LABOR', amount: usd(0) }] },
      {
        total: usd(100),
        lines: [{ kind: 'LABOR', amount: { amount_minor: 100, currency: 'EUR' } }],
      },
      { total: '1.00', lines: [{ kind: 'LABOR', amount: usd(100) }] },
      {
        total: usd(200),
        lines: [
          { kind: 'LABOR', amount: usd(100) },
          { kind: 'LABOR', amount: usd(100) },
        ],
      },
      { total: usd(100), lines: [{ kind: 'LABOR', amount: usd(100) }], extra: 1 },
    ];
    for (const price of bad) {
      const row = version(V1, 1);
      const raw: Record<string, unknown> = { ...row, price };
      if (price === undefined) delete raw.price;
      expect(parseScope(current(), history([raw]), WORK_ORDER).kind, JSON.stringify(price)).toBe(
        'unreadable',
      );
    }
  });

  it('a pending change is read as the version it proposes, never by its status word', () => {
    const answer = parseScope(
      current({
        current: version(V1, 1),
        pending_change: {
          id: CHANGE,
          work_order_id: WORK_ORDER,
          base_scope_version_id: V1,
          proposed_scope_version_id: V2,
          status: 'ANY_WORD',
          requested_at: '2030-01-05T16:00:00Z',
          decided_at: null,
          version: 1,
        },
      }),
      history([version(V1, 1), version(V2, 2)]),
      WORK_ORDER,
    );
    expect(answer.kind === 'scope' && answer.view.proposedId).toBe(V2);
  });

  it('a body naming another work order, or a version it cannot read whole, is unreadable as a whole', () => {
    for (const [a, b] of [
      [current({ work_order_id: OTHER }), history()],
      [current(), history([], { work_order_id: OTHER })],
      [current({ current: version(V1, 1, { work_order_id: OTHER }) }), history()],
      [current({ current: version(V1, 1, { version_number: 0 }) }), history()],
      [current(), history([version(V1, 1, { work_description: '' })])],
      [current(), history([version(V1, 1, { created_at: 'soon' })])],
      [current({ pending_change: { proposed_scope_version_id: 'x' } }), history()],
      [current(), { ...history(), versions: 'x' }],
      [null, history()],
    ] as const) {
      expect(parseScope(a, b, WORK_ORDER)).toEqual({ kind: 'unreadable' });
    }
  });

  it('review m2: a version the server holds is never refused for its length in UTF-16 units or its format characters', () => {
    const emoji = '\u{1F527}';
    for (const words of [emoji.repeat(4000), '\u200b']) {
      const answer = parseScope(
        current({ current: version(V1, 1, { work_description: words }) }),
        history([version(V1, 1, { work_description: words })]),
        WORK_ORDER,
      );
      expect(answer.kind, JSON.stringify(words.slice(0, 4))).toBe('scope');
    }
    expect(
      parseScope(
        current(),
        history([version(V1, 1, { work_description: emoji.repeat(4001) })]),
        WORK_ORDER,
      ),
    ).toEqual({ kind: 'unreadable' });
  });

  it('scope words keep their line breaks and lose control and format characters', () => {
    expect(scopeText('Clear the line.\nReplace the trap.')).toBe(
      'Clear the line.\nReplace the trap.',
    );
    expect(scopeText('Clear‮ the line​')).toBe('Clear the line');
    expect(scopeText('   ')).toBeUndefined();
    expect(scopeText('x'.repeat(MAX_WORK_DESCRIPTION + 1))).toBeUndefined();
    expect(scopeText('\u{1F527}'.repeat(MAX_WORK_DESCRIPTION))).toBeDefined();
  });

  it('the text limit EQUALS the request bound of the published contract, so it cannot drift', () => {
    const contract = JSON.parse(
      readFileSync(
        resolve(import.meta.dirname, '../../../../contracts/generated/api/openapi.json'),
        'utf8',
      ),
    ) as {
      components: {
        schemas: Record<string, { properties: Record<string, { maxLength?: number }> }>;
      };
    };
    expect(
      contract.components.schemas.ScopeDescriptionRequest?.properties.work_description?.maxLength,
    ).toBe(MAX_WORK_DESCRIPTION);
  });
});

describe('the load: two reads, a refusal is one neutral answer, every other failure stays a failure', () => {
  it('reads the current scope then the history of the work order (two calls)', async () => {
    const { api, seen } = scripted(ok(current()), ok(history()));
    const answer = await loadScope(api, WORK_ORDER, 'corr');
    expect(answer.ok && answer.data.kind).toBe('scope');
    expect(seen.map((s) => [s.operation, s.input.params])).toEqual([
      ['getCurrentScopeAsTechnician', { workOrderId: WORK_ORDER }],
      ['getScopeHistoryAsTechnician', { workOrderId: WORK_ORDER }],
    ]);
  });

  it('403 or 404 of either read is refused; a 503 is the failure', async () => {
    for (const answers of [
      [failure(403, 'AUTH_FORBIDDEN')],
      [failure(404, 'SERVICE_WORK_ORDER_NOT_FOUND')],
      [ok(current()), failure(403, 'AUTH_FORBIDDEN')],
    ]) {
      const { api } = scripted(...answers);
      const answer = await loadScope(api, WORK_ORDER, 'corr');
      expect(answer.ok && answer.data).toEqual({ kind: 'refused' });
    }
    const { api } = scripted(failure(503, 'SERVICE_PORT_UNAVAILABLE'));
    expect((await loadScope(api, WORK_ORDER, 'corr')).ok).toBe(false);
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

describe('the confirm settle table (plan section 3)', () => {
  it.each([
    ['forbidden', 'AUTH_FORBIDDEN', {}, 'confirm_forbidden'],
    ['not_found', 'SERVICE_WORK_ORDER_NOT_FOUND', {}, 'confirm_forbidden'],
    ['conflict', 'VERSION_CONFLICT', {}, 'confirm_conflict'],
    ['conflict', 'SERVICE_SCOPE_VERSION_STALE', {}, 'confirm_conflict'],
    ['conflict', 'SERVICE_INVALID_STATE_TRANSITION', {}, 'confirm_conflict'],
    ['conflict', 'SERVICE_WRITE_NOT_ALLOWED_IN_STATE', {}, 'confirm_conflict'],
    [
      'conflict',
      'SERVICE_PRECONDITION_NOT_MET',
      { precondition: 'NO_SCOPE_VERSION' },
      'confirm_conflict',
    ],
    // FIX-TECH-021 D-10: a price is always sent, so PRICE_REQUIRED is a price not taken
    [
      'conflict',
      'SERVICE_PRECONDITION_NOT_MET',
      { precondition: 'PRICE_REQUIRED' },
      'confirm_invalid',
    ],
    ['key_reused', 'IDEMPOTENCY_KEY_REUSED', {}, 'confirm_key_reused'],
    ['conflict', 'SERVICE_IDEMPOTENCY_MISMATCH', {}, 'confirm_key_reused'],
    ['unavailable', 'SERVICE_PORT_UNAVAILABLE', {}, 'confirm_not_delivered'],
    ['rate_limited', 'RATE_LIMITED', {}, 'confirm_not_delivered'],
    ['session_expired', 'AUTH_REQUIRED', {}, 'confirm_not_delivered'],
    ['unavailable', 'DATABASE_COMMIT_UNKNOWN', {}, 'confirm_unconfirmed'],
    ['timeout', 'API_REQUEST_TIMEOUT', {}, 'confirm_unconfirmed'],
    ['offline', 'X', {}, 'confirm_unconfirmed'],
    ['in_progress', 'IDEMPOTENCY_REQUEST_IN_PROGRESS', {}, 'confirm_unconfirmed'],
    ['unexpected', 'X', {}, 'confirm_unconfirmed'],
    // review m1: refused by the pipeline before any route ran (verified in apps/api pipeline.ts)
    ['not_registered', 'API_ACTOR_NOT_REGISTERED', {}, 'confirm_refused'],
    ['provider_unavailable', 'AUTH_PROVIDER_UNAVAILABLE', {}, 'confirm_not_delivered'],
    // an answer no scope route lists: not proved before a write, so unknown (the key kept)
    ['account_restricted', 'IDENTITY_ACCOUNT_RESTRICTED', {}, 'confirm_failed'],
  ])('%s %s %j -> %s', (state, code, details, kind) => {
    expect(settleConfirm(answerOf(state, code, details)).kind).toBe(kind);
  });

  it('a 200 (first answer or replay) is confirmed; a 400 names the words and the price fields only', () => {
    expect(settleConfirm(success)).toEqual({ kind: 'confirmed' });
    expect(
      settleConfirm(
        answerOf('validation', 'SERVICE_REQUEST_INVALID', {
          fields: ['work_description', 'expected_version', 'x'],
        }),
      ),
    ).toEqual({ kind: 'confirm_invalid', fields: ['work_description'] });
    // FIX-TECH-021 D-10: the server's price paths, in words
    expect(
      settleConfirm(
        answerOf('validation', 'SERVICE_REQUEST_INVALID', {
          fields: ['price.total', 'price.lines[0].amount', 'price', 'prices'],
        }),
      ),
    ).toEqual({ kind: 'confirm_invalid', fields: ['price', 'price_total', 'price_line'] });
    expect(
      settleConfirm(
        answerOf('conflict', 'SERVICE_PRECONDITION_NOT_MET', { precondition: 'PRICE_REQUIRED' }),
      ),
    ).toEqual({ kind: 'confirm_invalid', fields: ['price'] });
    expect(
      settleConfirm(answerOf('validation', 'SERVICE_REQUEST_INVALID', { fields: 'x' })),
    ).toEqual({ kind: 'confirm_invalid', fields: [] });
  });

  it('G-SVC-006-1: a price below the minimum carries the server amount; no minimum in force is its own answer; both keep the words', () => {
    const minimum = { amount_minor: 5000, currency: 'USD' };
    const below = settleConfirm(
      answerOf('validation', 'SERVICE_PRICE_BELOW_MINIMUM', { minimum, placeholder: true }),
    );
    expect(below).toEqual({
      kind: 'confirm_below_minimum',
      minimum: { amountMinor: 5000n, currency: 'USD' },
      placeholder: true,
    });
    // an amount this app cannot read is not shown, and never turns the refusal into anything else
    expect(
      settleConfirm(answerOf('validation', 'SERVICE_PRICE_BELOW_MINIMUM', { minimum: '50.00' })),
    ).toEqual({ kind: 'confirm_below_minimum', minimum: null, placeholder: false });
    const none = settleConfirm(
      answerOf('validation', 'SERVICE_MINIMUM_PRICE_NOT_USABLE', { ops_review: true }),
    );
    expect(none).toEqual({ kind: 'confirm_minimum_unusable' });
    expect([isConfirmRefusal(below), isConfirmRefusal(none)]).toEqual([true, true]);
  });

  it('only a definitive answer resolves the key; every refusal keeps the words', () => {
    for (const kind of ['confirm_unconfirmed', 'confirm_not_delivered'] as const) {
      expect(resolvesScope({ kind }), kind).toBe(false);
    }
    for (const kind of ['confirmed', 'confirm_conflict', 'confirm_refused'] as const) {
      expect(resolvesScope({ kind }), kind).toBe(true);
    }
    // review m1: an answer the table does not know keeps the key (not proved to be before a write)
    expect(
      resolvesScope({ kind: 'confirm_failed', state: 'account_restricted', reference: 'r' }),
    ).toBe(false);
    expect(
      resolvesScope({ kind: 'start_failed', state: 'account_restricted', reference: 'r' }),
    ).toBe(false);
    expect(resolvesScope({ kind: 'start_refused' })).toBe(true);
    expect(isConfirmRefusal({ kind: 'confirm_conflict' })).toBe(true);
    expect(isConfirmRefusal({ kind: 'confirmed' })).toBe(false);
    expect(isConfirmRefusal({ kind: 'confirm_unconfirmed' })).toBe(false);
    expect(isConfirmRefusal({ kind: 'started' })).toBe(false);
  });
});

describe('the start settle table', () => {
  it.each([
    ['forbidden', 'AUTH_FORBIDDEN', 'start_forbidden'],
    ['conflict', 'SERVICE_INVALID_STATE_TRANSITION', 'start_changed'],
    ['conflict', 'VERSION_CONFLICT', 'start_changed'],
    ['key_reused', 'IDEMPOTENCY_KEY_REUSED', 'start_key_reused'],
    ['validation', 'SERVICE_REQUEST_INVALID', 'start_invalid'],
    ['unavailable', 'SERVICE_PORT_UNAVAILABLE', 'start_not_delivered'],
    ['unavailable', 'DATABASE_COMMIT_UNKNOWN', 'start_unconfirmed'],
    ['timeout', 'API_REQUEST_TIMEOUT', 'start_unconfirmed'],
    ['not_registered', 'API_ACTOR_NOT_REGISTERED', 'start_refused'],
    ['provider_unavailable', 'AUTH_PROVIDER_UNAVAILABLE', 'start_not_delivered'],
    ['account_restricted', 'IDENTITY_ACCOUNT_RESTRICTED', 'start_failed'],
  ])('%s %s -> %s', (state, code, kind) => {
    expect(settleStart(answerOf(state, code)).kind).toBe(kind);
  });

  it('a 200 is started; an unknown start keeps its key', () => {
    expect(settleStart(success)).toEqual({ kind: 'started' });
    expect(resolvesScope({ kind: 'start_unconfirmed' })).toBe(false);
    expect(resolvesScope({ kind: 'start_not_delivered' })).toBe(false);
    expect(resolvesScope({ kind: 'started' })).toBe(true);
  });
});

describe('the send (D-6): one key per intent, the stored body unchanged on every retry, no other field', () => {
  const store = createScopeIntentStore(undefined);
  const confirm = (
    store.begin(REQUEST, OWNER, WORK_ORDER, 'confirm', {
      expected_version: 6,
      work_description: 'Clear the line.',
      price: PRICE_BODY,
    }) as { intent: ScopeIntent }
  ).intent;

  it('FIX-TECH-021 D-8: calls confirmScopeV2 with the stored words, price, version and key; a retried timeout keeps all four', async () => {
    const { api, seen } = scripted(
      { ok: false, failure: { kind: 'timeout', correlationId: 'x' } },
      ok({ work_order: { id: WORK_ORDER } }),
    );
    const outcome = await sendScopeIntent(api, session, confirm, {
      sleep: () => Promise.resolve(),
    });
    expect(outcome.ok).toBe(true);
    expect(SCOPE_OPERATIONS).toEqual([
      'getCurrentScopeAsTechnician',
      'getScopeHistoryAsTechnician',
      'confirmScopeV2',
      'startWork',
    ]);
    expect(seen.map((s) => s.operation)).toEqual(['confirmScopeV2', 'confirmScopeV2']);
    for (const call of seen) {
      // FIX-TECH-021 D-8: the words, the version and the price as stored, always; no other field
      expect(call.input).toEqual({
        params: { workOrderId: WORK_ORDER },
        body: {
          expected_version: 6,
          work_description: 'Clear the line.',
          price: PRICE_BODY,
        },
        idempotencyKey: confirm.idempotencyKey,
        correlationId: confirm.correlationId,
      });
    }
  });

  it('calls startWork with the stored version and key on every retry', async () => {
    const other = createScopeIntentStore(undefined);
    const start = (
      other.begin(REQUEST, OWNER, WORK_ORDER, 'start', { expected_version: 9 }) as {
        intent: ScopeIntent;
      }
    ).intent;
    const { api, seen } = scripted(
      { ok: false, failure: { kind: 'timeout', correlationId: 'x' } },
      ok({ work_order: { id: WORK_ORDER } }),
    );
    await sendScopeIntent(api, session, start, { sleep: () => Promise.resolve() });
    expect(seen).toHaveLength(2);
    for (const call of seen) {
      expect(call).toEqual({
        operation: 'startWork',
        input: {
          params: { workOrderId: WORK_ORDER },
          body: { expected_version: 9 },
          idempotencyKey: start.idempotencyKey,
          correlationId: start.correlationId,
        },
      });
    }
  });
});
