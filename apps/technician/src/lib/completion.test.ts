import type {
  ApiFailure,
  ApiResult,
  CommandOutcome,
  WorkOrderCommandResponse,
} from '@fixora/api-client';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  COMPLETION_OPERATIONS,
  COMPLETION_STATUSES,
  type CompletionSettled,
  confirmsCompletion,
  loadCompletion,
  parseCompletion,
  retriesSameKey,
  sendCompletion,
  settleCompletion,
} from './completion';

const WORK_ORDER = '66666666-6666-4666-8666-666666666666';
const OTHER = '77777777-7777-4777-8777-777777777777';

const body = (over: Record<string, unknown> = {}, check: Record<string, unknown> = {}) => ({
  work_order_id: WORK_ORDER,
  evidence: [],
  can_add_evidence: true,
  evidence_limits: null,
  can_complete_work: true,
  work_order_version: 7,
  completion_check: {
    status: 'READY',
    missing_kinds: [],
    required_evidence: [{ evidence_kind: 'AFTER', minimum: 1, verified_count: 1 }],
    ...check,
  },
  ...over,
});
const ok = <T>(data: T, status = 200): ApiResult<T> => ({
  ok: true,
  status,
  data,
  replayed: false,
  correlationId: 'c',
});
const apiFailure = (status: number, code: string, details: Record<string, unknown> = {}) =>
  ({
    kind: 'api',
    status,
    code,
    message: 'SERVER TEXT MUST NOT BE READ',
    retryable: false,
    details,
    correlationId: 'ref-1',
  }) satisfies ApiFailure;
const failed = (
  state: string,
  failure: ApiFailure = apiFailure(500, 'X'),
): CommandOutcome<WorkOrderCommandResponse> =>
  ({
    ok: false,
    state,
    failure,
    intent: { idempotencyKey: 'k', correlationId: 'c' },
  }) as unknown as CommandOutcome<WorkOrderCommandResponse>;
const answered = (workOrder: Record<string, unknown>): CommandOutcome<WorkOrderCommandResponse> =>
  ({
    ok: true,
    data: { work_order: workOrder },
    intent: { idempotencyKey: 'k', correlationId: 'c' },
  }) as unknown as CommandOutcome<WorkOrderCommandResponse>;

describe('the contract (FIX-TECH-012)', () => {
  const contract = JSON.parse(
    readFileSync(
      resolve(import.meta.dirname, '../../../../contracts/generated/api/openapi.json'),
      'utf8',
    ),
  ) as {
    components: {
      schemas: Record<
        string,
        {
          properties: Record<
            string,
            { properties?: Record<string, { enum?: string[]; items?: { enum?: string[] } }> }
          >;
        }
      >;
    };
  };

  it('reads exactly the contract statuses and names only published operations', () => {
    const check =
      contract.components.schemas.CompletionEvidenceListResponse?.properties.completion_check;
    expect([...COMPLETION_STATUSES].sort()).toEqual(
      [...(check?.properties?.status?.enum ?? [])].sort(),
    );
    expect([...COMPLETION_OPERATIONS]).toEqual(['getCompletionEvidence', 'completeWork']);
  });
});

