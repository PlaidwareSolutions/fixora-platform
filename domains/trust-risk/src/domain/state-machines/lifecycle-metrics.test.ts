import { DATABASE_SERIALIZATION_FAILURE, VERSION_CONFLICT } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import {
  type Logger,
  createLogger,
  createMemorySink,
  createTelemetry,
} from '@fixora/platform-observability';
import { createMemoryExporter } from '@fixora/platform-observability/testing';
import { describe, expect, test } from 'vitest';

import { POLICY_SCOPE_CONFLICT, RISK_ACTOR_NOT_PERMITTED } from '../errors/risk-errors.js';
import {
  COMMAND_FAILED,
  POLICY_DECISION_RECORDED,
  POLICY_EVALUATION_FAILED,
  POLICY_PLACEHOLDER_ACTIVE,
  RISK_FINDINGS_OPEN,
  POLICY_SOURCE_LOOKUP,
  POLICY_TRANSITION_REFUSED,
  REFUSAL_MESSAGE,
  TRUST_RISK_INSTRUMENTS,
  refusalRecorder,
} from './lifecycle-metrics.js';
import { createPolicyVersionLifecycle } from './policy-version-lifecycle.js';
import { createRetentionHoldLifecycle } from './retention-hold-lifecycle.js';

/**
 * The refusal record of the lifecycles (FIX-RISK-003 decision D15): the counter's closed labels,
 * one `warn` line and one count per non-retryable `AppError`, nothing for a retryable failure or a
 * `TypeError`, the refusal rethrown unchanged even when the log or telemetry throws, and the
 * lifecycle constructors' checks of what they are given.
 */

const identity = {
  service_name: 'fixora-api',
  service_version: 'test',
  environment: 'development',
} as const;

function harness(logger?: Logger) {
  const sink = createMemorySink();
  const exporter = createMemoryExporter();
  const recorder = refusalRecorder(
    'test',
    logger ?? createLogger({ identity, sink }),
    createTelemetry({ identity, exporter }),
  );
  const counts = () =>
    exporter.records.flatMap((record) =>
      record.kind === 'metric' && record.name === POLICY_TRANSITION_REFUSED.name
        ? [record.labels]
        : [],
    );
  return { sink, recorder, counts };
}

