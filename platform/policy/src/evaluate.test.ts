import { inspect } from 'node:util';

import { AppError, defineError, isAppError } from '@fixora/platform-errors';
import { isRecord } from '@fixora/shared-types';
import { describe, expect, test } from 'vitest';

import { definePolicy } from './definition.js';
import {
  POLICY_BLOCKED,
  POLICY_REVIEW_REQUIRED,
  POLICY_SOURCE_UNAVAILABLE,
  POLICY_BASIS_NO_ACTIVE_VERSION,
  POLICY_UNRESOLVED,
  isNoActiveVersion,
  noActiveVersionError,
  undecidedVersionOf,
} from './errors.js';
import { assertPolicyAllows, evaluatePolicy, isPolicyDecisionRecord } from './evaluate.js';
import type { PolicySource } from './source.js';
import { createInMemoryPolicySource } from './testing.js';
import { type PolicyVersion, unresolved } from './version.js';

/**
 * A test-only sample policy (AC-01). It invents no business threshold: its limit is a version
 * parameter, so the code holds only the comparison. No business policy is declared anywhere.
 */
const SAMPLE = definePolicy({
  name: 'fixture.sample-limit',
  owner: 'FIX-PLAT-006',
  description: 'Test-only: compares a fixture quantity with a limit supplied by the version.',
  parameters: { limit: 'integer', reviewAbove: 'integer' },
  reasons: ['WITHIN_LIMIT', 'ABOVE_LIMIT', 'NEEDS_REVIEW'],
  evaluate(context, values) {
    const quantity = isRecord(context) ? context.quantity : undefined;
    if (typeof quantity !== 'number') return { outcome: 'review', reasons: ['NEEDS_REVIEW'] };
    if (quantity > values.reviewAbove) return { outcome: 'review', reasons: ['NEEDS_REVIEW'] };
    if (quantity > values.limit) return { outcome: 'deny', reasons: ['ABOVE_LIMIT'] };
    return { outcome: 'allow', reasons: ['WITHIN_LIMIT'] };
  },
});

const SCOPE = { market: 'fixture-market' };
const SUBJECT = { type: 'fixture_request', id: 'request-1' };
const SECRET_FACT = 'fixture-sensitive-context-value';
const AT = new Date('2026-10-04T12:00:00.000Z');
const clock = () => AT;

const version = (id: string, limit: number | ReturnType<typeof unresolved>): PolicyVersion => ({
  policy: SAMPLE.name,
  version: id,
  values: { limit, reviewAbove: 1000 },
});

const sourceWith = (v: PolicyVersion) =>
  createInMemoryPolicySource({ entries: [{ scope: SCOPE, version: v }] });

const input = (quantity: unknown) => ({
  policy: SAMPLE,
  scope: SCOPE,
  subject: SUBJECT,
  context: { quantity: quantity as number, note: SECRET_FACT },
});

/** A source whose answer is whatever the test says, for the fail-closed paths. */
const answering = (value: unknown): PolicySource => ({
  name: 'odd',
  activeVersion: () => Promise.resolve(value as PolicyVersion),
});
const rejecting = (value: unknown): PolicySource => ({
  name: 'down',
  // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- non-Error throws are the case under test
  activeVersion: () => Promise.reject(value),
});

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error('expected a rejection, got a decision');
    },
    (error: unknown) => error,
  );
}
async function appErrorOf(promise: Promise<unknown>): Promise<AppError> {
  const thrown = await rejectionOf(promise);
  if (!isAppError(thrown)) throw new Error(`expected an AppError, got ${String(thrown)}`);
  return thrown;
}
function expectNoLeak(error: AppError, ...values: string[]): void {
  for (const text of [
    error.message,
    JSON.stringify(error),
    JSON.stringify(error.details ?? null),
    inspect(error),
  ]) {
    for (const value of values) expect(text).not.toContain(value);
  }
}

