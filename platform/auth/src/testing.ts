/**
 * @fixora/platform-auth/testing (FIX-PLAT-004, FIX-PLAT-005).
 *
 * The deterministic test provider and the deterministic test authoriser, on their own entry point
 * so that they are never part of the normal root export surface. They are test-only by contract:
 * a deployable's bootstrap must never compose them. Even misused neither is fail-open: the
 * provider refuses every credential and the authoriser denies every request it was not explicitly
 * configured with. No network, environment, clock, randomness or persistence is involved, and no
 * fixture here is realistic credential material.
 */
import { isAppError } from '@fixora/platform-errors';
import { isRecord } from '@fixora/shared-types';

import { AUTH_AUTHORIZER_UNAVAILABLE, AUTH_FORBIDDEN } from './authorization-errors.js';
import { authorize } from './authorize.js';
import {
  type AllowingGrant,
  type AuthorizationDecision,
  type AuthorizationRequest,
  type AuthorizationResource,
  type Authorizer,
  readAllowingGrant,
  readDecision,
  readResource,
} from './authorizer.js';
import { AUTH_REQUIRED } from './errors.js';
import type { AuthCredential } from './credential.js';
import { isPermissionKey } from './permission.js';
import { ANONYMOUS, type Principal, isProviderName, isSubject } from './principal.js';
import {
  type AuthenticationFacts,
  type AuthenticationProvider,
  type AuthenticationVerdict,
  readAuthenticationFacts,
} from './provider.js';

/** What a configured token resolves to: a subject, optionally marked as expired. */
export interface FakeIdentityRecord {
  readonly subject: string;
  readonly expired?: boolean;
  /** ADR-0014: the facts the verdict carries; omitted means the verdict carries none. */
  readonly authentication?: AuthenticationFacts;
}

export interface FakeAuthenticationProviderOptions {
  /** The label placed on resulting principals; `fake` by default. */
  readonly name?: string;
  /** The accepted bearer tokens and what each resolves to. Every other token is `invalid`. */
  readonly credentials: Readonly<Record<string, FakeIdentityRecord>>;
}

export interface FakeAuthenticationProvider extends AuthenticationProvider {
  /** How many times `verify` was called, so a test can prove the provider was or was not consulted. */
  readonly verificationCount: number;
  /** Until `setAvailable`, every `verify` rejects with `error`: the operational-failure path. */
  setUnavailable(error: Error): void;
  setAvailable(): void;
}

const INVALID: AuthenticationVerdict = Object.freeze({ kind: 'invalid' });
const EXPIRED: AuthenticationVerdict = Object.freeze({ kind: 'expired' });

/**
 * Creates a provider whose verdicts are fixed by its configuration: a configured token resolves
 * to `authenticated` with its subject, a configured token marked `expired` resolves to `expired`,
 * and any other token resolves to `invalid`. A misconfigured fixture is a programming error and
 * fails fast with a `TypeError` that never repeats a token.
 */
