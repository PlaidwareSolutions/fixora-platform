/**
 * Test support of `@fixora/api` (FIX-ID-002, decisions D3 and D4): what a suite that composes
 * `authenticated` routes without the Customer & Identity domain needs now that every such route
 * declares `access` and every authenticated request resolves its internal actor. Test-only by
 * contract: it lives under `src/test-support/`, which the build excludes and the lint preset treats
 * as test code. Nothing here is composed by the bootstrap.
 */
import { createHash } from 'node:crypto';

import {
  type AuthIdentity,
  type AuthorizationDecision,
  type Authorizer,
  definePermission,
} from '@fixora/platform-auth';

import type { ActorResolver, ResolvedActor } from '../http/actor.js';
import type { RouteAccess } from '../http/router.js';

/** The permission of a test route whose suite tests something other than authorisation. */
export const TEST_ROUTE_PERMISSION = definePermission({
  key: 'test.route',
  owner: 'apps/api tests',
  description: 'Uses a test route of an apps/api suite; never declared by production code.',
});

/** The `access` of such a route: the test permission, no resource. */
export const TEST_ROUTE_ACCESS: RouteAccess = Object.freeze({ permission: TEST_ROUTE_PERMISSION });

const ALLOW: AuthorizationDecision = Object.freeze({ kind: 'allow' });
const DENY: AuthorizationDecision = Object.freeze({ kind: 'deny' });

/**
 * Allows `TEST_ROUTE_PERMISSION` to every authenticated identity and denies every other permission,
 * so a suite about idempotency, concurrency or rate limits keeps its assertion while each of its
 * routes passes through the pipeline's authorisation step.
 */
export const TEST_ROUTE_AUTHORIZER: Authorizer = Object.freeze({
  name: 'test-route-authorizer',
  decide: (request: Parameters<Authorizer['decide']>[0]) =>
    Promise.resolve(request.permission.key === TEST_ROUTE_PERMISSION.key ? ALLOW : DENY),
});

/** A deterministic lower-case UUID for an identity, so a suite can predict `actor_id`. */
export function testActorId(identity: AuthIdentity): string {
  const hex = createHash('sha256')
    .update(`${identity.provider}\u0000${identity.subject}`)
    .digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `4${hex.slice(13, 16)}`,
    `8${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join('-');
}

export interface StubActorResolverOptions {
  /** Subjects no user maps: they resolve as `unregistered`. */
  readonly unregistered?: readonly string[];
  /** Fixed answers by subject, overriding the default `ACTIVE` user. */
  readonly actors?: Readonly<Record<string, ResolvedActor>>;
}

export interface StubActorResolver extends ActorResolver {
  /** How many times `resolve` ran, so a suite can prove the step ran or did not. */
  readonly calls: number;
  /** Until `setAvailable`, every `resolve` rejects with `error`: the lookup-failure path. */
  setUnavailable(error: Error): void;
  setAvailable(): void;
}

/**
 * Resolves every identity to an `ACTIVE` user whose id is `testActorId(identity)`, unless the
 * options say otherwise. The stand-in for the Customer & Identity facade's `resolveActor` in the
 * suites that compose authenticated routes without that domain.
 */
export function createStubActorResolver(options: StubActorResolverOptions = {}): StubActorResolver {
  const unregistered = new Set(options.unregistered ?? []);
  const actors = new Map(Object.entries(options.actors ?? {}));
  let unavailable: Error | undefined;
  let calls = 0;
  return {
    get calls() {
      return calls;
    },
    resolve(identity: AuthIdentity): Promise<ResolvedActor> {
      calls += 1;
      if (unavailable !== undefined) return Promise.reject(unavailable);
      const fixed = actors.get(identity.subject);
      if (fixed !== undefined) return Promise.resolve(fixed);
      if (unregistered.has(identity.subject)) return Promise.resolve({ kind: 'unregistered' });
      return Promise.resolve({ kind: 'user', id: testActorId(identity), status: 'ACTIVE' });
    },
    setUnavailable(error: Error) {
      unavailable = error;
    },
    setAvailable() {
      unavailable = undefined;
    },
  };
}
