import type { ApiFailure, ApiResult } from '@fixora/api-client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createReporter } from '../reporting';
import type { ClientReport } from '../reporting';
import { scriptedProvider } from '../test-services';
import { createSessionController } from '@fixora/auth-client';
import type { Change, Question } from './answers';
import { createIntakeFlow, intakeUrl } from './flow';

const CASE = '33333333-3333-4333-8333-333333333333';
const PROPERTY = '44444444-4444-4444-8444-444444444444';
const ANSWER = 'zq-private-answer-7731';

const question = (key: string, answer_type: 'text' | 'yes_no' = 'text'): Question => ({
  question_key: key,
  section: 'intake',
  prompt: 'p',
  answer_type,
  required: false,
});
const change = (key: string, wire: string | boolean): Change => ({
  question: question(key, typeof wire === 'boolean' ? 'yes_no' : 'text'),
  wire,
});

const apiFailure = (status: number, code: string, details = {}): ApiFailure => ({
  kind: 'api',
  status,
  code,
  message: 'm',
  retryable: false,
  details,
  correlationId: '55555555-5555-4555-8555-555555555555',
});
const fail = <T>(failure: ApiFailure): ApiResult<T> => ({ ok: false, failure });
const good = <T>(data: T): ApiResult<T> => ({ ok: true, data, replayed: false }) as ApiResult<T>;

interface Call {
  readonly operation: string;
  readonly input: {
    readonly params?: unknown;
    readonly query?: unknown;
    readonly body?: { readonly expected_version?: number };
    readonly idempotencyKey?: string;
    readonly correlationId?: string;
  };
}

function setup(answerer: (call: Call, index: number) => ApiResult<unknown>) {
  const calls: Call[] = [];
  const reports: ClientReport[] = [];
  const api = {
    call: (operation: string, input: Call['input']) => {
      calls.push({ operation, input });
      return Promise.resolve(answerer({ operation, input }, calls.length - 1));
    },
  } as never;
  const session = createSessionController({ provider: scriptedProvider() });
  const flow = createIntakeFlow(
    {
      api,
      session,
      reporter: createReporter((r) => reports.push(r)),
      sleep: () => Promise.resolve(),
    },
    () => '/diagnose/intake',
  );
  return { flow, calls, reports };
}

const caseAt = (version: number, answers: unknown[] = []) => ({
  diagnostic_case_id: CASE,
  property_id: PROPERTY,
  version,
  status: 'DRAFT',
  intake_answers: answers,
});
const NOTICES = [
  { outcome: 'allow', text: 'A' },
  { outcome: 'review', text: 'R' },
  { outcome: 'deny', text: 'D' },
] as const;

afterEach(() => {
  vi.restoreAllMocks();
});

