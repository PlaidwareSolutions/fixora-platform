/**
 * @fixora/platform-auth/testing (FIX-PLAT-004).
 *
 * The deterministic test provider, on its own entry point so that it is never part of the normal
 * root export surface. It is test-only by contract: a deployable's bootstrap must never compose
 * it. Even misused it is not fail-open, because it refuses every credential it was not explicitly
 * configured with. No network, environment, clock, randomness or persistence is involved, and no
 * fixture here is realistic credential material.
 */
import { isRecord } from '@fixora/shared-types';

import type { AuthCredential } from './credential.js';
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