describe('parseCompletion reads the statement as untrusted', () => {
  it('copies the statement, the version and each requirement with the server-named missing mark', () => {
    const answer = parseCompletion(
      body(
        { can_complete_work: false },
        {
          status: 'CONDITIONS_NOT_MET',
          missing_kinds: ['AFTER'],
          required_evidence: [
            { evidence_kind: 'BEFORE', minimum: 2, verified_count: 2 },
            { evidence_kind: 'AFTER', minimum: 1, verified_count: 0 },
          ],
        },
      ),
      WORK_ORDER,
    );
    expect(answer).toEqual({
      kind: 'completion',
      view: {
        workOrderId: WORK_ORDER,
        version: 7,
        status: 'CONDITIONS_NOT_MET',
        canComplete: false,
        requirements: [
          { kind: 'BEFORE', minimum: 2, held: 2, missing: false },
          { kind: 'AFTER', minimum: 1, held: 0, missing: true },
        ],
        missing: ['AFTER'],
      },
    });
  });

  it('the missing mark is the server word, never a comparison of the two numbers', () => {
    // a body whose numbers say "met" while the server names the kind short stays short
    const answer = parseCompletion(
      body(
        { can_complete_work: false },
        {
          status: 'CONDITIONS_NOT_MET',
          missing_kinds: ['AFTER'],
          required_evidence: [{ evidence_kind: 'AFTER', minimum: 1, verified_count: 3 }],
        },
      ),
      WORK_ORDER,
    );
    expect(answer.kind === 'completion' && answer.view.requirements[0]?.missing).toBe(true);
    // and numbers that look short while the server says READY are not marked missing
    const ready = parseCompletion(
      body({}, { required_evidence: [{ evidence_kind: 'AFTER', minimum: 4, verified_count: 0 }] }),
      WORK_ORDER,
    );
    expect(ready.kind === 'completion' && ready.view.requirements[0]?.missing).toBe(false);
  });

  it('only the exact boolean true with READY and a usable version offers the completion', () => {
    const can = (over: Record<string, unknown>, check: Record<string, unknown> = {}) => {
      const answer = parseCompletion(body(over, check), WORK_ORDER);
      return answer.kind === 'completion' && answer.view.canComplete;
    };
    expect(can({})).toBe(true);
    expect(can({ can_complete_work: 'true' })).toBe(false);
    expect(can({ can_complete_work: 1 })).toBe(false);
    expect(can({ work_order_version: 0 })).toBe(false);
    expect(can({ work_order_version: '7' })).toBe(false);
    expect(can({}, { status: 'CONDITIONS_NOT_MET' })).toBe(false);
    expect(can({}, { status: 'UNAVAILABLE' })).toBe(false);
  });

  it('is unreadable as a whole for another work order, an unknown status, kind or count', () => {
    for (const raw of [
      null,
      body({ work_order_id: OTHER }),
      body({ completion_check: null }),
      body({}, { status: 'MAYBE' }),
      body({}, { missing_kinds: ['NOT_A_KIND'] }),
      body({}, { missing_kinds: ['AFTER', 'AFTER'] }),
      body({}, { required_evidence: [{ evidence_kind: 'AFTER', minimum: 0, verified_count: 0 }] }),
      body({}, { required_evidence: [{ evidence_kind: 'AFTER', minimum: 1, verified_count: -1 }] }),
      body(
        {},
        {
          required_evidence: [
            { evidence_kind: 'AFTER', minimum: 1, verified_count: 0 },
            { evidence_kind: 'AFTER', minimum: 1, verified_count: 0 },
          ],
        },
      ),
    ]) {
      expect(parseCompletion(raw, WORK_ORDER)).toEqual({ kind: 'unreadable' });
    }
  });
});

describe('loadCompletion', () => {
  it('reads the evidence read once; a 403 or 404 is the neutral refusal; other failures stay failures', async () => {
    const answers: ApiResult<unknown>[] = [
      ok(body()),
      { ok: false, failure: apiFailure(403, 'AUTH_FORBIDDEN') },
      { ok: false, failure: apiFailure(503, 'SERVICE_PORT_UNAVAILABLE') },
    ];
    const seen: string[] = [];
    const api = {
      call: (operation: string) => {
        seen.push(operation);
        return Promise.resolve(answers.shift());
      },
    } as never;
    const first = await loadCompletion(api, WORK_ORDER, 'c');
    expect(first.ok && first.data.kind).toBe('completion');
    const second = await loadCompletion(api, WORK_ORDER, 'c');
    expect(second.ok && second.data).toEqual({ kind: 'refused' });
    expect((await loadCompletion(api, WORK_ORDER, 'c')).ok).toBe(false);
    expect(seen).toEqual([
      'getCompletionEvidence',
      'getCompletionEvidence',
      'getCompletionEvidence',
    ]);
  });
});