describe('idempotency (AC-03, Idempotency)', () => {
  it('a retried create after a failure reuses the key, so it makes one case', async () => {
    const { flow, calls } = setup((_c, i) =>
      i === 0 ? fail(apiFailure(500, 'INTERNAL_UNEXPECTED')) : good(caseAt(1)),
    );
    const first = await flow.createCase(PROPERTY);
    expect(first.ok).toBe(false);
    const second = await flow.createCase(PROPERTY);
    expect(second.ok).toBe(true);
    expect(calls).toHaveLength(2);
    expect(calls[1]?.input.idempotencyKey).toBe(calls[0]?.input.idempotencyKey);
  });

  it('FIX-HO-020 AC-2: diagnostic_started carries the correlation id of the call Fixora answered, and a failure reports no start', async () => {
    const { flow, calls, reports } = setup((_c, i) =>
      i === 0 ? fail(apiFailure(500, 'INTERNAL_UNEXPECTED')) : good(caseAt(1)),
    );
    await flow.createCase(PROPERTY);
    expect(reports).toEqual([]);
    await flow.createCase(PROPERTY);
    expect(reports).toHaveLength(1);
    expect(reports[0]?.name).toBe('diagnostic_started');
    expect(calls[1]?.input.correlationId).toMatch(/^[0-9a-f-]{36}$/);
    expect(reports[0]?.correlationId).toBe(calls[1]?.input.correlationId);
  });

  it('a different property is a different intent; a success drops the key', async () => {
    const { flow, calls } = setup((_c, i) =>
      i === 0 ? fail(apiFailure(500, 'INTERNAL_UNEXPECTED')) : good(caseAt(1)),
    );
    await flow.createCase(PROPERTY);
    await flow.createCase('66666666-6666-4666-8666-666666666666');
    expect(calls[1]?.input.idempotencyKey).not.toBe(calls[0]?.input.idempotencyKey);
    await flow.createCase('66666666-6666-4666-8666-666666666666');
    expect(calls[2]?.input.idempotencyKey).not.toBe(calls[1]?.input.idempotencyKey);
  });

  it('a retried safety check reuses the key; an edited answer replaces the key', async () => {
    let failing = true;
    const { flow, calls } = setup((c) => {
      if (c.operation === 'recordIntakeAnswer') {
        return failing ? fail(apiFailure(500, 'INTERNAL_UNEXPECTED')) : good(caseAt(2));
      }
      return failing
        ? fail(apiFailure(500, 'INTERNAL_UNEXPECTED'))
        : good({
            diagnostic_case_id: CASE,
            safety_check: { outcome: 'review', allows_result: false, reason_codes: [] },
          });
    });
    await flow.saveAnswers(CASE, 1, [change('a', 'one')]);
    await flow.saveAnswers(CASE, 1, [change('a', 'one')]);
    await flow.saveAnswers(CASE, 1, [change('a', 'edited')]);
    expect(calls[1]?.input.idempotencyKey).toBe(calls[0]?.input.idempotencyKey);
    expect(calls[2]?.input.idempotencyKey).not.toBe(calls[0]?.input.idempotencyKey);
    await flow.checkSafety(CASE, NOTICES);
    await flow.checkSafety(CASE, NOTICES);
    expect(calls[4]?.input.idempotencyKey).toBe(calls[3]?.input.idempotencyKey);
    failing = false;
  });
});

describe('saving answers (AC-02) and concurrency', () => {
  it('sends each answer at the version the last one returned', async () => {
    let version = 1;
    const { flow, calls } = setup(() => good(caseAt(++version)));
    const result = await flow.saveAnswers(CASE, 1, [change('a', 'x'), change('b', true)]);
    expect(calls.map((c) => c.input.body?.expected_version)).toEqual([1, 2]);
    expect(result.ok && result.version).toBe(3);
  });

  it('stops at the first failure and reports the last good version (stale version: conflict)', async () => {
    const { flow, calls } = setup((_c, i) =>
      i === 0 ? good(caseAt(2)) : fail(apiFailure(409, 'VERSION_CONFLICT', { current_version: 5 })),
    );
    const result = await flow.saveAnswers(CASE, 1, [
      change('a', 'x'),
      change('b', 'y'),
      change('c', 'z'),
    ]);
    expect(calls).toHaveLength(2);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.outcome.state).toBe('conflict');
    expect(result.version).toBe(2);
    expect(result.case?.version).toBe(2);
  });
});

describe('failure states (AC-05, Failure Flows)', () => {
  const cases: readonly [string, ApiFailure, string][] = [
    ['server down', apiFailure(503, 'DATABASE_UNAVAILABLE'), 'unavailable'],
    [
      'policy down at the check: retryable, nothing stored',
      apiFailure(503, 'DIAGNOSIS_SAFETY_POLICY_UNAVAILABLE'),
      'unavailable',
    ],
    ['session expired', apiFailure(401, 'AUTH_REQUIRED'), 'session_expired'],
    ['access denied (AC-09)', apiFailure(403, 'AUTH_FORBIDDEN'), 'forbidden'],
    ['not found', apiFailure(404, 'DIAGNOSIS_CASE_NOT_FOUND'), 'not_found'],
    [
      'offline',
      { kind: 'network', correlationId: '55555555-5555-4555-8555-555555555555' },
      'offline',
    ],
  ];
  for (const [name, failure, state] of cases) {
    it(`${name} is the ${state} state, and a check that failed produced no outcome view`, async () => {
      const { flow, reports } = setup(() => fail(failure));
      const sent = await flow.checkSafety(CASE, NOTICES);
      expect(sent.ok).toBe(false);
      if (sent.ok) return;
      expect(sent.outcome.state).toBe(state);
      expect(reports.map((r) => r.name)).not.toContain('diagnostic_safety_shown');
    });
  }

  it('after session expiry the retry reuses the key and goes through (the screen kept the draft)', async () => {
    let expired = true;
    const { flow, calls } = setup(() =>
      expired ? fail(apiFailure(401, 'AUTH_REQUIRED')) : good(caseAt(2)),
    );
    const first = await flow.saveAnswers(CASE, 1, [change('a', 'x')]);
    expect(!first.ok && first.outcome.state).toBe('session_expired');
    expired = false;
    const second = await flow.saveAnswers(CASE, 1, [change('a', 'x')]);
    expect(second.ok).toBe(true);
    const keys = new Set(calls.map((c) => c.input.idempotencyKey));
    expect(keys.size).toBe(1);
  });
});