describe('evaluatePolicy: AC-01, a sample decision records its version and rationale', () => {
  test('the record pins the policy, the exact version, the subject, the inputs, the outcome, the reason codes and the time', async () => {
    const record = await evaluatePolicy(input(3), { source: sourceWith(version('v1', 5)), clock });
    expect(record).toEqual({
      policyName: 'fixture.sample-limit',
      policyVersion: 'v1',
      subject: SUBJECT,
      inputs: { scope: SCOPE, context: { quantity: 3, note: SECRET_FACT } },
      outcome: 'allow',
      reasonCodes: ['WITHIN_LIMIT'],
      evaluatedAt: AT,
    });
    expect(Object.isFrozen(record)).toBe(true);
    expect(Object.isFrozen(record.inputs)).toBe(true);
    expect(Object.isFrozen(record.inputs.context)).toBe(true);
    expect(Object.isFrozen(record.reasonCodes)).toBe(true);
    expect(isPolicyDecisionRecord(record)).toBe(true);
  });

  test('the same input under two versions yields records pinned to each version; the threshold lives in the version', async () => {
    const underV1 = await evaluatePolicy(input(7), { source: sourceWith(version('v1', 5)), clock });
    const underV2 = await evaluatePolicy(input(7), {
      source: sourceWith(version('v2', 10)),
      clock,
    });
    expect([underV1.policyVersion, underV1.outcome, underV1.reasonCodes]).toEqual([
      'v1',
      'deny',
      ['ABOVE_LIMIT'],
    ]);
    expect([underV2.policyVersion, underV2.outcome, underV2.reasonCodes]).toEqual([
      'v2',
      'allow',
      ['WITHIN_LIMIT'],
    ]);
  });

  test('the decision is reproducible: the same version, inputs and clock give an equal record', async () => {
    const source = sourceWith(version('v1', 5));
    const first = await evaluatePolicy(input(9), { source, clock });
    const again = await evaluatePolicy(
      {
        policy: SAMPLE,
        scope: first.inputs.scope,
        subject: first.subject,
        context: first.inputs.context,
      },
      { source, clock },
    );
    expect(again).toEqual(first);
    expect(again).not.toBe(first);
  });

  test('the record is a copy: changing the caller objects afterwards changes nothing', async () => {
    const context = { quantity: 2, note: 'x', nested: { level: 1 } };
    const scope = { market: 'fixture-market' };
    const source = createInMemoryPolicySource({ entries: [{ scope, version: version('v1', 5) }] });
    const record = await evaluatePolicy(
      { policy: SAMPLE, scope, subject: SUBJECT, context },
      { source, clock },
    );
    context.nested.level = 99;
    scope.market = 'changed';
    expect(record.inputs).toEqual({
      scope: { market: 'fixture-market' },
      context: { quantity: 2, note: 'x', nested: { level: 1 } },
    });
  });

  test('the version is asked for at the evaluation time and the record carries that time', async () => {
    const seen: Date[] = [];
    const source: PolicySource = {
      name: 'recording',
      activeVersion: (_policy, _scope, at) => {
        seen.push(at);
        return Promise.resolve(version('v1', 5));
      },
    };
    const record = await evaluatePolicy(input(1), { source, clock });
    expect(seen).toEqual([AT]);
    expect(record.evaluatedAt).toEqual(AT);
  });
});

