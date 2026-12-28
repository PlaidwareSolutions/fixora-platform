import { CONTROL_ORIGIN } from './ports.js';

/**
 * The control client of the E2E API composition (FIX-HO-001 D14, frozen): mint a test principal
 * for a profile and drive the failure states. Loopback only; never part of a deployable.
 */

/** The fixture profiles (`apps/api/src/test-support/e2e-authorizer.ts`); FIX-HO-002/003 may append. */
export type E2eProfile =
  | 'homeowner'
  | 'homeowner-unverified'
  | 'no-permissions'
  | 'registration-denied'
  | 'platform-admin'
  | 'homeowner-two-factor';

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

/** What a test may say about one sign-in (FIX-HO-021): the factor, the verified fact and its age. */
export interface SignInFacts {
  readonly factors?: readonly ('email_code' | 'password' | 'passkey' | 'totp')[];
  readonly emailVerified?: boolean;
  readonly authenticatedMinutesAgo?: number;
}

const factsBody = (facts: SignInFacts | undefined) =>
  facts === undefined
    ? {}
    : {
        ...(facts.factors === undefined ? {} : { factors: facts.factors }),
        ...(facts.emailVerified === undefined ? {} : { email_verified: facts.emailVerified }),
        ...(facts.authenticatedMinutesAgo === undefined
          ? {}
          : { authenticated_minutes_ago: facts.authenticatedMinutesAgo }),
      };

export async function mintPrincipal(
  profile: E2eProfile,
  facts?: SignInFacts,
): Promise<TestPrincipal> {
  const response = await post('/principals', { profile, ...factsBody(facts) });
  const body = (await response.json()) as { token: string; subject: string };
  return { token: body.token, subject: body.subject, profile };
}

/** The provider answers this principal's credential as expired from now on. */
export async function expirePrincipal(principal: TestPrincipal): Promise<void> {
  await post(`/principals/${principal.token}/expire`);
}

/** A new token for the same person (same subject and profile): signing in again after expiry. */
export async function renewPrincipal(
  principal: TestPrincipal,
  facts?: SignInFacts,
): Promise<TestPrincipal> {
  const response = await post(`/principals/${principal.token}/renew`, factsBody(facts));
  const body = (await response.json()) as { token: string; subject: string };
  return { token: body.token, subject: body.subject, profile: principal.profile };
}

/** FIX-HO-021: the principal's sign-in is now `minutes` old (the same token), for the 15-minute rule. */
export async function agePrincipal(principal: TestPrincipal, minutes: number): Promise<void> {
  await post(`/principals/${principal.token}/age`, { minutes });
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

/**
 * Gives the registered user behind a minted `platform-admin` token the platform_admin assignment
 * (FIX-HO-002 D11). The user must exist first (register through the API); answers 404 until then.
 */
export async function grantPlatformAdmin(principal: TestPrincipal): Promise<void> {
  await post(`/principals/${principal.token}/platform-admin`);
}

/**
 * Adds the registered user behind `member` to a household as a plain `member` (FIX-HO-002 D11).
 * Invitations fail closed (`IDENTITY_INVITATIONS_UNAVAILABLE`, OD-ID-002-01 open), so the fixture
 * seeds the membership row from the control server instead of inviting and accepting.
 */
export async function addHouseholdMember(
  householdId: string,
  member: TestPrincipal,
): Promise<void> {
  await post(`/households/${householdId}/members`, { token: member.token });
}

export interface CorrelationRows {
  readonly audit: readonly {
    readonly action: string;
    readonly actor_type: string;
    readonly actor_id: string;
    readonly request_id: string | null;
    readonly correlation_id: string;
  }[];
  readonly outbox: readonly {
    readonly id: string;
    readonly event_type: string;
    readonly correlation_id: string;
    /** The event whose consumer wrote this one; null when the request itself wrote it. */
    readonly causation_id: string | null;
    readonly market_id: string | null;
    readonly published: boolean;
  }[];
}

/** Read-only: the audit and outbox rows one correlation identifier left (FIX-VS-001 AC-02). */
export async function rowsByCorrelation(correlationId: string): Promise<CorrelationRows> {
  const response = await fetch(
    `${CONTROL_ORIGIN}/rows/by-correlation?id=${encodeURIComponent(correlationId)}`,
  );
  if (!response.ok) throw new Error(`control rows answered ${String(response.status)}`);
  return (await response.json()) as CorrelationRows;
}

/**
 * FIX-HO-004: scripts the answer of the Diagnosis safety port for the next submits. `unresolved` is
 * the default (no active policy: the server stores a `review`); `allow`, `review` and `deny` are
 * the policy's outcomes; `unavailable` makes the port fail, so a submit answers the retryable
 * policy-unavailable error and writes nothing.
 */
export async function scriptSafety(
  outcome: 'unresolved' | 'allow' | 'review' | 'deny' | 'unavailable',
): Promise<void> {
  await post('/diagnosis/safety', { outcome });
}

/**
 * G-HO-004-1: from now on every household is asked one more safety question, whose yes is a danger
 * (the set in force has statements only; which questions are asked is OD-W2-04). `caseId` is any case;
 * `null` goes back to the set in force. All other wording stays the server's own.
 */
export async function askSafetyQuestion(caseId: string | null): Promise<void> {
  await post('/diagnosis/safety-question', { case_id: caseId });
}
/** The question of `askSafetyQuestion` (`apps/api/src/test-support/safety-question.ts`). */
export const SAFETY_QUESTION = 'Test question: is the danger there now?';

/**
 * FIX-HO-005: the loopback storage the E2E uploads go to. `expireStorageLinks` ends every link
 * issued so far (the next upload to one is refused with a 403 without CORS headers, as R2 does);
 * `refuseStorage(n)` refuses the next n uploads; `storedObjects` counts what the store holds (sizes
 * only, never a key or a link).
 */
export async function expireStorageLinks(): Promise<void> {
  await post('/storage/expire-links');
}

export async function refuseStorage(count: number): Promise<void> {
  await post('/storage/refuse', { count });
}

export async function storedObjects(): Promise<{
  readonly count: number;
  readonly sizes: readonly number[];
}> {
  const response = await fetch(`${CONTROL_ORIGIN}/storage/objects`);
  if (!response.ok) throw new Error(`control storage answered ${String(response.status)}`);
  return (await response.json()) as { count: number; sizes: number[] };
}

/**
 * FIX-HO-006: one step of the scripted pipeline, made by the real commands as the AI worker (the
 * orchestrator is not switched on anywhere). `processing` starts media processing; `route` sends a
 * held case to a reviewer; `analyse` starts an analysis (needs a scripted `allow`);
 * `analysis-failed` records a failed analysis, which sends the case to a reviewer; `publish` presents
 * the reviewer's result. The reviewer's own steps are public routes with `mintPlatformAdmin()`.
 */
export async function advanceCase(
  caseId: string,
  step: 'processing' | 'route' | 'analyse' | 'analysis-failed' | 'publish',
): Promise<string> {
  const answer = await fetch(`${CONTROL_ORIGIN}/diagnosis/advance`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ case_id: caseId, step }),
  });
  const body = (await answer.json()) as { status?: string; code?: string };
  if (!answer.ok || body.status === undefined) {
    throw new Error(`advance ${step} answered ${String(answer.status)} ${body.code ?? ''}`);
  }
  return body.status;
}

/** FIX-HO-006: the governed waiting age in seconds; `null` restores the open default. */
export async function setMaxWait(seconds: number | null): Promise<void> {
  await post('/diagnosis/max-wait', { seconds });
}