async function rejected(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

describe('trust_risk.policy_transition.refused', () => {
  test('is a counter with the closed labels operation and error_code', () => {
    expect(POLICY_TRANSITION_REFUSED).toMatchObject({
      kind: 'counter',
      name: 'trust_risk.policy_transition.refused',
      unit: '1',
      labels: ['operation', 'error_code'],
    });
  });
});

describe('the Trust & Risk instrument list (FIX-RISK-003 D15, FIX-RISK-002 D19)', () => {
  test('holds every instrument of the domain once, with closed labels and no policy name', () => {
    expect(TRUST_RISK_INSTRUMENTS).toEqual([
      POLICY_TRANSITION_REFUSED,
      POLICY_SOURCE_LOOKUP,
      COMMAND_FAILED,
      POLICY_DECISION_RECORDED,
      POLICY_EVALUATION_FAILED,
      POLICY_PLACEHOLDER_ACTIVE,
      RISK_FINDINGS_OPEN,
    ]);
    expect(
      TRUST_RISK_INSTRUMENTS.map((instrument) => [
        instrument.name,
        instrument.kind,
        instrument.labels,
      ]),
    ).toEqual([
      ['trust_risk.policy_transition.refused', 'counter', ['operation', 'error_code']],
      ['trust_risk.policy_source.lookup', 'counter', ['result']],
      ['trust_risk.command.failed', 'counter', ['command', 'error_code']],
      ['trust_risk.policy_decision.recorded', 'counter', ['outcome']],
      ['trust_risk.policy_evaluation.failed', 'counter', ['error_code']],
      ['trust_risk.policy.placeholder_active', 'gauge', []],
      ['trust_risk.risk_findings.open', 'gauge', ['severity']],
    ]);
    for (const instrument of TRUST_RISK_INSTRUMENTS) {
      expect(instrument.labels).not.toContain('policy_name');
    }
  });
});

describe('refusalRecorder', () => {
  test('returns the result of the work and records nothing', async () => {
    const { sink, recorder, counts } = harness();
    await expect(recorder.observe('activate', {}, () => Promise.resolve(42))).resolves.toBe(42);
    expect(sink.records).toEqual([]);
    expect(counts()).toEqual([]);
  });

  test('a refusal is logged once at warn with the context fields only, counted once and rethrown', async () => {
    const { sink, recorder, counts } = harness();
    const refusal = new AppError(POLICY_SCOPE_CONFLICT, {
      details: { rule: 'exclusive-scope', versions: ['v1', 'v2'] },
    });
    const context = { policy_name: 'fixture.sample', policy_version_id: 'id-1' };
    const error = await rejected(
      recorder.observe('activate', context, () => Promise.reject(refusal)),
    );
    expect(error).toBe(refusal);
    expect(sink.records).toHaveLength(1);
    expect(sink.records[0]).toMatchObject({
      level: 'warn',
      message: REFUSAL_MESSAGE,
      error_code: 'POLICY_SCOPE_CONFLICT',
      operation: 'activate',
      policy_name: 'fixture.sample',
      policy_version_id: 'id-1',
    });
    expect(JSON.stringify(sink.records[0])).not.toContain('exclusive-scope');
    expect(counts()).toEqual([{ operation: 'activate', error_code: 'POLICY_SCOPE_CONFLICT' }]);
  });

  test('the context is read when the refusal happens, so fields learnt during the work are logged', async () => {
    const { sink, recorder } = harness();
    const context: { hold_id?: string } = {};
    await rejected(
      recorder.observe('release', context, () => {
        context.hold_id = 'hold-1';
        return Promise.reject(new AppError(VERSION_CONFLICT, { details: { current_version: 2 } }));
      }),
    );
    expect(sink.records[0]).toMatchObject({ hold_id: 'hold-1', error_code: 'VERSION_CONFLICT' });
  });

  test('a retryable failure and a TypeError are neither logged nor counted', async () => {
    const { sink, recorder, counts } = harness();
    const retryable = new AppError(DATABASE_SERIALIZATION_FAILURE);
    expect(await rejected(recorder.observe('activate', {}, () => Promise.reject(retryable)))).toBe(
      retryable,
    );
    const programming = new TypeError('expected must be { id, version }');
    expect(
      await rejected(recorder.observe('activate', {}, () => Promise.reject(programming))),
    ).toBe(programming);
    expect(sink.records).toEqual([]);
    expect(counts()).toEqual([]);
  });

  test('a throwing logger never masks the refusal, and the count is still recorded', async () => {
    const throwing = {
      ...createLogger({ identity, sink: createMemorySink() }),
      warn: () => {
        throw new Error('sink down');
      },
    } as Logger;
    const { recorder, counts } = harness(throwing);
    const refusal = new AppError(RISK_ACTOR_NOT_PERMITTED, {
      details: { operation: 'approve', actorType: 'system' },
    });
    expect(await rejected(recorder.observe('approve', {}, () => Promise.reject(refusal)))).toBe(
      refusal,
    );
    expect(counts()).toEqual([{ operation: 'approve', error_code: 'RISK_ACTOR_NOT_PERMITTED' }]);
  });

  test('a logger or telemetry that is not one is a TypeError', () => {
    const telemetry = createTelemetry({ identity, exporter: createMemoryExporter() });
    const logger = createLogger({ identity, sink: createMemorySink() });
    expect(() => refusalRecorder('x', {} as Logger, telemetry)).toThrow(TypeError);
    expect(() => refusalRecorder('x', logger, {} as typeof telemetry)).toThrow(TypeError);
  });
});

describe('the lifecycle constructors check what they are given', () => {
  const logger = createLogger({ identity, sink: createMemorySink() });
  const telemetry = createTelemetry({ identity, exporter: createMemoryExporter() });

  test('createPolicyVersionLifecycle refuses a missing repository', () => {
    const fn = () => Promise.resolve(undefined);
    const versions = {
      createDraft: fn,
      replaceDraftConditions: fn,
      load: fn,
      findByLabel: fn,
      listByPolicyAndState: fn,
      save: fn,
      serialiseLifecycle: fn,
    };
    const definitions = { register: fn, findByName: fn };
    const build = (overrides: Record<string, unknown>) => () =>
      createPolicyVersionLifecycle({
        definitions,
        versions,
        logger,
        telemetry,
        ...overrides,
      } as unknown as Parameters<typeof createPolicyVersionLifecycle>[0]);
    expect(build({})).not.toThrow();
    expect(build({ definitions: {} })).toThrow(/definitions/);
    expect(build({ versions: { ...versions, serialiseLifecycle: undefined } })).toThrow(/versions/);
    expect(build({ logger: undefined })).toThrow(/logger/);
    expect(build({ telemetry: undefined })).toThrow(/telemetry/);
    expect(Object.keys(build({})()).sort()).toEqual([
      'abandon',
      'activate',
      'approve',
      'createDraft',
      'editDraft',
      'retire',
      'rollback',
      'validate',
    ]);
  });

  test('createRetentionHoldLifecycle refuses a missing repository and offers place and release only', () => {
    const fn = () => Promise.resolve(undefined);
    const holds = { place: fn, load: fn, save: fn, isHeld: fn, listActiveBySubject: fn };
    const build = (overrides: Record<string, unknown>) => () =>
      createRetentionHoldLifecycle({
        holds,
        logger,
        telemetry,
        ...overrides,
      } as unknown as Parameters<typeof createRetentionHoldLifecycle>[0]);
    expect(build({ holds: { place: fn } })).toThrow(/holds/);
    expect(build({ logger: {} })).toThrow(/logger/);
    expect(Object.keys(build({})()).sort()).toEqual(['place', 'release']);
  });
});
