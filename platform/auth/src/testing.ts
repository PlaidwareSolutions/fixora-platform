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
import { isRecord } from '@fixora/shared-types';

import {
  type AuthorizationDecision,
  type AuthorizationRequest,
  type Authorizer,
  readResource,
} from './authorizer.js';
import type { AuthCredential } from './credential.js';
import { isPermissionKey } from './permission.js';
import { isProviderName, isSubject } from './principal.js';
import type { AuthenticationProvider, AuthenticationVerdict } from './provider.js';

/** What a configured token resolves to: a subject, optionally marked as expired. */
export interface FakeIdentityRecord {
  readonly subject: string;
  readonly expired?: boolean;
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
    if (
      token === '' ||
      !isSubject(subject) ||
      (expired !== undefined && typeof expired !== 'boolean')
    ) {
      throw new TypeError(
        `createFakeAuthenticationProvider: credential ${String(credentials.size + 1)} must map a non-empty token to { subject, expired? }`,
      );
    }
    credentials.set(token, Object.freeze({ subject, expired: expired === true }));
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
  const grants = new Set<string>();
  options.grants.forEach((grant: unknown, index) => {
    const fields: Record<string, unknown> = isRecord(grant) ? grant : {};
    const resource = fields.resource === undefined ? undefined : readResource(fields.resource);
    if (
      !isProviderName(fields.provider) ||
      !isSubject(fields.subject) ||
      !isPermissionKey(fields.permission) ||
      (fields.resource !== undefined && resource === undefined)
    ) {
      throw new TypeError(
        `createFakeAuthorizer: grant ${String(index + 1)} must be { provider, subject, permission, resource? } within the bounds`,
      );
    }
    grants.add(grantKey(fields.provider, fields.subject, fields.permission, resource));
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
      return Promise.resolve(grants.has(key) ? ALLOW : DENY);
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
