import { SYSTEM_ACTORS, systemActorId } from '@fixora/platform-events';
import { AppError } from '@fixora/platform-errors';
import { DATABASE_UNAVAILABLE } from '@fixora/platform-database';
import type { Telemetry } from '@fixora/platform-observability';
import { describe, expect, test } from 'vitest';

import {
  COMMAND_FAILED,
  POLICY_EVALUATION_FAILED,
} from '../../domain/state-machines/lifecycle-metrics.js';
import { POLICY_VERSION_NOT_FOUND } from '../../domain/errors/risk-errors.js';
import { SYSTEM_ID, TEST_REGISTRY } from '../../domain/value-objects/fixtures.test-support.js';
import {
  COMMAND_LOG_MESSAGE,
  EVALUATE_SYSTEM_ACTOR_KEYS,
  RETIRE_SYSTEM_ACTOR_KEYS,
  commandRuntime,
  errorCodeOf,
} from './command-support.js';
import { observed } from './operations.test-support.js';

/*
 * FIX-RISK-002 D2, D5 and D19: the shared runtime of the commands and queries. One
 * `trust_risk.command` line per outcome at the level of its result, one count per refusal or
 * failure with closed labels, the outcome unchanged when the log or telemetry throws, and the
 * test-only system-actor override.
 */

