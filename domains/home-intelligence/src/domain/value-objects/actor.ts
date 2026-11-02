import {
  type ActorViolation,
  type SystemActorRegistry,
  SYSTEM_ACTORS,
  actorViolation,
} from '@fixora/platform-events';

import { isUuid } from './identifiers.js';

/**
 * The actor of a provenance row (FIX-HOME-001 decision D11; ADR-0012 R2 to R5): an internal User id
 * of Customer & Identity, or a system-actor registry entry. Never a provider subject, e-mail or
 * phone (FD-14 statement 3). `anonymous` is refused: no Wave 1 flow writes a fact anonymously, and
 * `fact_provenance_created_by_type_check` allows only `user` and `system`.
 */
export const PROVENANCE_ACTOR_TYPES = Object.freeze(['user', 'system'] as const);

export type ProvenanceActorType = (typeof PROVENANCE_ACTOR_TYPES)[number];

export interface ProvenanceActor {
  readonly type: ProvenanceActorType;
  readonly id: string;
}

/** Why a provenance actor is refused: an ADR-0012 code, or one of this domain's two. */
export type ProvenanceActorViolation =
  ActorViolation | 'ACTOR_NOT_AN_OBJECT' | 'ACTOR_ANONYMOUS_REFUSED';

/**
 * The first rule the actor breaks, or `undefined`. ADR-0012 R2 to R5 are checked by
 * `actorViolation` of `@fixora/platform-events` against `registry` (a `system` id must be a registry
 * entry, a `user` id must not be one). The registry holds only `anonymous` today, so a test that
 * needs a valid `system` actor passes a test registry; production callers use the default. Ids must
 * be lowercase, the form PostgreSQL returns.
 */
export function provenanceActorViolation(
  value: unknown,
  registry: SystemActorRegistry = SYSTEM_ACTORS,
): ProvenanceActorViolation | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return 'ACTOR_NOT_AN_OBJECT';
  }
  const { type, id } = value as Record<string, unknown>;
  if (type === 'anonymous') return 'ACTOR_ANONYMOUS_REFUSED';
  const violation = actorViolation(type, id, registry);
  if (violation !== undefined) return violation;
  return isUuid(id) ? undefined : 'ACTOR_ID_INVALID';
}
