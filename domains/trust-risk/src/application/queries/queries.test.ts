import type { Transaction } from '@fixora/platform-database';
import { DATABASE_UNAVAILABLE } from '@fixora/platform-database';
import { AppError, isAppError } from '@fixora/platform-errors';
import { POLICY_UNRESOLVED, definePolicy } from '@fixora/platform-policy';
import { describe, expect, test } from 'vitest';

import type { PolicyDefinitionAggregate } from '../../domain/aggregates/policy-definition.js';
import type { PolicyVersionAggregate } from '../../domain/aggregates/policy-version.js';
import {
  AT,
  MARKET_SCOPE,
  SAMPLE,
  TX_SCOPE,
  US_SCOPE,
  day,
  versionIn,
} from '../../domain/state-machines/lifecycle-fixtures.test-support.js';
import {
  POLICY_PLACEHOLDER_ACTIVE,
  RISK_FINDINGS_OPEN,
} from '../../domain/state-machines/lifecycle-metrics.js';
import { RESOLUTION_FAULT_MESSAGE } from '../../domain/state-machines/policy-resolution.js';
import { createDeclaredPolicies } from '../../domain/value-objects/declared-policies.js';
import { DEFINITION_ID, MARKET_ID } from '../../domain/value-objects/fixtures.test-support.js';
import { observed } from '../commands/operations.test-support.js';
import { checkEvaluationRequest } from './evaluation-request.js';
import { createGetEffectivePolicy } from './get-effective-policy.js';
import { createGetRetentionHolds } from './get-retention-holds.js';
import {
  POLICY_HEALTH_FAILURE_MESSAGE,
  countPoliciesWithActivePlaceholder,
  createPolicyHealthSampler,
} from './policy-health.js';
import type { PolicySourceReads } from './policy-source.js';
import { createPreviewPolicy } from './preview-policy.js';

/*
 * FIX-RISK-002 D8, D10, D11 and D19 over read doubles (AC-07 query part): an incomplete subject
 * path is a TypeError before any read through GetEffectivePolicy and previewPolicy, and is never
 * mapped; the evaluation request checks run before any statement in a fixed order; the effective
 * version is the resolver's; the hold query and the health sampler fail as D6 and D19 say. The
 * same behaviours over committed rows run in the integration suites.
 */

const TX: Transaction = Object.freeze({
  query: () => Promise.reject(new Error('the doubles take no query')),
});

const DEFINITION: PolicyDefinitionAggregate = Object.freeze({
  id: DEFINITION_ID,
  name: SAMPLE.name,
  owner: 'trust-risk',
  lastVersionNumber: 3,
  registeredAt: day(-20),
  createdAt: day(-20),
  updatedAt: day(-20),
});

/** A policy whose context schema requires an integer `jobCount`. */
const COUNTED = definePolicy({
  name: 'fixture.counted',
  owner: 'trust-risk',
  description: 'A policy with a context schema, for the request checks.',
  parameters: { limit: 'number' },
  reasons: ['WITHIN_LIMIT', 'OVER_LIMIT'],
  evaluate: (context, values) =>
    (context as { jobCount: number }).jobCount > values.limit
      ? { outcome: 'deny', reasons: ['OVER_LIMIT'] }
      : { outcome: 'allow', reasons: ['WITHIN_LIMIT'] },
});

const COUNTED_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['jobCount'],
  properties: { jobCount: { type: 'integer', minimum: 0 } },
};

const DECLARED = createDeclaredPolicies([{ definition: COUNTED, contextSchema: COUNTED_SCHEMA }]);

interface Doubles {
  readonly reads: PolicySourceReads;
  readonly calls: string[];
}

function doubles(versions: readonly PolicyVersionAggregate[] = []): Doubles {
  const calls: string[] = [];
  return {
    calls,
    reads: {
      definitions: {
        findByName: (_tx, name) => {
          calls.push(`findByName:${name}`);
          return Promise.resolve(name === DEFINITION.name ? DEFINITION : undefined);
        },
      },
      versions: {
        listByPolicyAndState: (_tx, id, states) => {
          calls.push(`listByPolicyAndState:${id}`);
          return Promise.resolve(versions.filter((item) => states.includes(item.state)));
        },
      },
    },
  };
}

