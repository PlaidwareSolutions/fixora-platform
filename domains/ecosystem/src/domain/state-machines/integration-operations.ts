import { AppError } from '@fixora/platform-errors';

import type { Integration, IntegrationStateChange } from '../aggregates/model.js';
import { ECOSYSTEM_AUTOMATIC_TRANSITION_NOT_PERMITTED } from '../errors/ecosystem-rule-errors.js';
import { assertThat, isRecord } from '../value-objects/checks.js';
import { classifyTestAnswer } from './answers.js';
import { mintChange } from './changes.js';
import {
  ACTOR_KINDS,
  type ActorKind,
  type TransitionRecord,
  assertIntegration,
  moveTarget,
  precondition,
  record,
} from './common.js';
import { automaticHealthMovePermitted } from './invariant-rules.js';
import { INTEGRATION_MACHINE, type IntegrationOperation } from './transitions.js';

/**
 * The `Integration` operations (FIX-ECO-003 plan section 3, decisions D-1, D-3, D-5, D-8). Each is a
 * pure function of the loaded integration and explicit inputs: it returns the minted change to save
 * under the version it read and one transition record, or throws having written nothing. The
 * FIX-ECO-002 commands load, call, save (compare-and-set on `version`) and audit in one transaction.
 */

export interface IntegrationMove {
  readonly change: IntegrationStateChange;
  readonly transition: TransitionRecord;
}

/** Who asks for a health move or a disable (decision D-8). */
export interface Actor {
  readonly kind: ActorKind;
}

function assertActor(value: unknown, operation: string): asserts value is Actor {
  assertThat(
    isRecord(value) && (ACTOR_KINDS as readonly unknown[]).includes(value.kind),
    operation,
    'actor',
    'a STAFF or AUTOMATION actor',
  );
}

function move(
  integration: Integration,
  operation: IntegrationOperation,
  extra: Parameters<typeof record>[5] = {},
): IntegrationMove {
  const to = moveTarget(INTEGRATION_MACHINE, integration.state, operation);
  return Object.freeze({
    change: mintChange({ id: integration.id, state: to, version: integration.version }),
    transition: record(INTEGRATION_MACHINE, operation, integration, integration.state, to, extra),
  });
}

/**
 * `ConfigureIntegration` (specification section 7): from `DRAFT`, and by amendment from `FAILED`
 * (reconfigure after a failed test) and `DISABLED` (bring a disabled integration back; it must pass
 * a new test before it operates again).
 */
export function configureIntegration(integration: Integration): IntegrationMove {
  assertIntegration(integration, 'configureIntegration');
  return move(integration, 'configureIntegration');
}

/** `TestIntegration`: the test starts (from `CONFIGURED`, and by amendment a retest from `FAILED`). */
export function startIntegrationTest(integration: Integration): IntegrationMove {
  assertIntegration(integration, 'startIntegrationTest');
  return move(integration, 'startIntegrationTest');
}

/**
 * `ActivateIntegration`: `TESTING -> ACTIVE` only on a passed test (a partner answer whose
 * `healthy` is exactly `true`). An ambiguous, failed or unknown test answer never activates
 * (Constitution section 23).
 */
export function activateIntegration(
  integration: Integration,
  testAnswer: unknown,
): IntegrationMove {
  assertIntegration(integration, 'activateIntegration');
  moveTarget(INTEGRATION_MACHINE, integration.state, 'activateIntegration');
  if (classifyTestAnswer(testAnswer) !== 'PASSED') throw precondition('TEST_NOT_PASSED');
  return move(integration, 'activateIntegration');
}

/** The test did not pass: `TESTING -> FAILED` (amendment A-1). A passed test cannot fail. */
export function failIntegrationTest(
  integration: Integration,
  testAnswer: unknown,
): IntegrationMove {
  assertIntegration(integration, 'failIntegrationTest');
  moveTarget(INTEGRATION_MACHINE, integration.state, 'failIntegrationTest');
  if (classifyTestAnswer(testAnswer) === 'PASSED') throw precondition('TEST_PASSED');
  return move(integration, 'failIntegrationTest', { testAnswer: 'NOT_PASSED' });
}

function healthMove(
  integration: Integration,
  actor: unknown,
  operation: 'degradeIntegration' | 'recoverIntegration',
): IntegrationMove {
  assertIntegration(integration, operation);
  assertActor(actor, operation);
  moveTarget(INTEGRATION_MACHINE, integration.state, operation);
  if (actor.kind === 'AUTOMATION' && !automaticHealthMovePermitted()) {
    throw new AppError(ECOSYSTEM_AUTOMATIC_TRANSITION_NOT_PERMITTED, {
      details: { reason: 'HEALTH_POLICY_UNNAMED' },
    });
  }
  return move(integration, operation, { actor: actor.kind });
}

/**
 * `ACTIVE -> DEGRADED`. By a staff command; by automation only under the named policy value of
 * OD-W10-11, which is not named, so automation is refused (`HEALTH_POLICY_UNNAMED`).
 */
export function degradeIntegration(integration: Integration, actor: Actor): IntegrationMove {
  return healthMove(integration, actor, 'degradeIntegration');
}

/** `DEGRADED -> ACTIVE`, under the same rule as `degradeIntegration`. */
export function recoverIntegration(integration: Integration, actor: Actor): IntegrationMove {
  return healthMove(integration, actor, 'recoverIntegration');
}

/**
 * `DisableIntegration`: from `ACTIVE`, and by amendment from `DEGRADED`. A staff command only; no
 * policy lets automation disable (OD-W10-11 A: "only a staff command degrades, recovers or
 * disables"). A disabled integration delivers nothing and accepts no inbound event (decision D-7).
 */
export function disableIntegration(integration: Integration, actor: Actor): IntegrationMove {
  assertIntegration(integration, 'disableIntegration');
  assertActor(actor, 'disableIntegration');
  moveTarget(INTEGRATION_MACHINE, integration.state, 'disableIntegration');
  if (actor.kind !== 'STAFF') {
    throw new AppError(ECOSYSTEM_AUTOMATIC_TRANSITION_NOT_PERMITTED, {
      details: { reason: 'STAFF_ONLY' },
    });
  }
  return move(integration, 'disableIntegration', { actor: actor.kind });
}
