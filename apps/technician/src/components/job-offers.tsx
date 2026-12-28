'use client';

import {
  type ApiResult,
  type ClientState,
  classifyFailure,
  createCorrelation,
} from '@fixora/api-client';
import Link from 'next/link';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { useServices } from '../lib/app-context';
import { type TechnicianContext, loadTechnicianContext } from '../lib/context';
import {
  closedCopy,
  type OfferInbox,
  type OfferView,
  POLL_INTERVAL_MS,
  loadClosedState,
  hasExpiry,
  loadOffers,
  nextExpiryMs,
  phaseOf,
  remainingText,
  vanished,
} from '../lib/offers';
import { accountRefusalOf, createRounds, isReadRefusal } from '../lib/refusal';
import { ROUTES } from '../lib/routes';
import { type Poller, createPoller } from '../lib/poller';
import { copyFor } from '../lib/status-copy';
import { isExpiredAnswer } from '../lib/use-load';
import { tradeText } from '../lib/visits';
import { StateView } from './state-view';

const WHEN = new Intl.DateTimeFormat('en-US', {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZoneName: 'short',
});
export const when = (iso: string): string => {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? iso : WHEN.format(at);
};

const DAY_AND_CLOCK = new Intl.DateTimeFormat('en-US', {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
});
const CLOCK_AND_ZONE = new Intl.DateTimeFormat('en-US', {
  hour: 'numeric',
  minute: '2-digit',
  timeZoneName: 'short',
});
const zoneName = (at: Date): string | undefined =>
  WHEN.formatToParts(at).find((part) => part.type === 'timeZoneName')?.value;

/** An offered window: its day once when both ends are on it (and no clock change lies between). */
export function windowText(startsAt: string, endsAt: string): string {
  const from = new Date(startsAt);
  const to = new Date(endsAt);
  const oneDay =
    !Number.isNaN(from.getTime()) &&
    !Number.isNaN(to.getTime()) &&
    from.toDateString() === to.toDateString() &&
    zoneName(from) === zoneName(to);
  return oneDay
    ? `${DAY_AND_CLOCK.format(from)} to ${CLOCK_AND_ZONE.format(to)}`
    : `${when(startsAt)} to ${when(endsAt)}`;
}

/** A technician status banner: the server's status, in TECH-001's words, never a computed verdict. */
function StatusNotice({ context }: { readonly context: TechnicianContext | undefined }) {
  if (context?.kind !== 'profiles') return null;
  const notActive = context.profiles.filter((p) => p.technician.status !== 'ACTIVE');
  if (notActive.length === 0) return null;
  return (
    <>
      {notActive.map(({ technician, contractorName }) => {
        const copy = copyFor(technician.status);
        return (
          <p className="notice" key={technician.id} data-testid="status-notice">
            {contractorName ?? 'Your company'}: profile status {copy.heading} (
            <code>{technician.status}</code>). {copy.meaning}
          </p>
        );
      })}
    </>
  );
}