export function createFakeAuthenticationProvider(
  options: FakeAuthenticationProviderOptions,
): FakeAuthenticationProvider {
  if (!isRecord(options) || !isRecord(options.credentials)) {
    throw new TypeError(
      'createFakeAuthenticationProvider: options.credentials must be an object keyed by bearer token',
    );
  }
  const name = options.name ?? 'fake';
  if (!isProviderName(name)) {
    throw new TypeError(
      'createFakeAuthenticationProvider: options.name must be letters, digits, ".", "_" or "-"',
    );
  }
  const credentials = new Map<string, FakeIdentityRecord>();
  for (const [token, record] of Object.entries(options.credentials)) {
    const fields: Record<string, unknown> = isRecord(record) ? record : {};
    const subject: unknown = fields.subject;
    const expired: unknown = fields.expired;
    const facts = fields.authentication;
    const authentication = facts === undefined ? undefined : readAuthenticationFacts(facts);
    if (
      token === '' ||
      !isSubject(subject) ||
      (expired !== undefined && typeof expired !== 'boolean') ||
      (facts !== undefined && authentication === undefined)
    ) {
      throw new TypeError(
        `createFakeAuthenticationProvider: credential ${String(credentials.size + 1)} must map a non-empty token to { subject, expired?, authentication? }`,
      );
    }
    credentials.set(
      token,
      Object.freeze({
        subject,
        expired: expired === true,
        ...(authentication === undefined ? {} : { authentication }),
      }),
    );
  }

  let unavailable: Error | undefined;
  let count = 0;
  const provider: FakeAuthenticationProvider = {
    name,
    get verificationCount() {
      return count;
    },
    verify(credential: AuthCredential) {
      count += 1;
      if (unavailable !== undefined) return Promise.reject(unavailable);
      const record = credentials.get(credential.reveal());
      if (record === undefined) return Promise.resolve(INVALID);
      if (record.expired === true) return Promise.resolve(EXPIRED);
      return Promise.resolve<AuthenticationVerdict>({
        kind: 'authenticated',
        subject: record.subject,
        ...(record.authentication === undefined ? {} : { authentication: record.authentication }),
      });
    },
    setUnavailable(error: Error) {
      unavailable = error;
    },
    setAvailable() {
      unavailable = undefined;
    },
  };
  return Object.freeze(provider);
}

/** One allowed combination: this verified identity may use this permission, on this resource if given. */
export interface FakeAuthorizationGrant {
  readonly provider: string;
  readonly subject: string;
  /** A permission key, as declared with `definePermission`. */
  readonly permission: string;
  readonly resource?: { readonly type: string; readonly id: string };
  /** The grant the allow names (ADR-0012 note of 2026-11-09); omitted: an allow that names none. */
  readonly allowedBy?: AllowingGrant;
}

export interface FakeAuthorizerOptions {
  /** The authoriser's label; `fake-authorizer` by default. */
  readonly name?: string;
  /** The only allowed combinations. Everything else is denied. */
  readonly grants: readonly FakeAuthorizationGrant[];
}

export interface FakeAuthorizer extends Authorizer {
  /** How many times `decide` was called, so a test can prove the authoriser was or was not consulted. */
  readonly decisionCount: number;
  /** Until `setAvailable`, every `decide` rejects with `error`: the operational-failure path. */
  setUnavailable(error: Error): void;
  setAvailable(): void;
}

const ALLOW: AuthorizationDecision = Object.freeze({ kind: 'allow' });
const DENY: AuthorizationDecision = Object.freeze({ kind: 'deny' });

function grantKey(
  provider: string,
  subject: string,
  permission: string,
  resource: { readonly type: string; readonly id: string } | undefined,
): string {
  return JSON.stringify([
    provider,
    subject,
    permission,
    resource?.type ?? null,
    resource?.id ?? null,
  ]);
}

/**
 * Creates an authoriser whose decisions are fixed by its configuration: a request is allowed only
 * when its identity, permission key and resource exactly match a configured grant (a grant without
 * a resource matches only a request without one); every other request is denied. A misconfigured
 * grant is a programming error and fails fast with a `TypeError`.
 */
