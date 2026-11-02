import { MAX_POLICY_SNAPSHOT_BYTES } from '@fixora/platform-policy';
import { describe, expect, test } from 'vitest';

import {
  DEFINITION_ID,
  OPERATION_ID,
  SYSTEM,
  TEST_REGISTRY,
  USER,
  VERSION_ID,
} from '../value-objects/fixtures.test-support.js';
import { isPolicyOutcome, newPolicyDecision, policySnapshot } from './policy-decision.js';

const EVALUATED_AT = new Date('2026-11-02T12:00:00Z');

const input = {
  operationId: OPERATION_ID,
  policyDefinitionId: DEFINITION_ID,
  policyVersionId: VERSION_ID,
  subject: { type: 'job_request', id: 'a3f0' },
  inputs: { scope: { market: 'm-1' }, context: { amount: 120, flags: ['first'] } },
  outcome: 'review',
  reasonCodes: ['AMOUNT_ABOVE_LIMIT', 'FIRST_JOB'],
  evaluatedAt: EVALUATED_AT,
  serviceVersion: '1.4.0+abc123',
  requestId: 'req-1',
  correlationId: 'corr-1',
  actor: USER,
};

describe('D8 (PE-22): a decision record is checked before it is appended', () => {
  test('a valid decision is frozen, its snapshots deeply frozen copies', () => {
    const decision = newPolicyDecision(input);
    expect(decision).toEqual({
      ...input,
      outcome: 'review',
      requestId: 'req-1',
      causationId: null,
    });
    expect(Object.isFrozen(decision)).toBe(true);
    expect(Object.isFrozen(decision.inputs.scope)).toBe(true);
    expect(Object.isFrozen((decision.inputs.context as { flags: string[] }).flags)).toBe(true);
    expect(Object.isFrozen(decision.reasonCodes)).toBe(true);
    expect(decision.inputs.context).not.toBe(input.inputs.context);
  });

  test('the outcome set is exactly allow, deny, review', () => {
    for (const outcome of ['allow', 'deny', 'review']) {
      expect(newPolicyDecision({ ...input, outcome }).outcome).toBe(outcome);
    }
    for (const outcome of ['ALLOW', 'conditional', 'error', '']) {
      expect(isPolicyOutcome(outcome)).toBe(false);
      expect(() => newPolicyDecision({ ...input, outcome })).toThrow(/outcome must be one of/);
    }
  });

  test('a job has no request id; the causation id is optional; the correlation id is required', () => {
    const decision = newPolicyDecision({ ...input, requestId: null, causationId: 'cause-1' });
    expect([decision.requestId, decision.causationId]).toEqual([null, 'cause-1']);
    expect(() => newPolicyDecision({ ...input, correlationId: ' ' })).toThrow(/correlationId/);
    expect(() => newPolicyDecision({ ...input, requestId: 'r'.repeat(257) })).toThrow(/requestId/);
  });

  test.each([
    ['an empty list', []],
    ['a lowercase code', ['amount_above']],
    ['a duplicate code', ['FIRST_JOB', 'FIRST_JOB']],
    ['a code over 64 characters', ['A'.repeat(65)]],
  ])('reason codes: %s is refused', (_name, reasonCodes) => {
    expect(() => newPolicyDecision({ ...input, reasonCodes })).toThrow(/reasonCodes/);
  });

  test('identifiers, subject, time and service version are checked', () => {
    expect(() => newPolicyDecision({ ...input, operationId: 'op-1' })).toThrow(
      'operationId must be a uuid',
    );
    expect(() => newPolicyDecision({ ...input, policyVersionId: 'v1' })).toThrow(
      'policyVersionId must be a uuid',
    );
    expect(() => newPolicyDecision({ ...input, subject: { type: 'Job', id: '1' } })).toThrow(
      /subject/,
    );
    expect(() => newPolicyDecision({ ...input, evaluatedAt: new Date('x') })).toThrow(
      /evaluatedAt/,
    );
    for (const serviceVersion of ['', 's'.repeat(65), 'a\nb']) {
      expect(() => newPolicyDecision({ ...input, serviceVersion })).toThrow(/serviceVersion/);
    }
  });

  test('D10: the evaluating actor is user or a registered system actor, never anonymous', () => {
    expect(() => newPolicyDecision({ ...input, actor: SYSTEM })).toThrow(
      'actor: ACTOR_SYSTEM_UNREGISTERED',
    );
    expect(newPolicyDecision({ ...input, actor: SYSTEM }, TEST_REGISTRY).actor).toEqual(SYSTEM);
  });
});

describe('FD-14 statement 2: each snapshot is plain JSON within MAX_POLICY_SNAPSHOT_BYTES', () => {
  test('the bound is the platform/policy one, 16 KiB, and applies to each snapshot', () => {
    expect(MAX_POLICY_SNAPSHOT_BYTES).toBe(16_384);
    const overhead = JSON.stringify({ blob: '' }).length;
    const atBound = { blob: 'x'.repeat(MAX_POLICY_SNAPSHOT_BYTES - overhead) };
    expect(policySnapshot(atBound, 'context')).toEqual(atBound);
    const overBound = { blob: 'x'.repeat(MAX_POLICY_SNAPSHOT_BYTES - overhead + 1) };
    expect(() => policySnapshot(overBound, 'context')).toThrow(
      'inputs.context must be at most 16384 bytes',
    );
    expect(() =>
      newPolicyDecision({ ...input, inputs: { scope: overBound, context: null } }),
    ).toThrow('inputs.scope must be at most 16384 bytes');
    // both at the bound together are accepted: the bound is per snapshot
    expect(() =>
      newPolicyDecision({ ...input, inputs: { scope: atBound, context: atBound } }),
    ).not.toThrow();
  });

  test('bytes, not characters, are counted', () => {
    const overhead = JSON.stringify({ blob: '' }).length;
    const multiByte = {
      blob: 'é'.repeat(Math.ceil((MAX_POLICY_SNAPSHOT_BYTES - overhead) / 2) + 1),
    };
    expect(() => policySnapshot(multiByte, 'context')).toThrow(/at most/);
  });

  test('the error never carries the snapshot content', () => {
    const secretish = { note: 'do-not-echo', blob: 'x'.repeat(MAX_POLICY_SNAPSHOT_BYTES) };
    expect(() => policySnapshot(secretish, 'context')).toThrow(
      expect.objectContaining({ message: expect.not.stringContaining('do-not-echo') as string }),
    );
  });

  test.each([
    ['a scope that is an array', [], 'scope'],
    ['a scope that is null', null, 'scope'],
    ['a function', { f: () => 1 }, 'context'],
    ['a date', { at: new Date() }, 'context'],
    ['an infinite number', { n: Number.POSITIVE_INFINITY }, 'context'],
    ['undefined', undefined, 'context'],
  ] as const)('%s is refused', (_name, value, field) => {
    expect(() => policySnapshot(value, field as 'context')).toThrow(`inputs.${field} must be`);
  });

  test('a cycle is refused', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => policySnapshot(cyclic, 'context')).toThrow(/plain JSON/);
  });

  test('null and scalars are valid contexts', () => {
    expect(policySnapshot(null, 'context')).toBeNull();
    expect(policySnapshot(3, 'context')).toBe(3);
  });
});
