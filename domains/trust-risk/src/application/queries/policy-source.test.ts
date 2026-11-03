import { DATABASE_UNAVAILABLE } from '@fixora/platform-database';
import { AppError, isAppError } from '@fixora/platform-errors';
import {
  type TelemetryRecord,
  createLogger,
  createMemorySink,
  createTelemetry,
} from '@fixora/platform-observability';
import { definePolicy } from '@fixora/platform-policy';
import { describe, expect, test } from 'vitest';

import type { PolicyDefinitionAggregate } from '../../domain/aggregates/policy-definition.js';
import type { PolicyVersionAggregate } from '../../domain/aggregates/policy-version.js';
import {
  AT,
  SAMPLE,
  US_SCOPE,
  day,
  versionIn,
} from '../../domain/state-machines/lifecycle-fixtures.test-support.js';
import { RESOLUTION_FAULT_MESSAGE } from '../../domain/state-machines/policy-resolution.js';
import { createDeclaredPolicies } from '../../domain/value-objects/declared-policies.js';
import { DEFINITION_ID, MARKET_ID } from '../../domain/value-objects/fixtures.test-support.js';
import { PolicyScope } from '../../domain/value-objects/policy-scope.js';
import {
  POLICY_SOURCE_FAILURE_MESSAGE,
  POLICY_SOURCE_LOOKUP,
  type PolicySourceReads,
  TRUST_RISK_POLICY_SOURCE_NAME,
  createTrustRiskPolicySource,
} from './policy-source.js';

/*
 * FIX-RISK-002 D8 (AC-07 adapter part): the adapter over read doubles. The subject-path check runs
 * before any read and is never mapped; a read failure becomes POLICY_SOURCE_UNAVAILABLE with its
 * cause; a resolution fault stays POLICY_UNRESOLVED; nothing is cached; every lookup is counted.
 * The geography resolution over committed rows and the port contract run against PostgreSQL in
 * `policy-source.integration.test.ts`.
 */

const TX = Object.freeze({ query: () => Promise.reject(new Error('the doubles take no query')) });
const TX_SUBJECT = { geography: { country: 'US', state: 'US-TX', market: MARKET_ID } };

const DEFINITION: PolicyDefinitionAggregate = Object.freeze({
  id: DEFINITION_ID,
  name: SAMPLE.name,
  owner: 'trust-risk',
  lastVersionNumber: 3,
  registeredAt: day(-20),
  createdAt: day(-20),
  updatedAt: day(-20),
});

interface Doubles {
  readonly reads: PolicySourceReads;
  readonly calls: string[];
  versions: readonly PolicyVersionAggregate[];
  failWith?: Error;
}

function doubles(versions: readonly PolicyVersionAggregate[] = []): Doubles {
  const state: Doubles = {
    calls: [],
    versions,
    reads: {
      definitions: {
        findByName: (_tx, name) => {
          state.calls.push(`findByName:${name}`);
          if (state.failWith !== undefined) return Promise.reject(state.failWith);
          return Promise.resolve(name === DEFINITION.name ? DEFINITION : undefined);
        },
      },
      versions: {
        listByPolicyAndState: (_tx, id, states) => {
          state.calls.push(`listByPolicyAndState:${id}:${states.join(',')}`);
          return Promise.resolve(state.versions.filter((item) => states.includes(item.state)));
        },
      },
    },
  };
  return state;
}

function observability(options: { readonly throwingTelemetry?: boolean } = {}) {
  const sink = createMemorySink();
  const records: TelemetryRecord[] = [];
  const identity = {
    service_name: 'fixora-api',
    service_version: 'test',
    environment: 'development',
  } as const;
  const logger = createLogger({ identity, sink, level: 'debug' });
  const telemetry = createTelemetry({
    identity,
    exporter: {
      export: (record) => {
        if (options.throwingTelemetry === true) throw new Error('exporter down');
        records.push(record);
      },
    },
  });
  const lookups = () =>
    records.flatMap((record) =>
      record.kind === 'metric' && record.name === POLICY_SOURCE_LOOKUP.name
        ? [String(record.labels.result)]
        : [],
    );
  return { sink, logger, telemetry, lookups };
}

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