export function createFakeAuthorizer(options: FakeAuthorizerOptions): FakeAuthorizer {
  if (!isRecord(options) || !Array.isArray(options.grants)) {
    throw new TypeError('createFakeAuthorizer: options.grants must be an array');
  }
  const name = options.name ?? 'fake-authorizer';
  if (!isProviderName(name)) {
    throw new TypeError(
      'createFakeAuthorizer: options.name must be letters, digits, ".", "_" or "-"',
    );
  }
  const grants = new Map<string, AuthorizationDecision>();
  options.grants.forEach((grant: unknown, index) => {
    const fields: Record<string, unknown> = isRecord(grant) ? grant : {};
    const resource = fields.resource === undefined ? undefined : readResource(fields.resource);
    const allowedBy =
      fields.allowedBy === undefined ? undefined : readAllowingGrant(fields.allowedBy);
    if (
      (fields.allowedBy !== undefined && allowedBy === undefined) ||
      !isProviderName(fields.provider) ||
      !isSubject(fields.subject) ||
      !isPermissionKey(fields.permission) ||
      (fields.resource !== undefined && resource === undefined)
    ) {
      throw new TypeError(
        `createFakeAuthorizer: grant ${String(index + 1)} must be { provider, subject, permission, resource?, allowedBy? } within the bounds`,
      );
    }
    grants.set(
      grantKey(fields.provider, fields.subject, fields.permission, resource),
      allowedBy === undefined ? ALLOW : Object.freeze({ kind: 'allow', allowedBy }),
    );
  });

  let unavailable: Error | undefined;
  let count = 0;
  const authorizer: FakeAuthorizer = {
    name,
    get decisionCount() {
      return count;
    },
    decide(request: AuthorizationRequest) {
      count += 1;
      if (unavailable !== undefined) return Promise.reject(unavailable);
      const { provider, subject } = request.principal.identity;
      const key = grantKey(provider, subject, request.permission.key, request.resource);
      return Promise.resolve(grants.get(key) ?? DENY);
    },
    setUnavailable(error: Error) {
      unavailable = error;
    },
    setAvailable() {
      unavailable = undefined;
    },
  };
  return Object.freeze(authorizer);
}

/**
 * What an `Authorizer` port contract case needs (FIX-ID-005 decision D13; ADR-0011 Verification,
 * "Port contract tests"): the implementation under test, a request it allows, a request it denies
 * and, when the implementation can be made unavailable, the two switches. The same cases run
 * against the fake authoriser above and against the Customer & Identity implementation over
 * PostgreSQL, so the two cannot drift.
 */
export interface AuthorizerContractSubject {
  readonly authorizer: Authorizer;
  /** A request the implementation allows. */
  readonly allowed: AuthorizationRequest;
  /** A request the implementation denies. */
  readonly denied: AuthorizationRequest;
  /** Makes every `decide` fail operationally until `restore`; omitted when the suite cannot. */
  readonly unavailable?: {
    readonly fail: () => void | Promise<void>;
    readonly restore: () => void | Promise<void>;
  };
}

/** One named case; `run` throws on failure and never imports a test runner. */
export interface AuthorizerContractCase {
  readonly name: string;
  readonly run: () => Promise<void>;
}

/** An `AuthorizeInput` from a request, omitting `resource` when the request names none. */
function inputOf(
  principal: Principal,
  request: AuthorizationRequest,
): {
  principal: Principal;
  permission: AuthorizationRequest['permission'];
  resource?: AuthorizationResource;
} {
  return request.resource === undefined
    ? { principal, permission: request.permission }
    : { principal, permission: request.permission, resource: request.resource };
}

function fail(message: string): never {
  throw new Error(`authorizer port contract: ${message}`);
}

function assertDecision(value: unknown, kind: 'allow' | 'deny', what: string): void {
  // an allow may also name the grant that allowed it (ADR-0012 note of 2026-11-09); nothing else
  const read = readDecision(value);
  if (read?.kind !== kind) {
    fail(`${what} must be exactly { kind: '${kind}' }, plus a well-formed allowedBy on an allow`);
  }
}

/**
 * The shared contract cases of the `Authorizer` port. A suite iterates them with its runner:
 * `for (const c of authorizerPortContractCases(subject)) test(c.name, c.run)`.
 */
