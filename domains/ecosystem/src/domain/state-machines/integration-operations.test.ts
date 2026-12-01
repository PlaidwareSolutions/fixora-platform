import { AppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import { isMintedChange } from './changes.js';
import {
  AUTOMATION,
  FAILED_TEST,
  PASSED_TEST,
  STAFF,
  integration,
} from './fixtures.test-support.js';
import {
  activateIntegration,
  configureIntegration,
  degradeIntegration,
  disableIntegration,
  failIntegrationTest,
  recoverIntegration,
  startIntegrationTest,
} from './integration-operations.js';
import { INTEGRATION_HEALTH_POLICY, automaticHealthMovePermitted } from './invariant-rules.js';

function refusal(run: () => unknown): AppError {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    return error as AppError;
  }
  throw new Error('expected a refusal');
}

describe('the integration operations (FIX-ECO-003 D-3, D-5, D-8)', () => {
  test('a move returns a minted, frozen change under the version read, and a closed record', () => {
    const subject = integration('DRAFT', 7);
    const { change, transition } = configureIntegration(subject);
    expect(change).toEqual({ id: subject.id, state: 'CONFIGURED', version: 7 });
    expect(isMintedChange(change)).toBe(true);
    expect(Object.isFrozen(change)).toBe(true);
    expect(isMintedChange({ ...change })).toBe(false);
    expect(transition).toEqual({
      aggregate: 'Integration',
      operation: 'configureIntegration',
      aggregateId: subject.id,
      versionRead: 7,
      from: 'DRAFT',
      to: 'CONFIGURED',
    });
  });

  test('ActivateIntegration needs a passed test; an ambiguous or failed probe never activates', () => {
    expect(activateIntegration(integration('TESTING'), PASSED_TEST).change.state).toBe('ACTIVE');
    for (const answer of [FAILED_TEST, null, undefined, {}, { healthy: 'true' }, { healthy: 1 }]) {
      const error = refusal(() => activateIntegration(integration('TESTING'), answer));
      expect(error.code).toBe('ECOSYSTEM_PRECONDITION_NOT_MET');
      expect(error.details).toEqual({ precondition: 'TEST_NOT_PASSED' });
    }
  });

  test('a test that did not pass fails the integration; a passed one cannot', () => {
    for (const answer of [FAILED_TEST, null, { healthy: 'yes' }]) {
      const { change, transition } = failIntegrationTest(integration('TESTING'), answer);
      expect(change.state).toBe('FAILED');
      expect(transition.testAnswer).toBe('NOT_PASSED');
    }
    expect(refusal(() => failIntegrationTest(integration('TESTING'), PASSED_TEST)).details).toEqual(
      { precondition: 'TEST_PASSED' },
    );
  });

  test('FAILED is left by a retest or a reconfiguration (A-1)', () => {
    expect(startIntegrationTest(integration('FAILED')).change.state).toBe('TESTING');
    expect(configureIntegration(integration('FAILED')).change.state).toBe('CONFIGURED');
    expect(configureIntegration(integration('DISABLED')).change.state).toBe('CONFIGURED');
  });

  test('OD-W10-11: the health policy is not named, so automation never degrades or recovers', () => {
    expect(INTEGRATION_HEALTH_POLICY.policyName).toBeNull();
    expect(automaticHealthMovePermitted()).toBe(false);
    for (const [run, state] of [
      [degradeIntegration, 'ACTIVE'],
      [recoverIntegration, 'DEGRADED'],
    ] as const) {
      const error = refusal(() => run(integration(state), AUTOMATION));
      expect(error.code).toBe('ECOSYSTEM_AUTOMATIC_TRANSITION_NOT_PERMITTED');
      expect(error.details).toEqual({ reason: 'HEALTH_POLICY_UNNAMED' });
      const moved = run(integration(state), STAFF);
      expect(moved.transition.actor).toBe('STAFF');
    }
  });

  test('only a staff command disables, from ACTIVE or DEGRADED', () => {
    for (const state of ['ACTIVE', 'DEGRADED'] as const) {
      expect(disableIntegration(integration(state), STAFF).change.state).toBe('DISABLED');
      const error = refusal(() => disableIntegration(integration(state), AUTOMATION));
      expect(error.code).toBe('ECOSYSTEM_AUTOMATIC_TRANSITION_NOT_PERMITTED');
      expect(error.details).toEqual({ reason: 'STAFF_ONLY' });
    }
  });

  test('the table is checked before the actor rule: an illegal pair is the transition refusal', () => {
    expect(refusal(() => degradeIntegration(integration('DRAFT'), AUTOMATION)).code).toBe(
      'ECOSYSTEM_INVALID_STATE_TRANSITION',
    );
  });

  test('malformed arguments are the caller TypeError', () => {
    expect(() => configureIntegration({ id: 'x' } as never)).toThrow(TypeError);
    expect(() => configureIntegration({ ...integration('DRAFT'), state: 'LIVE' } as never)).toThrow(
      TypeError,
    );
    expect(() => degradeIntegration(integration('ACTIVE'), { kind: 'SYSTEM' } as never)).toThrow(
      TypeError,
    );
    expect(() => disableIntegration(integration('ACTIVE'), undefined as never)).toThrow(TypeError);
  });
});
