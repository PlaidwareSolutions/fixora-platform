import type { AuthIdentity } from '@fixora/platform-auth';
import { isRecord } from '@fixora/shared-types';

/**
 * The internal actor behind a verified identity (FIX-ID-002, decision D4; Customer & Identity
 * Domain Specification sections 1 and 6.1): a registered user with its internal id and account
 * status, or a principal that no `AuthIdentityReference` maps yet. The status is the domain's
 * account status as a string; the pipeline never branches on it (the domain guards and the R18
 * rule of ADR-0012 decide what a suspended or closed account may do). A mapping that was erased
 * resolves as `unregistered`.
 */
export type ResolvedActor =
  | { readonly kind: 'user'; readonly id: string; readonly status: string }
  | { readonly kind: 'unregistered' };

/**
 * The port the pipeline resolves the actor through, on every `authenticated` route after the rate
 * limit and before the idempotency key (FIX-ID-002 D3, D4). The composition root implements it with
 * the Customer & Identity facade's `resolveActor`, which reads on its own connection before any
 * transaction opens (ADR-0011 T2). A failure rejects: an `AppError` such as `DATABASE_UNAVAILABLE`
 * reaches the client unchanged and anything else is an unexpected failure, so a lookup that could
 * not be made never degrades the request to anonymous or unregistered.
 */
export interface ActorResolver {
  resolve(identity: AuthIdentity, signal: AbortSignal): Promise<ResolvedActor>;
}

/** A lower-case canonical UUID: the internal user id grammar (FIX-ID-001). */
const USER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** An account status as the domain names it: upper-case letters and underscores, at most 64. */
const ACCOUNT_STATUS = /^[A-Z][A-Z_]{0,63}$/;

/**
 * Reads what a resolver returned into a frozen actor, or `undefined` when it is not one. Never
 * throws. The pipeline treats `undefined` as a programming error of the resolver (500), never as
 * an unregistered principal.
 */
export function readResolvedActor(value: unknown): ResolvedActor | undefined {
  try {
    if (!isRecord(value)) return undefined;
    if (value.kind === 'unregistered') return Object.freeze({ kind: 'unregistered' });
    const { kind, id, status } = value;
    if (
      kind !== 'user' ||
      typeof id !== 'string' ||
      !USER_ID.test(id) ||
      typeof status !== 'string' ||
      !ACCOUNT_STATUS.test(status)
    ) {
      return undefined;
    }
    return Object.freeze({ kind: 'user', id, status });
  } catch {
    return undefined; // a hostile value whose property access throws is not an actor
  }
}

export function isActorResolver(value: unknown): value is ActorResolver {
  return isRecord(value) && typeof value.resolve === 'function';
}