/** One offer row. Area level only; only an open row links to the detail where accept and decline live (FIX-TECH-003). */
export function OfferCard({
  offer,
  nowMs,
  closedState,
  openHref,
}: {
  readonly offer: OfferView;
  readonly nowMs: number;
  /** Where an OPEN row leads (the TECH-003 detail); a closed or expired row never links. */
  readonly openHref?: string;
  /** The server's closed state for a row that left the list; `''` when it could not be read. */
  readonly closedState?: string;
}) {
  const phase = closedState === undefined ? phaseOf(offer, nowMs) : 'closed';
  // alone on the offer page the card is the first heading under the page's own
  const Heading = openHref === undefined && closedState === undefined ? 'h2' : 'h3';
  const left = phase === 'open' ? remainingText(offer.expiresAt, nowMs) : '';
  return (
    <article
      className="profile offer job-card"
      data-phase={phase}
      aria-labelledby={`offer-${offer.id}`}
    >
      <Heading id={`offer-${offer.id}`}>{tradeText(offer.tradeCode)}</Heading>
      <p className="job-status">
        {phase === 'open' ? 'New request ' : null}
        <span className="badge" data-testid="offer-phase">
          {phase === 'open' ? 'Open' : phase === 'expired' ? 'Expired' : 'No longer open'}
        </span>
      </p>
      <dl className="facts">
        {offer.windows.length > 0 ? (
          <div className="fact" data-icon="calendar">
            <dt>Homeowner is available</dt>
            <dd>
              <ul className="plain">
                {offer.windows.map((w) => (
                  <li key={`${w.startsAt}|${w.endsAt}`} data-testid="offer-window">
                    {windowText(w.startsAt, w.endsAt)}
                  </li>
                ))}
              </ul>
            </dd>
          </div>
        ) : null}
        <div className="fact" data-icon="pin">
          <dt>Area</dt>
          <dd>
            {offer.postalCode === null ? null : 'ZIP '}
            <span data-testid="offer-area">{offer.postalCode ?? 'Area not stated'}</span>
          </dd>
        </div>
        {hasExpiry(offer.expiresAt) ? (
          <div className="fact" data-icon="clock">
            <dt>{phase === 'open' ? 'Open until' : 'Was open until'}</dt>
            <dd>
              <time dateTime={offer.expiresAt} data-testid="offer-expiry">
                {when(offer.expiresAt)}
              </time>
              {left === '' ? null : <span data-testid="offer-remaining"> ({left})</span>}
            </dd>
          </div>
        ) : phase === 'open' ? (
          <div className="fact" data-icon="clock">
            <dt>Open until</dt>
            <dd data-testid="offer-expiry-unknown">Expiry unknown</dd>
          </div>
        ) : null}
      </dl>
      {phase === 'open' && openHref !== undefined ? (
        <p className="card-link">
          <Link href={openHref} data-testid="open-offer">
            <span className="hidden-words">Open this offer</span>
          </Link>
        </p>
      ) : null}
      {phase === 'expired' && closedState === undefined ? (
        <p className="notice" data-testid="offer-note">
          This offer has expired. It cannot be acted on.
        </p>
      ) : null}
      {closedState !== undefined ? (
        <p className="notice" data-testid="offer-note">
          {closedCopy(closedState)}
        </p>
      ) : null}
    </article>
  );
}

interface Gone {
  readonly offer: OfferView;
  /** The server's state for it; `''` until read or when unreadable. */
  readonly state: string;
}

type Phase =
  | { readonly phase: 'loading' }
  | { readonly phase: 'error'; readonly state: ClientState; readonly reference: string }
  | {
      readonly phase: 'ready';
      readonly inbox: OfferInbox;
      readonly context: TechnicianContext | undefined;
    };

/** What one poll brings back: the list answer, the technician context that explains a refusal, and the id to log under. */
interface Polled {
  readonly answer: ApiResult<OfferInbox>;
  readonly correlationId: string;
  readonly round: number;
  /** The server refused the list, though the read that explains the refusal failed. */
  readonly refused?: boolean;
}

const CLOCK = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });

/** When the screen last had a good answer, the refresh, and a visible notice when the latest poll failed. */
function Freshness({
  updatedAt,
  failedAt,
  refresh,
}: {
  readonly refresh: ReactNode;
  readonly updatedAt: number;
  readonly failedAt: number | null;
}) {
  return (
    <div className="freshness">
      <p data-testid="last-updated">Last updated {CLOCK.format(updatedAt)}</p>
      {refresh}
      {failedAt === null ? null : (
        <p className="notice" role="status" data-testid="refresh-failed">
          Could not refresh at {CLOCK.format(failedAt)}. Showing the last answer.
        </p>
      )}
    </div>
  );
}

