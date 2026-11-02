import { APP_ENVIRONMENTS, type AppEnvironment } from '@fixora/platform-config';
import { AppError } from '@fixora/platform-errors';

import {
  POLICY_APPROVAL_SEPARATION_REQUIRED,
  RISK_ACTOR_NOT_PERMITTED,
} from '../errors/risk-errors.js';
import type { ActorReference } from '../value-objects/actor-reference.js';
import { transitionReason } from './transition-reason.js';

/**
 * Separation of duties for approving a policy version (ADR-0010 PE-19; FIX-RISK-003 decision D6)
 * with the founder's exception OD-0010-1 (2026-11-02): the creator of a version may approve it
 * only in Development, only as the sole holder of the approve permission (a sole `platform_admin`),
 * only with a recorded reason, and the approval is then marked as a self-approval for the
 * FIX-RISK-002 audit row. There is no exception in Staging or Production. Who holds the permission,
 * and whether the approver is its sole `ACTIVE` holder, is the FIX-RISK-005 route's input from
 * FIX-ID-005; this check trusts the boolean and holds for an actor with every permission.
 */

/** Why a self-approval is refused; the closed set of `POLICY_APPROVAL_SEPARATION_REQUIRED` `details.reason`. */
export const SEPARATION_OF_DUTIES_FAULTS = Object.freeze([
  /** The creator approves in Staging or Production. */
  'self-approval-environment',
  /** The creator approves in Development but is not the sole holder of the approve permission. */
  'self-approval-not-sole-holder',
] as const);

export type SeparationOfDutiesFault = (typeof SEPARATION_OF_DUTIES_FAULTS)[number];

export interface SeparationOfDutiesInput {
  /** The version's creator, as stored. */
  readonly creator: ActorReference;
  /** The approving actor, already checked with `actorReference`. */
  readonly approver: ActorReference;
  /** The deployment environment the approval happens in. */
  readonly environment: AppEnvironment;
  /** True only when the approver is the sole `ACTIVE` holder of the approve permission. */
  readonly approverIsSoleHolder: boolean;
  /** The approval reason (D12); required for every approval. */
  readonly reason: unknown;
}

export interface SeparationOfDutiesResult {
  /** True for the Development exception only: the creator approved its own version. */
  readonly selfApproval: boolean;
  /** The checked reason. */
  readonly reason: string;
}

function isAppEnvironment(value: unknown): value is AppEnvironment {
  return typeof value === 'string' && (APP_ENVIRONMENTS as readonly string[]).includes(value);
}

/** Whether two actors are the same (type, and id in any letter case). */
export function sameActor(left: ActorReference, right: ActorReference): boolean {
  return left.type === right.type && left.id.toLowerCase() === right.id.toLowerCase();
}

/**
 * Checks an approval, in this order: an environment outside `APP_ENVIRONMENTS` or a non-boolean
 * `approverIsSoleHolder` is a `TypeError` (fail closed); a `system` approver is
 * `RISK_ACTOR_NOT_PERMITTED` (D11); a missing or malformed reason is
 * `RISK_TRANSITION_REASON_REQUIRED`; an approver other than the creator passes with
 * `selfApproval: false`; the creator passes with `selfApproval: true` only in Development as the
 * sole holder, and is otherwise `POLICY_APPROVAL_SEPARATION_REQUIRED`
 * (`self-approval-environment`, then `self-approval-not-sole-holder`).
 */
export function separationOfDuties(input: SeparationOfDutiesInput): SeparationOfDutiesResult {
  if (!isAppEnvironment(input.environment)) {
    throw new TypeError(`environment must be one of ${APP_ENVIRONMENTS.join(', ')}`);
  }
  if (typeof input.approverIsSoleHolder !== 'boolean') {
    throw new TypeError('approverIsSoleHolder must be a boolean');
  }
  if (input.approver.type !== 'user') {
    throw new AppError(RISK_ACTOR_NOT_PERMITTED, {
      details: { operation: 'approve', actorType: input.approver.type },
    });
  }
  const reason = transitionReason(input.reason);
  if (!sameActor(input.creator, input.approver)) {
    return Object.freeze({ selfApproval: false, reason });
  }
  if (input.environment !== 'development') {
    throw new AppError(POLICY_APPROVAL_SEPARATION_REQUIRED, {
      details: { reason: 'self-approval-environment' },
    });
  }
  if (!input.approverIsSoleHolder) {
    throw new AppError(POLICY_APPROVAL_SEPARATION_REQUIRED, {
      details: { reason: 'self-approval-not-sole-holder' },
    });
  }
  return Object.freeze({ selfApproval: true, reason });
}
