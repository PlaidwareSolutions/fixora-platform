import type { ApiClient, ApiResult, ClientState } from '@fixora/api-client';

/**
 * The technician's earnings (FIX-TECH-013 plan D-2, D-8 to D-12). One server read per company the
 * person works for (`getMyEarnings`): the jobs the person completed there and the state of every
 * payout of each job, as Commerce records it. **Status only**: the payee is the company, never the
 * technician (FD-11, OD-W6-20 option A), so the server answers no amount and nothing here could show
 * one. This module copies what the screen uses, maps each server state to words and decides what is
 * current; it computes no payout truth (Technician App Specification section 15). Nothing is ever
 * written to the device: the last good answer lives in the screen's memory only (D-12).
 */
export const EARNINGS_OPERATIONS = Object.freeze(['getMyEarnings'] as const);

type Reader = Pick<ApiClient, 'call'>;

export interface EarningsPayoutView {
  readonly status: string;
  readonly statusChangedAt: string;
}

export interface EarningsJobView {
  readonly workOrderId: string;
  readonly completedAt: string;
  readonly payouts: readonly EarningsPayoutView[];
}

export interface EarningsView {
  readonly contractorId: string;
  /** When Fixora read the payouts: the time a stale list is labelled with. */
  readonly asOf: string;
  readonly hasMore: boolean;
  readonly jobs: readonly EarningsJobView[];
}

export async function loadEarnings(
  api: Reader,
  contractorId: string,
  correlationId: string,
): Promise<ApiResult<EarningsView>> {
  const answer = await api.call('getMyEarnings', { params: { contractorId }, correlationId });
  if (!answer.ok) return answer;
  const { data } = answer;
  return {
    ...answer,
    // copied field by field: whatever else an answer carried is never kept or shown
    data: Object.freeze({
      contractorId: data.contractor_id,
      asOf: data.as_of,
      hasMore: data.has_more,
      jobs: Object.freeze(
        data.jobs.map((job) =>
          Object.freeze({
            workOrderId: job.work_order_id,
            completedAt: job.completed_at,
            payouts: Object.freeze(
              job.payouts.map((payout) =>
                Object.freeze({ status: payout.status, statusChangedAt: payout.status_changed_at }),
              ),
            ),
          }),
        ),
      ),
    }),
  };
}

/** The jobs of one month, newest first: the month they were completed in on the reader's own clock. */
export interface EarningsMonth {
  readonly key: string;
  /** "January 2030". */
  readonly name: string;
  readonly jobs: readonly EarningsJobView[];
}

const MONTH = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric' });

/**
 * The finished jobs as a history: newest first whatever order they came in, under the month each was
 * completed in. A date that does not parse goes to the end under its own words, never away.
 */
export function historyOf(jobs: readonly EarningsJobView[]): readonly EarningsMonth[] {
  const at = (job: EarningsJobView): number => {
    const time = Date.parse(job.completedAt);
    return Number.isNaN(time) ? Number.NEGATIVE_INFINITY : time;
  };
  const months: { key: string; name: string; jobs: EarningsJobView[] }[] = [];
  for (const job of [...jobs].sort((a, b) => (at(b) > at(a) ? 1 : at(b) < at(a) ? -1 : 0))) {
    const time = at(job);
    const name = Number.isFinite(time) ? MONTH.format(new Date(time)) : 'Date unavailable';
    const open = months.at(-1);
    if (open?.name === name) open.jobs.push(job);
    else months.push({ key: name, name, jobs: [job] });
  }
  return months;
}

export interface PayoutStatusCopy {
  readonly words: string;
  readonly tone: 'ready' | 'progress' | 'blocked';
}

/**
 * The words for each payout state Commerce records (plan D-10). The payee is the company, so the
 * words say "your company"; no time is promised (OD-W6-07 A: a person releases each payout).
 */