describe('evaluatePolicy: fails closed', () => {
  test('a governed placeholder is POLICY_UNRESOLVED, never a default; the decision reference stays internal', async () => {
    const error = await appErrorOf(
      evaluatePolicy(input(1), { source: sourceWith(version('v3', unresolved('FD-09'))), clock }),
    );
    expect(error.definition).toBe(POLICY_UNRESOLVED);
    expect(String(error.cause)).toContain('awaits FD-09');
    expect(JSON.stringify(error)).not.toContain('FD-09');
    expect(error.details).toBeUndefined();
    // FIX-DIAG-007 review M1: a placeholder is a fault, not the absence of a policy
    expect(isNoActiveVersion(error)).toBe(false);
    // G-SVC-006-1: the server side can tell this cause, and which version waits; the error cannot
    expect(undecidedVersionOf(error)).toBe('v3');
    expect(JSON.stringify(error)).not.toContain('v3');
    for (const other of [noActiveVersionError(), new AppError(POLICY_UNRESOLVED), null, 'v3']) {
      expect(undecidedVersionOf(other)).toBeUndefined();
    }
  });

  test('a placeholder read from stored data is recognised the same way', async () => {
    const stored = {
      policy: SAMPLE.name,
      version: 'v4',
      values: { limit: { kind: 'unresolved', decision: 'FD-12' }, reviewAbove: 10 },
    };
    const error = await appErrorOf(evaluatePolicy(input(1), { source: answering(stored), clock }));
    expect(error.definition).toBe(POLICY_UNRESOLVED);
  });

  test('no active version is POLICY_UNRESOLVED', async () => {
    const error = await appErrorOf(
      evaluatePolicy(input(1), { source: createInMemoryPolicySource({ entries: [] }), clock }),
    );
    expect(error.definition).toBe(POLICY_UNRESOLVED);
    // FIX-DIAG-007 review M1: the one POLICY_UNRESOLVED that means "no policy is active" says so
    expect(isNoActiveVersion(error)).toBe(true);
    expect(error.details).toEqual({ basis: POLICY_BASIS_NO_ACTIVE_VERSION });
    // and a bare POLICY_UNRESOLVED (a resolution fault, another source) does not
    expect(isNoActiveVersion(new AppError(POLICY_UNRESOLVED))).toBe(false);
  });

  test('a version for another scope is not used', async () => {
    const source = createInMemoryPolicySource({
      entries: [{ scope: { market: 'elsewhere' }, version: version('v1', 5) }],
    });
    const error = await appErrorOf(evaluatePolicy(input(1), { source, clock }));
    expect(error.definition).toBe(POLICY_UNRESOLVED);
  });

  test('an AppError the source throws passes through unchanged', async () => {
    const classified = new AppError(
      defineError({
        code: 'FIXTURE_RISK_STORE_UNAVAILABLE',
        category: 'INTERNAL',
        status: 503,
        retryable: true,
        message: 'Fixture store unavailable.',
        owner: 'FIX-PLAT-006',
      }),
    );
    expect(
      await rejectionOf(evaluatePolicy(input(1), { source: rejecting(classified), clock })),
    ).toBe(classified);
  });

  test('any other source throw is POLICY_SOURCE_UNAVAILABLE naming only the source and the class', async () => {
    for (const [thrown, described] of [
      [new Error(SECRET_FACT), 'threw Error'],
      [SECRET_FACT, 'threw string'],
      [undefined, 'threw undefined'],
    ] as const) {
      const error = await appErrorOf(
        evaluatePolicy(input(1), { source: rejecting(thrown), clock }),
      );
      expect(error.definition).toBe(POLICY_SOURCE_UNAVAILABLE);
      expect(error.retryable).toBe(true);
      expect(String(error.cause)).toContain(`policy source "down" ${described}`);
      expectNoLeak(error, SECRET_FACT);
    }
  });

  test('a malformed or mismatched version is POLICY_SOURCE_UNAVAILABLE, never an allow', async () => {
    const malformed: unknown[] = [
      null,
      'v1',
      {},
      { policy: 'fixture.other-policy', version: 'v1', values: { limit: 5, reviewAbove: 10 } },
      { policy: SAMPLE.name, version: '', values: { limit: 5, reviewAbove: 10 } },
      { policy: SAMPLE.name, version: 'v1' },
      { policy: SAMPLE.name, version: 'v1', values: { limit: 5 } },
      { policy: SAMPLE.name, version: 'v1', values: { limit: 5, reviewAbove: 10, extra: 1 } },
      { policy: SAMPLE.name, version: 'v1', values: { limit: '5', reviewAbove: 10 } },
      { policy: SAMPLE.name, version: 'v1', values: { limit: 5.5, reviewAbove: 10 } },
      { policy: SAMPLE.name, version: 'v1', values: { limit: Number.NaN, reviewAbove: 10 } },
      {
        policy: SAMPLE.name,
        version: 'v1',
        values: { limit: { kind: 'unresolved', decision: 'not a reference' }, reviewAbove: 10 },
      },
      new Proxy(
        {},
        {
          ownKeys() {
            throw new Error(SECRET_FACT);
          },
        },
      ),
    ];
    for (const value of malformed) {
      const error = await appErrorOf(evaluatePolicy(input(1), { source: answering(value), clock }));
      expect(error.definition).toBe(POLICY_SOURCE_UNAVAILABLE);
      expectNoLeak(error, SECRET_FACT);
    }
  });

  test('a policy that returns an undeclared outcome or reason, or no reason, is a TypeError', async () => {
    for (const result of [
      { outcome: 'permit', reasons: ['WITHIN_LIMIT'] },
      { outcome: 'allow', reasons: ['UNDECLARED'] },
      { outcome: 'allow', reasons: [] },
      { outcome: 'allow' },
      undefined,
    ]) {
      const odd = definePolicy({
        name: 'fixture.odd-result',
        owner: 'FIX-PLAT-006',
        description: 'Test-only.',
        parameters: {},
        reasons: ['WITHIN_LIMIT'],
        evaluate: () => result as never,
      });
      const source = answering({ policy: odd.name, version: 'v1', values: {} });
      const thrown = await rejectionOf(
        evaluatePolicy({ ...input(1), policy: odd }, { source, clock }),
      );
      expect(thrown).toBeInstanceOf(TypeError);
    }
  });

  test('a throwing policy propagates its error and produces no record', async () => {
    const failure = new Error('fixture policy bug');
    const broken = definePolicy({
      name: 'fixture.broken',
      owner: 'FIX-PLAT-006',
      description: 'Test-only.',
      parameters: {},
      reasons: ['X'],
      evaluate: () => {
        throw failure;
      },
    });
    const source = answering({ policy: broken.name, version: 'v1', values: {} });
    expect(
      await rejectionOf(evaluatePolicy({ ...input(1), policy: broken }, { source, clock })),
    ).toBe(failure);
  });

  test('the policy logic receives frozen inputs it cannot change', async () => {
    let attempted = false;
    const mutating = definePolicy({
      name: 'fixture.mutating',
      owner: 'FIX-PLAT-006',
      description: 'Test-only.',
      parameters: { names: 'string-list' },
      reasons: ['OK'],
      evaluate(context, values) {
        try {
          (values.names as string[]).push('injected');
        } catch {
          attempted = true;
        }
        expect(Object.isFrozen(context)).toBe(true);
        return { outcome: 'allow', reasons: ['OK'] };
      },
    });
    const source = answering({ policy: mutating.name, version: 'v1', values: { names: ['a'] } });
    await evaluatePolicy({ ...input(1), policy: mutating }, { source, clock });
    expect(attempted).toBe(true);
  });

  test('invalid input or dependencies are a TypeError before the source is asked', async () => {
    const source = sourceWith(version('v1', 5));
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    const cases: [unknown, unknown, string][] = [
      [undefined, { source }, 'input must be an object'],
      [input(1), undefined, 'deps must be an object'],
      [{ ...input(1), policy: { ...SAMPLE } }, { source }, 'declared with definePolicy'],
      [{ ...input(1), subject: { type: 'Bad Type', id: 'x' } }, { source }, 'input.subject'],
      [{ ...input(1), subject: { type: 'request', id: '' } }, { source }, 'input.subject'],
      [{ ...input(1), scope: ['not', 'an', 'object'] }, { source }, 'input.scope'],
      [{ ...input(1), scope: null }, { source }, 'input.scope'],
      [{ ...input(1), context: { when: new Date(0) } }, { source }, 'input.context'],
      [{ ...input(1), context: cyclic }, { source }, 'input.context'],
      [{ ...input(1), context: { n: Number.POSITIVE_INFINITY } }, { source }, 'input.context'],
      [{ ...input(1), context: { blob: 'x'.repeat(20_000) } }, { source }, 'at most'],
      [input(1), { source: { name: 'x' } }, 'deps.source'],
      [input(1), { source: { name: 'bad name', activeVersion: () => undefined } }, 'deps.source'],
      [input(1), { source, clock: () => 'now' }, 'deps.clock'],
    ];
    for (const [i, d, message] of cases) {
      const thrown = await rejectionOf(evaluatePolicy(i as never, d as never));
      expect(thrown).toBeInstanceOf(TypeError);
      expect((thrown as TypeError).message).toContain(message);
    }
    expect(source.lookupCount).toBe(0);
  });

  test('nothing is cached: every evaluation asks the source, so a new version applies at once', async () => {
    let current = version('v1', 5);
    let calls = 0;
    const source: PolicySource = {
      name: 'changing',
      activeVersion: () => {
        calls += 1;
        return Promise.resolve(current);
      },
    };
    expect((await evaluatePolicy(input(7), { source, clock })).outcome).toBe('deny');
    current = version('v2', 10);
    expect((await evaluatePolicy(input(7), { source, clock })).outcome).toBe('allow');
    expect(calls).toBe(2);
  });
});