describe('safety check outcome (AC-04)', () => {
  it('turns the server outcome into the view and reports names and the closed outcome only', async () => {
    const { flow, reports } = setup(() =>
      good({
        diagnostic_case_id: CASE,
        safety_check: { outcome: 'review', allows_result: false, reason_codes: ['X'] },
      }),
    );
    const sent = await flow.checkSafety(CASE, NOTICES);
    expect(sent.ok && sent.view).toEqual({ kind: 'held', outcome: 'review', notice: 'R' });
    expect(reports.map((r) => [r.name, r.state])).toEqual([['diagnostic_safety_shown', 'review']]);
  });
});

describe('AC-08: no answer content in any log, event or URL (capture test)', () => {
  it('a whole flow with a distinctive answer leaves it in no report, URL, parameter or console line', async () => {
    const consoleSpies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => undefined),
    );
    let version = 1;
    const { flow, calls, reports } = setup((c) => {
      if (c.operation === 'createDiagnosticCase') return good(caseAt(1));
      if (c.operation === 'recordIntakeAnswer') return good(caseAt(++version));
      return good({ safety_check: { outcome: 'review', allows_result: false, reason_codes: [] } });
    });
    const created = await flow.createCase(PROPERTY);
    expect(created.ok).toBe(true);
    const saved = await flow.saveAnswers(CASE, 1, [
      change('placeholder_issue_description', ANSWER),
    ]);
    expect(saved.ok).toBe(true);
    await flow.checkSafety(CASE, NOTICES);

    // the capture is real: the flow reported, and the answer travelled only in the request body
    // started, answered, safety shown (the submit event moved to FIX-HO-005 with the submit)
    expect(reports.length).toBeGreaterThanOrEqual(3);
    expect(calls.some((c) => JSON.stringify(c.input.body ?? {}).includes(ANSWER))).toBe(true);
    expect(JSON.stringify(reports)).not.toContain(ANSWER);
    for (const call of calls) {
      expect(JSON.stringify({ p: call.input.params, q: call.input.query })).not.toContain(ANSWER);
    }
    expect(intakeUrl(CASE)).not.toContain(ANSWER);
    expect(intakeUrl(CASE)).toBe(`/diagnose/intake?case=${CASE}`);
    for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
    // no event names a question key or a case id either
    expect(JSON.stringify(reports)).not.toContain('placeholder_issue_description');
    expect(JSON.stringify(reports)).not.toContain(CASE);
  });

  it('positive control: a closed value sent through the real reporter is captured; since FIX-HO-020 the answer is refused even in an allowed field', () => {
    const reports: ClientReport[] = [];
    const reporter = createReporter((r) => reports.push(r));
    reporter.report({
      kind: 'funnel',
      name: 'diagnostic_safety_shown',
      route: '/r',
      state: 'deny',
    });
    expect(JSON.stringify(reports)).toContain('deny');
    // FIX-HO-020 D-5: `state` is a closed vocabulary, so the answer cannot ride in it
    reporter.report({
      kind: 'funnel',
      name: 'diagnostic_safety_shown',
      route: '/r',
      state: ANSWER,
    });
    // and the real reporter refuses a field it does not allow, so an answer cannot ride in one
    reporter.report({ kind: 'funnel', name: 'x', route: '/r', answer: ANSWER });
    expect(reports).toHaveLength(1);
    expect(JSON.stringify(reports)).not.toContain(ANSWER);
  });
});