export const PAYOUT_STATUS_COPY: Readonly<Record<string, PayoutStatusCopy>> = Object.freeze({
  NOT_ELIGIBLE: { words: 'Not ready for payout yet', tone: 'progress' },
  ELIGIBLE: { words: 'Waiting for Fixora to release it', tone: 'progress' },
  HOLD: { words: 'Waiting for Fixora to release it', tone: 'progress' },
  RELEASE_PENDING: { words: 'Being sent to your company', tone: 'progress' },
  RELEASED: { words: 'Sent to your company', tone: 'ready' },
  PAID: { words: 'Paid to your company', tone: 'ready' },
  FAILED: { words: 'The payout did not go through. Ask your company', tone: 'blocked' },
});

/** The words of a state; an unknown state is "Status not known", shown with its code. */
export function payoutStatusCopy(status: string): PayoutStatusCopy & { readonly known: boolean } {
  const copy = Object.prototype.hasOwnProperty.call(PAYOUT_STATUS_COPY, status)
    ? PAYOUT_STATUS_COPY[status]
    : undefined;
  return copy === undefined
    ? { words: 'Status not known', tone: 'progress', known: false }
    : { ...copy, known: true };
}

/** The latest read of one company's earnings, as the screen holds it. */
export type EarningsRead =
  | { readonly phase: 'loading' }
  | { readonly phase: 'success'; readonly view: EarningsView }
  | {
      readonly phase: 'error';
      readonly state: ClientState;
      readonly correlationId: string | undefined;
    };

/** Why a list on screen is not current. */
export type StaleReason = 'offline' | 'read_failed' | 'checking';

export type EarningsDisplay =
  | { readonly kind: 'loading' }
  | { readonly kind: 'current'; readonly view: EarningsView }
  | { readonly kind: 'stale'; readonly view: EarningsView; readonly reason: StaleReason }
  | {
      readonly kind: 'error';
      readonly state: ClientState;
      readonly correlationId: string | undefined;
    };

/**
 * A failed read that is a refusal, not a failure to answer: the server no longer says the person may
 * see the list (review nit 4: the one set both `earningsDisplay` and the panel's kept list use).
 */
export function isEarningsRefusal(state: ClientState): boolean {
  return (
    state === 'forbidden' ||
    state === 'not_found' ||
    state === 'session_expired' ||
    state === 'account_restricted'
  );
}

/**
 * What the screen shows (plan D-11): the latest answer when it succeeded and the device says it is
 * online; otherwise the last good answer, if there is one, marked stale with the reason, never as
 * current; with none, the latest read's own state. A refusal (`isEarningsRefusal`) never shows an earlier list: the server no longer says the person may see it.
 */
export function earningsDisplay(input: {
  readonly latest: EarningsRead;
  readonly lastGood: EarningsView | undefined;
  readonly online: boolean;
}): EarningsDisplay {
  const { latest, lastGood, online } = input;
  if (latest.phase === 'error') {
    if (lastGood !== undefined && !isEarningsRefusal(latest.state)) {
      return { kind: 'stale', view: lastGood, reason: online ? 'read_failed' : 'offline' };
    }
    return { kind: 'error', state: latest.state, correlationId: latest.correlationId };
  }
  if (latest.phase === 'loading') {
    if (lastGood === undefined) return { kind: 'loading' };
    return { kind: 'stale', view: lastGood, reason: online ? 'checking' : 'offline' };
  }
  if (!online) return { kind: 'stale', view: latest.view, reason: 'offline' };
  return { kind: 'current', view: latest.view };
}

/**
 * Re-read on reconnect (plan D-11; Client Experience Standard section 20: "reconnect requires
 * fetching authoritative state"). The browser's `online` event calls `onOnline`, its `offline` event
 * `onOffline`. **A read only**: the earnings screen sends nothing, so this listener can never send
 * (the source scan holds it). Returns the stop function.
 */
export function watchConnectivity(
  target: Pick<Window, 'addEventListener' | 'removeEventListener'> | undefined,
  handlers: { readonly onOnline: () => void; readonly onOffline: () => void },
): () => void {
  const online = (): void => {
    handlers.onOnline();
  };
  const offline = (): void => {
    handlers.onOffline();
  };
  target?.addEventListener('online', online);
  target?.addEventListener('offline', offline);
  return () => {
    target?.removeEventListener('online', online);
    target?.removeEventListener('offline', offline);
  };
}