describe('assertPolicyAllows', () => {
  test('allow returns the record; deny is POLICY_BLOCKED; review is POLICY_REVIEW_REQUIRED', async () => {
    const source = sourceWith(version('v1', 5));
    const allowed = await evaluatePolicy(input(1), { source, clock });
    expect(assertPolicyAllows(allowed)).toBe(allowed);
    const denied = await evaluatePolicy(input(7), { source, clock });
    const reviewed = await evaluatePolicy(input(5000), { source, clock });
    const missingFact = await evaluatePolicy(input('unknown'), { source, clock });
    for (const [record, definition] of [
      [denied, POLICY_BLOCKED],
      [reviewed, POLICY_REVIEW_REQUIRED],
      [missingFact, POLICY_REVIEW_REQUIRED],
    ] as const) {
      let thrown: unknown;
      try {
        assertPolicyAllows(record);
      } catch (error) {
        thrown = error;
      }
      expect(isAppError(thrown) && thrown.definition).toBe(definition);
      if (isAppError(thrown)) {
        expect(thrown.status).toBe(403);
        expect(thrown.details).toBeUndefined();
        expectNoLeak(thrown, SECRET_FACT, 'ABOVE_LIMIT');
      }
    }
  });

  test('a record not produced by evaluatePolicy is a TypeError, even if it says allow', async () => {
    const real = await evaluatePolicy(input(1), { source: sourceWith(version('v1', 5)), clock });
    expect(() => assertPolicyAllows({ ...real })).toThrow(TypeError);
    expect(() => assertPolicyAllows(undefined as never)).toThrow(TypeError);
  });
});