export function authorizerPortContractCases(
  subject: AuthorizerContractSubject,
): readonly AuthorizerContractCase[] {
  const { authorizer, allowed, denied, unavailable } = subject;
  const deps = { authorizer };
  const cases: AuthorizerContractCase[] = [
    {
      name: 'has a diagnostic name within the provider-name grammar',
      run: () => {
        if (!isProviderName(authorizer.name)) fail('name must be a valid label');
        return Promise.resolve();
      },
    },
    {
      name: 'answers an allowed request with { kind: allow } (and at most a well-formed allowedBy) and nothing else',
      run: async () => {
        assertDecision(await authorizer.decide(allowed), 'allow', 'the allowed decision');
      },
    },
    {
      name: 'answers a denied request with exactly { kind: deny }',
      run: async () => {
        assertDecision(await authorizer.decide(denied), 'deny', 'the denied decision');
      },
    },
    {
      name: 'is deterministic: the same request answers the same way twice, with no cache to invalidate',
      run: async () => {
        assertDecision(await authorizer.decide(allowed), 'allow', 'the first allowed decision');
        assertDecision(await authorizer.decide(allowed), 'allow', 'the second allowed decision');
        assertDecision(await authorizer.decide(denied), 'deny', 'the first denied decision');
        assertDecision(await authorizer.decide(denied), 'deny', 'the second denied decision');
      },
    },
    {
      name: 'the visibility purpose is a hint only: the same requests answer the same way with it',
      run: async () => {
        assertDecision(
          await authorizer.decide(Object.freeze({ ...allowed, purpose: 'visibility' as const })),
          'allow',
          'the allowed decision of a visibility probe',
        );
        assertDecision(
          await authorizer.decide(Object.freeze({ ...denied, purpose: 'visibility' as const })),
          'deny',
          'the denied decision of a visibility probe',
        );
      },
    },
    {
      name: 'through authorize, an allowed request yields a frozen AuthorizedAction naming the request',
      run: async () => {
        const action = await authorize(inputOf(allowed.principal, allowed), deps);
        if (!Object.isFrozen(action)) fail('the AuthorizedAction must be frozen');
        if (action.permission !== allowed.permission) fail('the action must name the permission');
        if (
          action.principal.identity.subject !== allowed.principal.identity.subject ||
          action.principal.identity.provider !== allowed.principal.identity.provider
        ) {
          fail('the action must name the principal');
        }
      },
    },
    {
      name: 'through authorize, a denied request is AUTH_FORBIDDEN (403, not retryable)',
      run: async () => {
        try {
          await authorize(inputOf(denied.principal, denied), deps);
        } catch (error) {
          if (!isAppError(error) || error.code !== AUTH_FORBIDDEN.code || error.status !== 403) {
            fail('a denial must surface as AUTH_FORBIDDEN');
          }
          return;
        }
        fail('a denied request must not be authorised');
      },
    },
    {
      name: 'through authorize, an anonymous principal is refused before decide is consulted',
      run: async () => {
        const consulted = { value: false };
        const spy: Authorizer = {
          name: authorizer.name,
          decide: (request) => {
            consulted.value = true;
            return authorizer.decide(request);
          },
        };
        try {
          await authorize(inputOf(ANONYMOUS, allowed), { authorizer: spy });
        } catch (error) {
          if (!isAppError(error) || error.code !== AUTH_REQUIRED.code) {
            fail('an anonymous principal must be AUTH_REQUIRED');
          }
          if (consulted.value) fail('decide must not be consulted for an anonymous principal');
          return;
        }
        fail('an anonymous principal must not be authorised');
      },
    },
  ];
  if (unavailable !== undefined) {
    cases.push({
      name: 'through authorize, an operational failure is AUTH_AUTHORIZER_UNAVAILABLE (503, retryable) and never an allow',
      run: async () => {
        await unavailable.fail();
        try {
          try {
            await authorize(inputOf(allowed.principal, allowed), deps);
          } catch (error) {
            if (
              !isAppError(error) ||
              error.code !== AUTH_AUTHORIZER_UNAVAILABLE.code ||
              error.status !== 503 ||
              !error.retryable
            ) {
              fail('an outage must surface as AUTH_AUTHORIZER_UNAVAILABLE');
            }
            return;
          }
          fail('an unavailable authoriser must not allow');
        } finally {
          await unavailable.restore();
        }
      },
    });
    cases.push({
      name: 'after the outage ends, the same requests are decided again from current data',
      run: async () => {
        assertDecision(
          await authorizer.decide(allowed),
          'allow',
          'the allowed decision after restore',
        );
        assertDecision(
          await authorizer.decide(denied),
          'deny',
          'the denied decision after restore',
        );
      },
    });
  }
  return Object.freeze(cases);
}
