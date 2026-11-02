import { AppError } from '@fixora/platform-errors';
import type { SystemActorRegistry } from '@fixora/platform-events';

import { RISK_ACTOR_NOT_PERMITTED } from '../errors/risk-errors.js';
import { type ActorReference, actorReference } from '../value-objects/actor-reference.js';

/**
 * Which actor type may perform each Trust & Risk lifecycle operation (FIX-RISK-003 decision D11;
 * ADR-0012: the operation names the system actors that may invoke it, so none unless named).
 * Every policy version operation and both hold operations need a `user`; retire also accepts a
 * `system` actor whose id the caller lists in `retireSystemActors`, empty by default, so every
 * system actor is refused until FIX-RISK-004 registers the effective-date job and FIX-RISK-002
 * lists it (hand-off H-5). No hold criterion and no automatic hold exists (FD-14 F-6).
 */

/** The lifecycle operations whose actor is checked: PE-12's seven and the two hold operations. */
export const RISK_LIFECYCLE_OPERATIONS = Object.freeze([
  'create',
  'edit',
  'validate',
  'approve',
  'activate',
  'retire',
  'abandon',
  'place',
  'release',
] as const);

export type RiskLifecycleOperation = (typeof RISK_LIFECYCLE_OPERATIONS)[number];

/** The actor options a transition or lifecycle is given. */
export interface LifecycleActorOptions {
  /** The system-actor registry the actor is checked against; defaults to `SYSTEM_ACTORS`. */
  readonly registry?: SystemActorRegistry;
  /** Ids of the system actors that may retire a version; empty by default. */
  readonly retireSystemActors?: readonly string[];
}

function isOperation(value: unknown): value is RiskLifecycleOperation {
  return (
    typeof value === 'string' && (RISK_LIFECYCLE_OPERATIONS as readonly string[]).includes(value)
  );
}

/**
 * Checks the actor of an operation before anything is read or written and returns its frozen,
 * lower-cased copy. A malformed actor, or one that breaks ADR-0012 against the registry, is the
 * `TypeError` of `actorReference`; an actor type the operation does not admit is
 * `RISK_ACTOR_NOT_PERMITTED` with `details { operation, actorType }` and never the id. An
 * unknown operation is a `TypeError` (fail closed).
 */
export function permittedActor(
  operation: RiskLifecycleOperation,
  actor: unknown,
  options: LifecycleActorOptions = {},
): ActorReference {
  if (!isOperation(operation)) throw new TypeError('permittedActor: unknown lifecycle operation');
  const checked = actorReference(actor, 'actor', options.registry);
  if (checked.type === 'user') return checked;
  const listed =
    operation === 'retire' &&
    (options.retireSystemActors ?? []).some((id) => id.toLowerCase() === checked.id);
  if (!listed) {
    throw new AppError(RISK_ACTOR_NOT_PERMITTED, {
      details: { operation, actorType: checked.type },
    });
  }
  return checked;
}