const INCOMPLETE_PATHS: readonly unknown[] = [
  { geography: { state: 'US-TX' } },
  { geography: { country: 'US', market: MARKET_ID } },
  { geography: { country: 'us' } },
  { geography: {}, county: 'harris' },
  'US-TX',
];

describe('GetEffectivePolicy (D11)', () => {
  test('an incomplete or malformed subject path is a TypeError with no read', async () => {
    const seen = observed();
    const d = doubles([versionIn('ACTIVE')]);
    const query = createGetEffectivePolicy({ ...seen, read: d.reads });
    for (const scope of INCOMPLETE_PATHS) {
      const error = await query.handle(TX, { policyName: SAMPLE.name, scope }).then(
        () => undefined,
        (thrown: unknown) => thrown,
      );
      expect(error).toBeInstanceOf(TypeError);
      expect(isAppError(error)).toBe(false);
    }
    expect(d.calls).toEqual([]);
  });

  test('returns the winner whole, with its window and values, by the resolver', async () => {
    const seen = observed();
    const winner = versionIn('ACTIVE', {
      versionNumber: 2,
      scope: MARKET_SCOPE,
      conditions: { limit: 2 },
    });
    const d = doubles([
      versionIn('ACTIVE', { versionNumber: 1, scope: US_SCOPE, conditions: { limit: 1 } }),
      winner,
      versionIn('APPROVED', { versionNumber: 3, scope: MARKET_SCOPE }),
    ]);
    const query = createGetEffectivePolicy({ ...seen, read: d.reads });
    const result = await query.handle(TX, {
      policyName: SAMPLE.name,
      scope: { geography: { country: 'US', state: 'US-TX', market: MARKET_ID } },
      at: AT,
    });
    expect(result.effective).toEqual({
      id: winner.id,
      policyName: SAMPLE.name,
      policyVersion: 'v2',
      version: winner.version,
      scope: MARKET_SCOPE,
      effectiveFrom: day(-10).toISOString(),
      effectiveTo: null,
      values: { limit: 2 },
    });
  });

  test('no applicable version or no definition is { effective: null }', async () => {
    const seen = observed();
    const d = doubles([versionIn('ACTIVE', { scope: TX_SCOPE })]);
    const query = createGetEffectivePolicy({ ...seen, read: d.reads });
    await expect(
      query.handle(TX, {
        policyName: SAMPLE.name,
        scope: { geography: { country: 'CA' } },
        at: AT,
      }),
    ).resolves.toEqual({ effective: null });
    await expect(
      query.handle(TX, { policyName: 'fixture.unknown', scope: { geography: {} }, at: AT }),
    ).resolves.toEqual({ effective: null });
  });

  test('a moved ancestor is POLICY_UNRESOLVED with an error line naming the version', async () => {
    const seen = observed();
    const d = doubles([versionIn('ACTIVE', { versionNumber: 4, scope: MARKET_SCOPE })]);
    const query = createGetEffectivePolicy({ ...seen, read: d.reads });
    const error = await query
      .handle(TX, {
        policyName: SAMPLE.name,
        scope: { geography: { country: 'US', state: 'US-OK', market: MARKET_ID } },
        at: AT,
      })
      .then(
        () => undefined,
        (thrown: unknown) => thrown,
      );
    expect(isAppError(error) && error.code).toBe(POLICY_UNRESOLVED.code);
    const fault = seen.sink.records.find((record) => record.message === RESOLUTION_FAULT_MESSAGE);
    expect(fault).toMatchObject({ level: 'error', policy_name: SAMPLE.name, versions: 'v4' });
  });
});

