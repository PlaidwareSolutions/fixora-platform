import { type SystemActorRegistry, SYSTEM_ACTORS, actorViolation } from '@fixora/platform-events';

/**
 * Who created, approved, evaluated, placed or released a Trust & Risk record (FIX-RISK-001 decision
 * D10; ADR-0012 R2 to R5; FD-14 statement 3): an internal identifier only, a `user` id from
 * Customer & Identity or a `system` id from the system-actor registry. Never a provider subject, an
 * e-mail address or a phone number. `anonymous` (R5) is not admitted on any `risk` table: no write
 * here is a public unauthenticated one that its requirement approves.
 */

/** The actor types every `risk` actor column admits (the `*_actor_type_check` constraints). */
export const RISK_ACTOR_TYPES = Object.freeze(['user', 'system'] as const);

export type RiskActorType = (typeof RISK_ACTOR_TYPES)[number];

export interface ActorReference {
  readonly type: RiskActorType;
  readonly id: string;
}

export function isRiskActorType(value: unknown): value is RiskActorType {
  return typeof value === 'string' && (RISK_ACTOR_TYPES as readonly string[]).includes(value);
}

/**
 * Checks an actor before any statement and returns a frozen copy with the id lower-cased: the type
 * must be `user` or `system`, and the pair must satisfy ADR-0012 through `actorViolation` (a `user`
 * id is never a registry id, a `system` id is a registered non-anonymous entry). `registry`
 * defaults to `SYSTEM_ACTORS`, as `actorViolation`'s does; tests pass one holding a `system` entry
 * because the v1 registry holds only `anonymous`. The `TypeError` names the field and the
 * violation code, never the value.
 */
export function actorReference(
  value: unknown,
  field: string,
  registry: SystemActorRegistry = SYSTEM_ACTORS,
): ActorReference {
  if (typeof value !== 'object' || value === null) {
    throw new TypeError(`${field} must be an actor { type, id }`);
  }
  const { type, id } = value as { readonly type?: unknown; readonly id?: unknown };
  if (!isRiskActorType(type)) {
    throw new TypeError(`${field}: ACTOR_TYPE_NOT_ADMITTED (only user or system)`);
  }
  const violation = actorViolation(type, id, registry);
  if (violation !== undefined) throw new TypeError(`${field}: ${violation}`);
  return Object.freeze({ type, id: (id as string).toLowerCase() });
}
