import { CONTROL_ORIGIN } from './ports.js';

/**
 * The control client of the E2E API composition (FIX-HO-001 D14, frozen): mint a test principal
 * for a profile and drive the failure states. Loopback only; never part of a deployable.
 */

/** The fixture profiles (`apps/api/src/test-support/e2e-authorizer.ts`); FIX-HO-002/003 may append. */
export type E2eProfile =
  'homeowner' | 'homeowner-unverified' | 'no-permissions' | 'registration-denied';

export interface TestPrincipal {
  /** The fixture bearer token, `fixture-<uuid>`. */
  readonly token: string;
  readonly subject: string;
  readonly profile: E2eProfile;
}

async function post(path: string, body?: unknown): Promise<Response> {
  const response = await fetch(`${CONTROL_ORIGIN}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!response.ok) throw new Error(`control ${path} answered ${String(response.status)}`);
  return response;
}

export async function mintPrincipal(profile: E2eProfile): Promise<TestPrincipal> {
  const response = await post('/principals', { profile });
  const body = (await response.json()) as { token: string; subject: string };
  return { token: body.token, subject: body.subject, profile };
}

/** The provider answers this principal's credential as expired from now on. */
export async function expirePrincipal(principal: TestPrincipal): Promise<void> {
  await post(`/principals/${principal.token}/expire`);
}

/** A new token for the same person (same subject and profile): signing in again after expiry. */
export async function renewPrincipal(principal: TestPrincipal): Promise<TestPrincipal> {
  const response = await post(`/principals/${principal.token}/renew`);
  const body = (await response.json()) as { token: string; subject: string };
  return { token: body.token, subject: body.subject, profile: principal.profile };
}

/** Every credential check fails as the provider being unavailable until `restoreProvider`. */
export async function failProvider(): Promise<void> {
  await post('/provider/unavailable');
}

export async function restoreProvider(): Promise<void> {
  await post('/provider/available');
}

/**
 * Runs the outbox dispatcher until nothing is due, so the real consumers (today
 * `customer-identity.property-created`, which grants a household access to a property it created)
 * have applied every event recorded so far. FIX-HO-002 and FIX-HO-003 call it after creating a property.
 */
export async function drainOutbox(): Promise<void> {
  await post('/outbox/drain');
}
