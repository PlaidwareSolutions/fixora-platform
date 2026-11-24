import type { CommandOutcome } from '@fixora/api-client';
import type { SessionStatus } from '@fixora/auth-client';

/**
 * The invitation acceptance link (Invitation acceptance D1 to D6). The one-time secret rides in the
 * URL fragment, so no server (ours, a proxy, a log) ever sees it. It is read once, removed from the
 * address bar at once, and held only in component memory: never in storage, never in a query
 * string, never in history state, never in a report. Everything here is pure.
 */

/** The path the invitation link opens; the secret follows in the fragment (`#token=...`). */
export const ACCEPT_PATH = '/organization-invitations/accept';

/** The secret's grammar: 43 characters of base64url (32 random bytes). */
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

export type LinkReading =
  /** No fragment: the page was opened without a link (or after a reload that dropped the secret). */
  | { readonly kind: 'absent' }
  /** A fragment that is not a secret of the right shape; refused locally, no call is made. */
  | { readonly kind: 'malformed' }
  | { readonly kind: 'token'; readonly token: string };

/** Reads the secret from a location hash (`#token=<43 chars>`); nothing else is ever accepted. */
export function readFragment(hash: string): LinkReading {
  const body = hash.startsWith('#') ? hash.slice(1) : hash;
  if (body === '') return { kind: 'absent' };
  const params = new URLSearchParams(body);
  const values = params.getAll('token');
  const only = values.length === 1 && [...params.keys()].length === 1 ? values[0] : undefined;
  return only !== undefined && TOKEN.test(only)
    ? { kind: 'token', token: only }
    : { kind: 'malformed' };
}

interface LocationLike {
  readonly hash: string;
  readonly pathname: string;
  readonly search: string;
}
interface HistoryLike {
  readonly state: unknown;
  replaceState(data: unknown, unused: string, url: string): void;
}

/**
 * Removes the fragment from the address bar, so the secret is not left in the URL, in a copied
 * address, or in the entry a later Back returns to. The history state is replaced with null on
 * purpose: passing the framework's own state makes Next skip updating its canonical URL, which
 * still holds the fragment and would write it back to the address bar on a later router refresh.
 */
export function clearFragment(location: LocationLike, history: HistoryLike): void {
  if (location.hash !== '') {
    history.replaceState(null, '', `${location.pathname}${location.search}`);
  }
}

/** Reads the link and removes the fragment from the address bar in the same step. */
export function takeLink(location: LocationLike, history: HistoryLike): LinkReading {
  const reading = readFragment(location.hash);
  clearFragment(location, history);
  return reading;
}

/** What the person sees (D3): the whole screen is a function of the link, the session and the answer. */
export type AcceptanceStep =
  | 'no_link'
  | 'malformed_link'
  | 'loading'
  | 'sign_in'
  | 'ready'
  | 'accepting'
  | 'joined'
  | 'not_valid'
  | 'already_member';

export type Settled = 'joined' | 'not_valid' | 'already_member';

export function stepOf(
  link: LinkReading['kind'] | undefined,
  status: SessionStatus,
  accepting: boolean,
  settled: Settled | undefined,
): AcceptanceStep {
  if (link === undefined) return 'loading';
  if (link === 'absent') return 'no_link';
  if (link === 'malformed') return 'malformed_link';
  if (settled !== undefined) return settled;
  if (status === 'restoring') return 'loading';
  if (status === 'signed_in' || status === 'session_expired') {
    return accepting ? 'accepting' : 'ready';
  }
  // signed out, a sign-in under way, or the provider unavailable (the sign-in form says so). While
  // a code is being sent the status is `signing_in`: the form stays mounted, because unmounting it
  // would drop its local "code sent" state and show the email field again instead of the code box
  return 'sign_in';
}

/**
 * The outcome of the call. The single not-valid refusal is the whole answer for a malformed,
 * unknown, used, expired or revoked secret: the screen cannot tell them apart and does not try.
 */
export function settle(outcome: CommandOutcome<unknown>): Settled | 'retry' {
  if (outcome.ok) return 'joined';
  if (outcome.failure.kind === 'api') {
    if (outcome.failure.code === 'IDENTITY_INVITATION_NOT_VALID') return 'not_valid';
    if (outcome.failure.code === 'IDENTITY_ORGANIZATION_ALREADY_MEMBER') return 'already_member';
  }
  return 'retry'; // an outage, an expired session or anything else: the secret is kept for another try
}

/**
 * True when the answer says the signed-in person has no Fixora account yet (`API_ACTOR_NOT_REGISTERED`).
 * The screen then registers them (one idempotent call, no body) and accepts again with the secret
 * still in memory. The server decides everything: a refused registration is shown, never worked around.
 */
export function needsRegistration(outcome: CommandOutcome<unknown>): boolean {
  return !outcome.ok && outcome.state === 'not_registered';
}

/** The secret in the shape of the request body; the only place the token is put on the wire. */
export function acceptBody(token: string): { readonly token: string } {
  return { token };
}
