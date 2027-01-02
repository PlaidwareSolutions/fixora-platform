import {
  type ApiClient,
  type ApiResult,
  type ClientState,
  type TechnicianOfferResponse,
  classifyFailure,
} from '@fixora/api-client';

import { accountRefusalOf, isReadRefusal } from './refusal';

/**
 * The job-offer inbox derivation (FIX-TECH-002). Everything shown is what the server's offer
 * queries returned; this module formats it and decides nothing about eligibility, price or access.
 * Operations used: the two reads below (accept and decline belong to FIX-TECH-003).
 */
export const OFFER_OPERATIONS = Object.freeze(['listMyJobOffers', 'getJobOffer'] as const);

/** How often the open page asks the server again. A refresh cadence, not a policy value (plan D1). */
export const POLL_INTERVAL_MS = 30_000;

type Reader = Pick<ApiClient, 'call'>;

/** The only fields of an offer the screen reads (area level, OD-W4-09). Nothing else is copied. */
export interface OfferView {
  readonly id: string;
  readonly state: string;
  readonly expiresAt: string | null;
  readonly tradeCode: string;
  readonly postalCode: string | null;
  readonly windows: readonly { readonly startsAt: string; readonly endsAt: string }[];
}

export function toView(offer: TechnicianOfferResponse): OfferView {
  return Object.freeze({
    id: offer.id,
    state: offer.state,
    expiresAt: offer.expires_at,
    tradeCode: offer.trade_code,
    postalCode: offer.postal_code,
    windows: Object.freeze(
      offer.availability_windows.map((w) =>
        Object.freeze({ startsAt: w.starts_at, endsAt: w.ends_at }),
      ),
    ),
  });
}

export type OfferPhase = 'open' | 'expired' | 'closed';

/**
 * Whether a row is open, expired or closed. `open` needs the server's state to be `OFFERED`; the
 * device clock can only move an open row to `expired` (display, plan D2), never the other way.
 */
export function phaseOf(offer: OfferView, nowMs: number): OfferPhase {
  if (offer.state !== 'OFFERED') return offer.state === 'EXPIRED' ? 'expired' : 'closed';
  if (offer.expiresAt === null) return 'open';
  const at = Date.parse(offer.expiresAt);
  if (Number.isNaN(at)) return 'open';
  return at <= nowMs ? 'expired' : 'open';
}

/** Whether the server gave a usable expiry instant (a null or unparseable one is "expiry unknown"). */
export function hasExpiry(expiresAt: string | null): expiresAt is string {
  return expiresAt !== null && !Number.isNaN(Date.parse(expiresAt));
}

/** "1 h 52 min left", "under a minute left"; empty when there is nothing to count down. */
export function remainingText(expiresAt: string | null, nowMs: number): string {
  if (expiresAt === null) return '';
  const ms = Date.parse(expiresAt) - nowMs;
  if (Number.isNaN(ms) || ms <= 0) return '';
  const minutes = Math.ceil(ms / 60_000);
  if (ms < 60_000) return 'under a minute left';
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h > 0 ? `${String(h)} h ${String(m)} min left` : `${String(m)} min left`;
}

/** The soonest `expires_at` among open rows after `nowMs`, to schedule an expiry refetch. */
export function nextExpiryMs(offers: readonly OfferView[], nowMs: number): number | undefined {
  let next: number | undefined;
  for (const offer of offers) {
    if (offer.state !== 'OFFERED' || offer.expiresAt === null) continue;
    const at = Date.parse(offer.expiresAt);
    if (!Number.isNaN(at) && at > nowMs && (next === undefined || at < next)) next = at;
  }
  return next;
}

export type OfferInbox =
  | { readonly kind: 'offers'; readonly offers: readonly OfferView[] }
  /** The server refused the list: not a technician here, or not allowed offers. */
  | { readonly kind: 'refused' };

/** One poll: the server's list. A 403 is a refusal state; every other failure stays a failure. */
export async function loadOffers(
  api: Reader,
  correlationId: string,
): Promise<ApiResult<OfferInbox>> {
  const answer = await api.call('listMyJobOffers', { correlationId });
  if (answer.ok) {
    return { ...answer, data: { kind: 'offers', offers: answer.data.offers.map(toView) } };
  }
  if (classifyFailure(answer.failure) === 'forbidden') {
    return { ok: true, status: 200, replayed: false, correlationId, data: { kind: 'refused' } };
  }
  return answer;
}

/** Fixed copy of the closed offer states the server can report for an offer that left the list. */
export const CLOSED_COPY: Readonly<Record<string, string>> = Object.freeze({
  EXPIRED: 'Expired. The time to respond ran out.',
  WITHDRAWN: 'Withdrawn. Fixora took this offer back.',
  ACCEPTED: 'Accepted. This offer is no longer open to you.',
  DECLINED: 'Declined.',
});
export const CLOSED_FALLBACK = 'No longer open.';

/** The copy of a server state word; a word that is not an own key (e.g. "__proto__") gets the fallback. */
export function closedCopy(state: string): string {
  return Object.hasOwn(CLOSED_COPY, state)
    ? (CLOSED_COPY[state] ?? CLOSED_FALLBACK)
    : CLOSED_FALLBACK;
}

export type ClosedState =
  | { readonly kind: 'state'; readonly state: string }
  | { readonly kind: 'unreadable' }
  /** The server does not show the offer to the person any more. */
  | { readonly kind: 'refused' }
  /** The account is refused: no offer is shown any more, not this one only. */
  | { readonly kind: 'account_refused'; readonly state: ClientState; readonly reference: string };

/** The closed state of an offer that was on screen and left the list, from `getJobOffer`. */
export async function loadClosedState(
  api: Reader,
  offerId: string,
  correlationId: string,
): Promise<ClosedState> {
  const answer = await api.call('getJobOffer', { params: { offerId }, correlationId });
  if (answer.ok) return { kind: 'state', state: answer.data.state };
  const refusal = accountRefusalOf(answer);
  if (refusal !== undefined) return { kind: 'account_refused', ...refusal };
  return { kind: isReadRefusal(classifyFailure(answer.failure)) ? 'refused' : 'unreadable' };
}

/** Ids on screen before and not in the fresh answer: they left the list. */
export function vanished(
  before: readonly OfferView[],
  fresh: readonly OfferView[],
): readonly OfferView[] {
  const still = new Set(fresh.map((o) => o.id));
  return before.filter((o) => o.state === 'OFFERED' && !still.has(o.id));
}