/** The job-offer inbox: polls the server, shows what it says (plan D1 to D5). */
export function JobOffersScreen() {
  const { api, session, reporter } = useServices();
  const [view, setView] = useState<Phase>({ phase: 'loading' });
  const [gone, setGone] = useState<readonly Gone[]>([]);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [refreshing, setRefreshing] = useState(false);
  const [updatedAt, setUpdatedAt] = useState(() => Date.now());
  const [failedAt, setFailedAt] = useState<number | null>(null);
  const shown = useRef<readonly OfferView[]>([]);
  const contextRef = useRef<TechnicianContext | undefined>(undefined);
  const pollerRef = useRef<Poller | undefined>(undefined);

  const refresh = useCallback(() => {
    void pollerRef.current?.refresh();
  }, []);

  // first load, polling while visible, refetch when the page becomes visible again
  useEffect(() => {
    const rounds = createRounds();
    const load = async (): Promise<Polled> => {
      const { correlationId } = createCorrelation();
      const round = rounds.begin();
      const answer = await session.withRenewal(
        () => loadOffers(api, correlationId),
        isExpiredAnswer,
      );
      if (answer.ok) {
        // the technician status explains a refusal or an empty inbox; read on the first answer and
        // whenever the list is refused (later polls reuse it)
        const refused = answer.data.kind === 'refused';
        if (contextRef.current === undefined || refused) {
          const ctx = await loadTechnicianContext(api, correlationId);
          if (ctx.ok) contextRef.current = ctx.data;
          // a refusal we cannot explain is not "no technician profile": the self read failed, so
          // the whole answer is a failure (an outage, a timeout or an expired session)
          else if (
            (refused && contextRef.current === undefined) ||
            accountRefusalOf(ctx) !== undefined
          )
            return { answer: ctx, correlationId, round, refused: true };
        }
      }
      return { answer, correlationId, round };
    };
    /** A refused list takes every offer shown off the page, the ones that had closed included. */
    const forget = (): void => {
      shown.current = [];
      setGone([]);
    };
    const apply = ({ answer, correlationId, round, refused = false }: Polled): void => {
      // the account was refused after this was asked: what it says of the offers is not shown
      if (rounds.isRefused(round)) return;
      const at = Date.now();
      setNowMs(at);
      if (!answer.ok) {
        const state = classifyFailure(answer.failure);
        const taken = refused || isReadRefusal(state);
        if (taken) forget();
        reporter.report({
          kind: 'error',
          name: 'load_failed',
          route: '/offers',
          state,
          correlationId,
        });
        // an earlier good answer stays on screen under a failed poll, with a notice; a first failure
        // is a screen, and so is a refusal whose reason could not be read
        setFailedAt(at);
        setView((current) =>
          current.phase === 'ready' && !taken
            ? current
            : { phase: 'error', state, reference: answer.failure.correlationId },
        );
        return;
      }
      const inbox = answer.data;
      if (inbox.kind === 'refused') forget();
      const fresh = inbox.kind === 'offers' ? inbox.offers : [];
      const left = vanished(shown.current, fresh);
      shown.current = fresh;
      setFailedAt(null);
      setUpdatedAt(at);
      setView({ phase: 'ready', inbox, context: contextRef.current });
      if (left.length > 0) {
        setGone((previous) => [
          ...left
            .filter((o) => !previous.some((p) => p.offer.id === o.id))
            .map((offer) => ({ offer, state: '' })),
          ...previous,
        ]);
        for (const offer of left) {
          void loadClosedState(api, offer.id, correlationId).then((closed) => {
            if (!pollerRef.current?.isLive()) return;
            if (closed.kind === 'account_refused') {
              rounds.refuse();
              forget();
              setView({ phase: 'error', state: closed.state, reference: closed.reference });
              return;
            }
            setGone((previous) =>
              closed.kind === 'refused'
                ? previous.filter((p) => p.offer.id !== offer.id)
                : previous.map((p) =>
                    p.offer.id === offer.id && closed.kind === 'state'
                      ? { ...p, state: closed.state }
                      : p,
                  ),
            );
          });
        }
      }
    };
    const poller = createPoller({
      intervalMs: POLL_INTERVAL_MS,
      isVisible: () => document.visibilityState === 'visible',
      load,
      apply,
      onBusy: setRefreshing,
    });
    pollerRef.current = poller;
    poller.start();
    const onVisible = () => {
      if (document.visibilityState === 'visible') void poller.refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      poller.stop();
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [api, session, reporter]);

  // the countdown ticks on the device clock (display only); an open row reaching its instant asks the server again
  useEffect(() => {
    const tick = setInterval(() => {
      setNowMs(Date.now());
    }, 15_000);
    return () => {
      clearInterval(tick);
    };
  }, []);
  const offers = useMemo(
    () => (view.phase === 'ready' && view.inbox.kind === 'offers' ? view.inbox.offers : []),
    [view],
  );
  // from the device clock: an instant already past never holds the timer back from a later one
  const due = nextExpiryMs(offers, nowMs);
  useEffect(() => {
    if (due === undefined) return undefined;
    const wait = Math.max(0, due - Date.now()) + 1000;
    const timer = setTimeout(() => {
      setNowMs(Date.now());
      refresh();
    }, wait);
    return () => {
      clearTimeout(timer);
    };
  }, [due, refresh]);

  const viewed = view.phase === 'ready';
  useEffect(() => {
    if (viewed) reporter.report({ kind: 'funnel', name: 'job_offers_viewed', route: '/offers' });
  }, [viewed, reporter]);

  if (view.phase === 'loading') return <StateView state="loading" />;
  if (view.phase === 'error') {
    return (
      <StateView state={view.state} reference={view.reference} onRetry={refresh} alwaysRetry />
    );
  }
  const { inbox, context } = view;
  const refreshButton = (
    <button type="button" className="quiet" onClick={refresh} disabled={refreshing}>
      {refreshing ? 'Refreshing' : 'Refresh'}
    </button>
  );

  if (inbox.kind === 'refused') {
    if (context?.kind === 'profiles') {
      return (
        <>
          <section
            className="state"
            data-state="offers_blocked"
            data-icon="lock"
            role="status"
            aria-labelledby="blocked"
          >
            <h2 id="blocked">Offers are not available to you right now</h2>
            <p>
              The server is not showing offers for your account. No one should travel for an offer
              from here.
            </p>
            <StatusNotice context={context} />
            {context.profiles.every((p) => p.technician.status === 'ACTIVE') ? (
              <p className="notice">
                Your profile status is Active, so the reason is not available in this app yet.
                Contact your company or Fixora.
              </p>
            ) : null}
          </section>
          <p>
            <Link href={ROUTES.credentials} data-testid="offers-to-credentials">
              Check your credentials
            </Link>
          </p>
          <Freshness updatedAt={updatedAt} failedAt={failedAt} refresh={refreshButton} />
        </>
      );
    }
    return (
      <section
        className="state"
        data-state="no_technician_profile"
        data-icon="account"
        aria-labelledby="no-profile"
      >
        <h2 id="no-profile">No technician profile</h2>
        <p>
          You are signed in, but there is no technician profile for your account, so there are no
          offers. If your company invited you, ask them to check the invitation.
        </p>
      </section>
    );
  }

  return (
    <>
      <StatusNotice context={context} />
      <Freshness updatedAt={updatedAt} failedAt={failedAt} refresh={refreshButton} />
      {offers.length === 0 ? (
        <section
          className="state"
          data-state="empty"
          data-icon="inbox"
          role="status"
          aria-labelledby="empty"
        >
          <h2 id="empty">No offers right now</h2>
          <p>
            You have no open job offers. This is normal while matching is not switched on or no job
            fits you. Check back later.
          </p>
        </section>
      ) : (
        <section aria-labelledby="open-offers">
          <h2 id="open-offers">Open offers ({offers.length})</h2>
          <ul className="grid wide-cards" data-testid="offer-list">
            {offers.map((offer) => (
              <li key={offer.id}>
                <OfferCard offer={offer} nowMs={nowMs} openHref={`${ROUTES.offers}/${offer.id}`} />
              </li>
            ))}
          </ul>
        </section>
      )}
      {gone.length > 0 ? (
        <section aria-labelledby="gone-offers">
          <h2 id="gone-offers">No longer open</h2>
          <ul className="grid wide-cards" data-testid="gone-list">
            {gone.map(({ offer, state }) => (
              <li key={offer.id}>
                <OfferCard offer={offer} nowMs={nowMs} closedState={state} />
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <p className="footnote" data-testid="pull-note">
        Offers appear here while this page is open and it checks again every{' '}
        {String(POLL_INTERVAL_MS / 1000)} seconds. Fixora does not send offer notifications yet.
      </p>
    </>
  );
}