describe('the evaluation request checks (D10)', () => {
  const request = {
    policyName: COUNTED.name,
    subject: { type: 'property', id: MARKET_ID },
    scope: { geography: { country: 'US', state: 'US-TX' } },
    context: { jobCount: 2 },
  };

  test('pass a well-formed request and return frozen snapshots', () => {
    const checked = checkEvaluationRequest(DECLARED, request, 'Fixture');
    expect(checked.declared.definition).toBe(COUNTED);
    expect(checked.subject).toEqual(request.subject);
    expect(checked.scope).toEqual(request.scope);
    expect(Object.isFrozen(checked.context)).toBe(true);
  });

  test('refuse in order: name type, undeclared name, subject, path, snapshot, context schema', () => {
    const refusal = (input: unknown): unknown => {
      try {
        checkEvaluationRequest(DECLARED, input, 'Fixture');
      } catch (error) {
        return error;
      }
      return undefined;
    };
    expect(refusal({ ...request, policyName: 7 })).toBeInstanceOf(TypeError);
    const undeclared = refusal({ ...request, policyName: 'fixture.undeclared', subject: null });
    expect(isAppError(undeclared) && undeclared.code).toBe('POLICY_NOT_DECLARED');
    expect(refusal({ ...request, subject: { type: 'Property', id: 'x' } })).toBeInstanceOf(
      TypeError,
    );
    expect(refusal({ ...request, scope: { geography: { state: 'US-TX' } } })).toBeInstanceOf(
      TypeError,
    );
    expect(refusal({ ...request, context: { jobCount: Number.NaN } })).toBeInstanceOf(TypeError);
    const invalid = refusal({ ...request, context: { jobCount: 'two' } });
    expect(isAppError(invalid) && invalid.code).toBe('POLICY_CONTEXT_INVALID');
    expect(isAppError(invalid) && invalid.details).toEqual({ violation: 'wrong-type' });
    const extra = refusal({ ...request, context: { jobCount: 1, notes: 'free text' } });
    expect(isAppError(extra) && extra.details).toEqual({ violation: 'unknown-property' });
  });
});

describe('previewPolicy (D10)', () => {
  test('an incomplete path or a context outside its schema reads nothing', async () => {
    const seen = observed();
    const d = doubles();
    const preview = createPreviewPolicy({ ...seen, declared: DECLARED, read: d.reads });
    const base = {
      policyName: COUNTED.name,
      subject: { type: 'property', id: MARKET_ID },
      scope: { geography: { country: 'US' } },
      context: { jobCount: 1 },
    };
    for (const scope of INCOMPLETE_PATHS) {
      await expect(preview.handle(TX, { ...base, scope })).rejects.toBeInstanceOf(TypeError);
    }
    await expect(preview.handle(TX, { ...base, context: {} })).rejects.toMatchObject({
      code: 'POLICY_CONTEXT_INVALID',
    });
    expect(d.calls).toEqual([]);
  });
});

describe('GetRetentionHolds (D6)', () => {
  test('throws when the holds cannot be read, keeping the database code', async () => {
    const seen = observed();
    const query = createGetRetentionHolds({
      ...seen,
      holds: { listActiveBySubject: () => Promise.reject(new AppError(DATABASE_UNAVAILABLE)) },
    });
    await expect(
      query.handle(TX, { subject: { type: 'property', id: MARKET_ID } }),
    ).rejects.toMatchObject({ code: DATABASE_UNAVAILABLE.code });
  });

  test('a malformed subject is a TypeError before any read', async () => {
    const seen = observed();
    const calls: string[] = [];
    const query = createGetRetentionHolds({
      ...seen,
      holds: {
        listActiveBySubject: () => {
          calls.push('read');
          return Promise.resolve([]);
        },
      },
    });
    await expect(query.handle(TX, { subject: { type: '', id: '' } })).rejects.toBeInstanceOf(
      TypeError,
    );
    expect(calls).toEqual([]);
  });
});