describe('sendCompletion sends exactly the contract', () => {
  const session = {
    withRenewal: <T>(run: () => Promise<T>) => run(),
    // G-CMD-RETRY-PERSON-1: a binding that never goes stale (the helpers take a bound session)
    current: () => true,
  } as never;
  it('sends the confirmed version and nothing else, with the attempt key on every send', async () => {
    const seen: { operation: string; input: Record<string, unknown> }[] = [];
    const api = {
      call: (operation: string, input: Record<string, unknown>) => {
        seen.push({ operation, input });
        return Promise.resolve(ok({ work_order: { id: WORK_ORDER, state: 'COMPLETED' } }));
      },
    } as never;
    const attempt = {
      workOrderId: WORK_ORDER,
      expectedVersion: 7,
      intent: { idempotencyKey: 'key-1', correlationId: 'corr-1' },
    };
    await sendCompletion(api, session, attempt);
    await sendCompletion(api, session, attempt);
    expect(seen.map((s) => s.operation)).toEqual(['completeWork', 'completeWork']);
    expect(seen[0]?.input.body).toEqual({ expected_version: 7 });
    expect(seen[0]?.input.params).toEqual({ workOrderId: WORK_ORDER });
    expect(seen.map((s) => s.input.idempotencyKey)).toEqual(['key-1', 'key-1']);
  });
});

describe('settleCompletion (plan section 3)', () => {
  it('a 200 confirms only for this work order with the server word COMPLETED', () => {
    expect(settleCompletion(answered({ id: WORK_ORDER, state: 'COMPLETED' }), WORK_ORDER)).toEqual({
      kind: 'completed',
    });
    expect(settleCompletion(answered({ id: OTHER, state: 'COMPLETED' }), WORK_ORDER)).toEqual({
      kind: 'unconfirmed',
    });
    expect(
      settleCompletion(answered({ id: WORK_ORDER, state: 'IN_PROGRESS' }), WORK_ORDER),
    ).toEqual({ kind: 'unconfirmed' });
    expect(confirmsCompletion(null, WORK_ORDER)).toBe(false);
  });

  const cases: [string, ApiFailure | undefined, CompletionSettled][] = [
    [
      'validation',
      apiFailure(422, 'SERVICE_COMPLETION_CONDITIONS_NOT_MET', {
        missing_kinds: ['AFTER', 'BEFORE'],
      }),
      { kind: 'not_met', missing: ['BEFORE', 'AFTER'] },
    ],
    [
      'validation',
      apiFailure(422, 'SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED', { ops_review: true }),
      { kind: 'unconfigured' },
    ],
    ['conflict', apiFailure(409, 'VERSION_CONFLICT'), { kind: 'changed' }],
    ['conflict', apiFailure(409, 'SERVICE_INVALID_STATE_TRANSITION'), { kind: 'changed' }],
    ['forbidden', apiFailure(403, 'AUTH_FORBIDDEN'), { kind: 'forbidden' }],
    ['key_reused', apiFailure(409, 'IDEMPOTENCY_KEY_REUSED'), { kind: 'key_reused' }],
    ['validation', apiFailure(400, 'SERVICE_REQUEST_INVALID'), { kind: 'invalid' }],
    ['unavailable', apiFailure(503, 'SERVICE_PORT_UNAVAILABLE'), { kind: 'not_taken' }],
    ['rate_limited', apiFailure(429, 'RATE_LIMITED'), { kind: 'not_taken' }],
    ['unexpected', apiFailure(500, 'DATABASE_COMMIT_UNKNOWN'), { kind: 'unconfirmed' }],
    ['timeout', undefined, { kind: 'unconfirmed' }],
    ['offline', undefined, { kind: 'unconfirmed' }],
    [
      'not_registered',
      apiFailure(403, 'API_ACTOR_NOT_REGISTERED'),
      { kind: 'failed', reference: 'ref-1' },
    ],
    [
      'account_restricted',
      apiFailure(403, 'IDENTITY_ACCOUNT_RESTRICTED'),
      { kind: 'failed', reference: 'ref-1' },
    ],
  ];
  it.each(cases)('%s %o -> %o', (state, failure, expected) => {
    expect(settleCompletion(failed(state, failure), WORK_ORDER)).toEqual(expected);
  });

  it('only an answer that leaves the outcome unknown or not taken keeps the key for Try again', () => {
    const kept = cases.map(([, , settled]) => settled).filter(retriesSameKey);
    expect(kept.map((s) => s.kind).sort()).toEqual([
      'failed',
      'failed',
      'not_taken',
      'not_taken',
      'unconfirmed',
      'unconfirmed',
      'unconfirmed',
    ]);
    expect(retriesSameKey({ kind: 'completed' })).toBe(false);
    expect(retriesSameKey({ kind: 'not_met', missing: [] })).toBe(false);
    expect(retriesSameKey({ kind: 'changed' })).toBe(false);
  });
});