describe('commandRuntime', () => {
  test('logs ok at info with domain=trust-risk and counts nothing', async () => {
    const seen = observed();
    const runtime = commandRuntime({ logger: seen.logger, telemetry: seen.telemetry }, 'Fixture');
    await expect(
      runtime.observe('FixtureOperation', { policy_name: 'fixture.policy' }, () =>
        Promise.resolve(7),
      ),
    ).resolves.toBe(7);
    expect(seen.commandLines()).toHaveLength(1);
    expect(seen.commandLines()[0]).toMatchObject({
      level: 'info',
      message: COMMAND_LOG_MESSAGE,
      domain: 'trust-risk',
      operation: 'FixtureOperation',
      result: 'ok',
      policy_name: 'fixture.policy',
    });
    expect(seen.counts(COMMAND_FAILED.name)).toEqual([]);
  });

  test('logs a non-retryable AppError as refused at warn, a retryable one as failed at error, and counts both', async () => {
    const seen = observed();
    const runtime = commandRuntime({ logger: seen.logger, telemetry: seen.telemetry }, 'Fixture');
    const refusal = new AppError(POLICY_VERSION_NOT_FOUND);
    await expect(runtime.observe('Refused', {}, () => Promise.reject(refusal))).rejects.toBe(
      refusal,
    );
    const outage = new AppError(DATABASE_UNAVAILABLE);
    await expect(runtime.observe('Failed', {}, () => Promise.reject(outage))).rejects.toBe(outage);
    const bug = new TypeError('a programming error');
    await expect(runtime.observe('Bug', {}, () => Promise.reject(bug))).rejects.toBe(bug);
    expect(seen.commandLines().map((line) => [line.level, line.result, line.error_code])).toEqual([
      ['warn', 'refused', 'POLICY_VERSION_NOT_FOUND'],
      ['error', 'failed', 'DATABASE_UNAVAILABLE'],
      ['error', 'failed', 'TypeError'],
    ]);
    expect(seen.counts(COMMAND_FAILED.name)).toEqual([
      'command=Refused/error_code=POLICY_VERSION_NOT_FOUND',
      'command=Failed/error_code=DATABASE_UNAVAILABLE',
      'command=Bug/error_code=TypeError',
    ]);
  });

  test('counts on another instrument with error_code alone when it declares no command label', async () => {
    const seen = observed();
    const runtime = commandRuntime(
      { logger: seen.logger, telemetry: seen.telemetry },
      'Fixture',
      POLICY_EVALUATION_FAILED,
    );
    const refusal = new AppError(POLICY_VERSION_NOT_FOUND);
    await expect(runtime.observe('Evaluate', {}, () => Promise.reject(refusal))).rejects.toBe(
      refusal,
    );
    expect(seen.counts(POLICY_EVALUATION_FAILED.name)).toEqual([
      'error_code=POLICY_VERSION_NOT_FOUND',
    ]);
    expect(seen.counts(COMMAND_FAILED.name)).toEqual([]);
  });

  test('a throwing logger or telemetry never changes the outcome', async () => {
    const seen = observed();
    const throwing = {
      ...seen.logger,
      child: () => ({
        ...seen.logger,
        info: () => {
          throw new Error('log down');
        },
        warn: () => {
          throw new Error('log down');
        },
        error: () => {
          throw new Error('log down');
        },
      }),
    };
    const telemetry: Telemetry = {
      ...seen.telemetry,
      counter: () => ({
        add: () => {
          throw new Error('telemetry down');
        },
      }),
    };
    const runtime = commandRuntime({ logger: throwing, telemetry }, 'Fixture');
    await expect(runtime.observe('Ok', {}, () => Promise.resolve('done'))).resolves.toBe('done');
    const refusal = new AppError(POLICY_VERSION_NOT_FOUND);
    await expect(runtime.observe('Refused', {}, () => Promise.reject(refusal))).rejects.toBe(
      refusal,
    );
  });

  test('refuses malformed dependencies at construction', () => {
    const seen = observed();
    const ok = { logger: seen.logger, telemetry: seen.telemetry };
    expect(() => commandRuntime(null as never, 'Fixture')).toThrow(TypeError);
    expect(() => commandRuntime({ ...ok, logger: {} as never }, 'Fixture')).toThrow(TypeError);
    expect(() => commandRuntime({ ...ok, telemetry: {} as never }, 'Fixture')).toThrow(TypeError);
    expect(() => commandRuntime({ ...ok, clock: 'now' as never }, 'Fixture')).toThrow(TypeError);
    expect(() => commandRuntime({ ...ok, audit: 1 as never }, 'Fixture')).toThrow(TypeError);
    expect(() =>
      commandRuntime({ ...ok, systemActors: { registry: TEST_REGISTRY } as never }, 'Fixture'),
    ).toThrow(TypeError);
    expect(() =>
      commandRuntime(
        { ...ok, systemActors: { registry: TEST_REGISTRY, keys: ['not-a-key'] } },
        'Fixture',
      ),
    ).toThrow(TypeError);
  });

  test('a clock that returns no valid Date is a TypeError when read', () => {
    const seen = observed();
    const runtime = commandRuntime(
      { logger: seen.logger, telemetry: seen.telemetry, clock: () => new Date(Number.NaN) },
      'Fixture',
    );
    expect(() => runtime.now()).toThrow(TypeError);
  });

  test('lists only the requirement-set read, the matching job, the two Growth recipient jobs and the payout evaluation for EvaluatePolicy in production; the test keys by id', () => {
    expect(EVALUATE_SYSTEM_ACTOR_KEYS).toEqual([
      'trust-risk.compliance-requirements',
      'fulfillment.matching-job',
      'growth.evaluate-campaign-audience',
      'growth.process-campaign-recipients',
      'commerce.reconcile-payments',
    ]);
    const seen = observed();
    const production = commandRuntime(
      { logger: seen.logger, telemetry: seen.telemetry },
      'Fixture',
    );
    expect(production.evaluateSystemActors).toEqual([
      systemActorId('trust-risk.compliance-requirements'),
      systemActorId('fulfillment.matching-job'),
      systemActorId('growth.evaluate-campaign-audience'),
      systemActorId('growth.process-campaign-recipients'),
      systemActorId('commerce.reconcile-payments'),
    ]);
    const test = commandRuntime(
      {
        logger: seen.logger,
        telemetry: seen.telemetry,
        systemActors: { registry: TEST_REGISTRY, keys: [], evaluateKeys: ['test.trust-risk-job'] },
      },
      'Fixture',
    );
    expect(test.evaluateSystemActors).toEqual([SYSTEM_ID]);
    expect(() =>
      commandRuntime(
        {
          logger: seen.logger,
          telemetry: seen.telemetry,
          systemActors: { registry: TEST_REGISTRY, keys: [], evaluateKeys: 'all' as never },
        },
        'Fixture',
      ),
    ).toThrow(TypeError);
  });

  test('lists exactly the PE-16 job for retire in production (FIX-RISK-004 D6), and the test keys by id', () => {
    expect(RETIRE_SYSTEM_ACTOR_KEYS).toEqual(['trust-risk.policy-effective-date-activation']);
    const seen = observed();
    const production = commandRuntime(
      { logger: seen.logger, telemetry: seen.telemetry },
      'Fixture',
    );
    expect(production.registry).toBeUndefined();
    expect(production.actorOptions.retireSystemActors).toEqual([
      'caff172f-6edf-4e5a-a69b-8e718057795f',
    ]);
    const test = commandRuntime(
      {
        logger: seen.logger,
        telemetry: seen.telemetry,
        systemActors: { registry: TEST_REGISTRY, keys: ['test.trust-risk-job'] },
      },
      'Fixture',
    );
    expect(test.registry).toBe(TEST_REGISTRY);
    expect(test.actorOptions.retireSystemActors).toEqual([SYSTEM_ID]);
    expect(test.evaluateSystemActors).toEqual([]);
    expect(SYSTEM_ACTORS.entries.some((entry) => entry.actor_id === SYSTEM_ID)).toBe(false);
  });
});

describe('errorCodeOf', () => {
  test('names an AppError by code, an Error by class, anything else unknown', () => {
    expect(errorCodeOf(new AppError(POLICY_VERSION_NOT_FOUND))).toBe('POLICY_VERSION_NOT_FOUND');
    expect(errorCodeOf(new RangeError('x'))).toBe('RangeError');
    expect(errorCodeOf('text')).toBe('unknown');
    const odd = new Error('x');
    odd.name = 'not a name!';
    expect(errorCodeOf(odd)).toBe('unknown');
  });
});