describe('FIX-RISK-002 D8: the Trust & Risk PolicySource adapter', () => {
  test('the transaction-bound form resolves the one applicable version, whole, as v<n>', async () => {
    const o = observability();
    const d = doubles([
      versionIn('ACTIVE', { versionNumber: 1, scope: US_SCOPE, conditions: { limit: 1 } }),
      versionIn('ACTIVE', { versionNumber: 2, conditions: { limit: 2 } }),
      versionIn('APPROVED', { versionNumber: 3 }),
    ]);
    const source = createTrustRiskPolicySource({ ...o, read: d.reads }).forTransaction(TX);
    expect(source.name).toBe(TRUST_RISK_POLICY_SOURCE_NAME);
    const version = await source.activeVersion(SAMPLE.name, TX_SUBJECT, AT);
    expect(version).toEqual({ policy: SAMPLE.name, version: 'v2', values: { limit: 2 } });
    expect(Object.isFrozen(version)).toBe(true);
    expect(d.calls).toEqual([
      `findByName:${SAMPLE.name}`,
      `listByPolicyAndState:${DEFINITION_ID}:ACTIVE`,
    ]);
    expect(o.lookups()).toEqual(['found']);
  });

  test('no registered definition or no applicable version is undefined', async () => {
    const o = observability();
    const d = doubles([versionIn('ACTIVE', { effectiveFrom: day(1) })]);
    const source = createTrustRiskPolicySource({ ...o, read: d.reads }).forTransaction(TX);
    expect(await source.activeVersion('fixture.unregistered', TX_SUBJECT, AT)).toBeUndefined();
    expect(await source.activeVersion(SAMPLE.name, TX_SUBJECT, AT)).toBeUndefined();
    expect(o.lookups()).toEqual(['none', 'none']);
  });

  test.each([
    [
      'an incomplete path',
      { geography: { country: 'US', market: MARKET_ID } },
      'without one of its ancestors',
    ],
    ['a malformed level', { geography: { country: 'United States' } }, 'malformed country'],
    ['not an object', 'US-TX', 'must be an object'],
  ])(
    '%s is a TypeError before any read, never POLICY_SOURCE_UNAVAILABLE (PE-3)',
    async (_name, scope, rule) => {
      const o = observability();
      const d = doubles();
      let reads = 0;
      const database = {
        transaction: () => {
          reads += 1;
          return Promise.reject(new Error('no transaction may open'));
        },
      };
      const adapter = createTrustRiskPolicySource({ ...o, read: d.reads });
      for (const source of [adapter.forDatabase(database), adapter.forTransaction(TX)]) {
        const error = await rejectionOf(source.activeVersion(SAMPLE.name, scope as never, AT));
        expect(error).toBeInstanceOf(TypeError);
        expect((error as Error).message).toContain(rule);
      }
      expect(reads).toBe(0);
      expect(d.calls).toEqual([]);
      expect(o.lookups()).toEqual([]);
    },
  );

  test('a non-string name or an invalid at is a TypeError before any read', async () => {
    const o = observability();
    const d = doubles();
    const source = createTrustRiskPolicySource({ ...o, read: d.reads }).forTransaction(TX);
    await expect(source.activeVersion(7 as never, TX_SUBJECT, AT)).rejects.toThrow(TypeError);
    await expect(
      source.activeVersion(SAMPLE.name, TX_SUBJECT, new Date(Number.NaN)),
    ).rejects.toThrow(TypeError);
    expect(d.calls).toEqual([]);
  });

  test('a name outside the grammar or outside the declared set is undefined without a read', async () => {
    const o = observability();
    const d = doubles([versionIn('ACTIVE')]);
    const declared = createDeclaredPolicies([]);
    const source = createTrustRiskPolicySource({ ...o, read: d.reads, declared }).forTransaction(
      TX,
    );
    expect(await source.activeVersion('Not A Name', TX_SUBJECT, AT)).toBeUndefined();
    expect(await source.activeVersion(SAMPLE.name, TX_SUBJECT, AT)).toBeUndefined();
    expect(d.calls).toEqual([]);
    expect(o.lookups()).toEqual(['none', 'none']);
  });

  test('a declared name is read', async () => {
    const o = observability();
    const d = doubles([versionIn('ACTIVE')]);
    const declared = createDeclaredPolicies([
      {
        definition: SAMPLE,
        contextSchema: {
          type: 'object',
          additionalProperties: false,
          properties: {},
          required: [],
        },
      },
    ]);
    const source = createTrustRiskPolicySource({ ...o, read: d.reads, declared }).forTransaction(
      TX,
    );
    expect((await source.activeVersion(SAMPLE.name, TX_SUBJECT, AT))?.version).toBe('v1');
  });

  test('a database code from the read becomes POLICY_SOURCE_UNAVAILABLE with the cause kept, logged and counted', async () => {
    const o = observability();
    const d = doubles();
    const outage = new AppError(DATABASE_UNAVAILABLE);
    d.failWith = outage;
    const source = createTrustRiskPolicySource({ ...o, read: d.reads }).forTransaction(TX);
    const error = await rejectionOf(source.activeVersion(SAMPLE.name, TX_SUBJECT, AT));
    expect(isAppError(error) && error.code).toBe('POLICY_SOURCE_UNAVAILABLE');
    expect(isAppError(error) && error.retryable).toBe(true);
    expect((error as Error).cause).toBe(outage);
    expect(o.lookups()).toEqual(['error']);
    expect(o.sink.records).toMatchObject([
      {
        level: 'error',
        message: POLICY_SOURCE_FAILURE_MESSAGE,
        policy_name: SAMPLE.name,
        error_code: 'DATABASE_UNAVAILABLE',
      },
    ]);
  });

  test('the database-bound form maps a failure to open the transaction too (BEGIN inside the mapping)', async () => {
    const o = observability();
    const d = doubles();
    const outage = new AppError(DATABASE_UNAVAILABLE);
    const source = createTrustRiskPolicySource({ ...o, read: d.reads }).forDatabase({
      transaction: () => Promise.reject(outage),
    });
    const error = await rejectionOf(source.activeVersion(SAMPLE.name, TX_SUBJECT, AT));
    expect(isAppError(error) && error.code).toBe('POLICY_SOURCE_UNAVAILABLE');
    expect((error as Error).cause).toBe(outage);
  });

  test('the database-bound form opens one transaction per call and caches nothing', async () => {
    const o = observability();
    const d = doubles([versionIn('ACTIVE', { conditions: { limit: 1 } })]);
    let opened = 0;
    const source = createTrustRiskPolicySource({ ...o, read: d.reads }).forDatabase({
      transaction: (fn) => {
        opened += 1;
        return fn(TX);
      },
    });
    expect((await source.activeVersion(SAMPLE.name, TX_SUBJECT, AT))?.values).toEqual({ limit: 1 });
    d.versions = [versionIn('ACTIVE', { versionNumber: 2, conditions: { limit: 5 } })];
    expect(await source.activeVersion(SAMPLE.name, TX_SUBJECT, AT)).toEqual({
      policy: SAMPLE.name,
      version: 'v2',
      values: { limit: 5 },
    });
    d.versions = [];
    expect(await source.activeVersion(SAMPLE.name, TX_SUBJECT, AT)).toBeUndefined();
    expect(opened).toBe(3);
  });

  test('a moved ancestor stays POLICY_UNRESOLVED, logged at error by the resolver and counted as conflict', async () => {
    const o = observability();
    const moved = PolicyScope.create({
      geography: { country: 'US', state: 'US-OK', market: MARKET_ID },
    });
    const d = doubles([versionIn('ACTIVE', { versionNumber: 4, scope: moved })]);
    const source = createTrustRiskPolicySource({ ...o, read: d.reads }).forTransaction(TX);
    const error = await rejectionOf(source.activeVersion(SAMPLE.name, TX_SUBJECT, AT));
    expect(isAppError(error) && error.code).toBe('POLICY_UNRESOLVED');
    expect(o.lookups()).toEqual(['conflict']);
    expect(o.sink.records).toMatchObject([
      {
        level: 'error',
        message: RESOLUTION_FAULT_MESSAGE,
        fault: 'moved-ancestor',
        versions: 'v4',
      },
    ]);
  });

  test('a throwing telemetry exporter never changes the outcome', async () => {
    const o = observability({ throwingTelemetry: true });
    const d = doubles([versionIn('ACTIVE')]);
    const source = createTrustRiskPolicySource({ ...o, read: d.reads }).forTransaction(TX);
    expect((await source.activeVersion(SAMPLE.name, TX_SUBJECT, AT))?.version).toBe('v1');
  });

  test('the arguments are not changed', async () => {
    const o = observability();
    const d = doubles([versionIn('ACTIVE')]);
    const source = createTrustRiskPolicySource({ ...o, read: d.reads }).forTransaction(TX);
    const scope = { geography: { ...TX_SUBJECT.geography } };
    const at = new Date(AT.getTime());
    await source.activeVersion(SAMPLE.name, scope, at);
    expect(scope).toEqual(TX_SUBJECT);
    expect(at.getTime()).toBe(AT.getTime());
  });

  test('bad dependencies are a TypeError at construction', () => {
    const o = observability();
    expect(() => createTrustRiskPolicySource(undefined as never)).toThrow(TypeError);
    expect(() => createTrustRiskPolicySource({ ...o, logger: {} as never })).toThrow('deps.logger');
    expect(() => createTrustRiskPolicySource({ ...o, telemetry: {} as never })).toThrow(
      'deps.telemetry',
    );
    expect(() => createTrustRiskPolicySource({ ...o, declared: { names: [] } as never })).toThrow(
      'deps.declared',
    );
    const adapter = createTrustRiskPolicySource(o);
    expect(() => adapter.forDatabase({} as never)).toThrow('forDatabase needs a Database');
    expect(() => adapter.forTransaction({} as never)).toThrow('forTransaction needs a Transaction');
  });

  test('evaluatePolicy over the adapter: a placeholder version fails closed as POLICY_UNRESOLVED', async () => {
    const { evaluatePolicy, unresolved } = await import('@fixora/platform-policy');
    const o = observability();
    const policy = definePolicy({
      name: SAMPLE.name,
      owner: 'trust-risk',
      description: 'The sample policy with one parameter.',
      parameters: { limit: 'number' },
      reasons: ['WITHIN_LIMIT'],
      evaluate: () => ({ outcome: 'allow', reasons: ['WITHIN_LIMIT'] }),
    });
    const d = doubles([versionIn('ACTIVE', { conditions: { limit: unresolved('FD-09') } })]);
    const source = createTrustRiskPolicySource({ ...o, read: d.reads }).forTransaction(TX);
    const error = await rejectionOf(
      evaluatePolicy(
        { policy, scope: TX_SUBJECT, subject: { type: 'property', id: MARKET_ID }, context: {} },
        { source, clock: () => AT },
      ),
    );
    expect(isAppError(error) && error.code).toBe('POLICY_UNRESOLVED');
  });
});