describe('the policy health measure (D19)', () => {
  test('counts distinct policies whose in-force ACTIVE version holds a placeholder', async () => {
    const versions = [
      versionIn('ACTIVE', { versionNumber: 1 }),
      versionIn('ACTIVE', { versionNumber: 2, scope: US_SCOPE }),
      versionIn('ACTIVE', {
        versionNumber: 1,
        policyDefinitionId: '11111111-1111-4111-8111-111111111111',
      }),
    ];
    await expect(
      countPoliciesWithActivePlaceholder(TX, AT, {
        listActiveWithPlaceholders: () => Promise.resolve(versions),
      }),
    ).resolves.toBe(2);
  });

  test('the sampler sets the gauge, and logs a failure instead of throwing', async () => {
    const seen = observed();
    const database = { transaction: <T>(fn: (tx: Transaction) => Promise<T>) => fn(TX) };
    const noFindings = { countQueueBySeverity: () => Promise.resolve([]) };
    const ok = createPolicyHealthSampler({
      ...seen,
      clock: () => AT,
      read: { listActiveWithPlaceholders: () => Promise.resolve([versionIn('ACTIVE')]) },
      findings: noFindings,
    });
    await ok(database);
    const gauges = seen.records.filter(
      (record) => record.kind === 'metric' && record.name === POLICY_PLACEHOLDER_ACTIVE.name,
    );
    expect(gauges.map((record) => (record.kind === 'metric' ? record.value : undefined))).toEqual([
      1,
    ]);

    const failing = createPolicyHealthSampler({
      ...seen,
      read: {
        listActiveWithPlaceholders: () => Promise.reject(new AppError(DATABASE_UNAVAILABLE)),
      },
      findings: noFindings,
    });
    await expect(failing(database)).resolves.toBeUndefined();
    expect(
      seen.sink.records.find((record) => record.message === POLICY_HEALTH_FAILURE_MESSAGE),
    ).toMatchObject({ level: 'error', error_code: DATABASE_UNAVAILABLE.code });
  });

  test('the sampler sets the open findings gauge per severity, zero included (FIX-RISK-006 D-11)', async () => {
    const seen = observed();
    const database = { transaction: <T>(fn: (tx: Transaction) => Promise<T>) => fn(TX) };
    const sampler = (counts: readonly { severity: string; count: number }[]) =>
      createPolicyHealthSampler({
        ...seen,
        clock: () => AT,
        read: { listActiveWithPlaceholders: () => Promise.resolve([]) },
        findings: { countQueueBySeverity: () => Promise.resolve(counts) },
      })(database);
    const values = () =>
      seen.records.flatMap((record) =>
        record.kind === 'metric' && record.name === RISK_FINDINGS_OPEN.name
          ? [`${record.labels.severity ?? '?'}=${String(record.value)}`]
          : [],
      );
    await sampler([{ severity: 'unclassified', count: 3 }]);
    expect(values()).toEqual(['unclassified=3']);
    // a cleared queue reads zero, not the last value
    seen.records.length = 0;
    await sampler([]);
    expect(values()).toEqual(['unclassified=0']);
  });

  test('a failing findings read is logged and never hides the policy gauge', async () => {
    const seen = observed();
    const database = { transaction: <T>(fn: (tx: Transaction) => Promise<T>) => fn(TX) };
    await createPolicyHealthSampler({
      ...seen,
      clock: () => AT,
      read: { listActiveWithPlaceholders: () => Promise.resolve([versionIn('ACTIVE')]) },
      findings: { countQueueBySeverity: () => Promise.reject(new AppError(DATABASE_UNAVAILABLE)) },
    })(database);
    expect(
      seen.records.filter(
        (record) => record.kind === 'metric' && record.name === POLICY_PLACEHOLDER_ACTIVE.name,
      ),
    ).toHaveLength(1);
    expect(
      seen.records.some(
        (record) => record.kind === 'metric' && record.name === RISK_FINDINGS_OPEN.name,
      ),
    ).toBe(false);
    expect(
      seen.sink.records.find((record) => record.message === POLICY_HEALTH_FAILURE_MESSAGE),
    ).toMatchObject({ level: 'error', error_code: DATABASE_UNAVAILABLE.code });
  });
});
