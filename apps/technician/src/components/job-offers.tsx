'use client';

import { type ClientState, classifyFailure, createCorrelation } from '@fixora/api-client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { useServices } from '../lib/app-context';
import { type TechnicianContext, loadTechnicianContext } from '../lib/context';
import {
  CLOSED_COPY,
  CLOSED_FALLBACK,
  type OfferInbox,
  type OfferView,
  POLL_INTERVAL_MS,
  loadClosedState,
  loadOffers,
  nextExpiryMs,
  phaseOf,
  remainingText,
  vanished,
} from '../lib/offers';
import { copyFor } from '../lib/status-copy';
import { isExpiredAnswer } from '../lib/use-load';
import { StateView } from './state-view';

const WHEN = new Intl.DateTimeFormat('en-US', {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZoneName: 'short',
});
const when = (iso: string): string => {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? iso : WHEN.format(at);
};
/** "ELECTRICAL_GENERAL" reads "Electrical general": the server's trade code, humanised, never reinterpreted. */
const tradeText = (code: string): string => {
  const text = code.replace(/[_-]+/g, ' ').toLowerCase();
  return text.charAt(0).toUpperCase() + text.slice(1);
};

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

/** One offer row. Area level only; an expired or closed row has no action (accept is FIX-TECH-003). */
export function OfferCard({
  offer,
  nowMs,
  closedState,
}: {
  readonly offer: OfferView;
  readonly nowMs: number;
  /** The server's closed state for a row that left the list; `''` when it could not be read. */
  readonly closedState?: string;
}) {
  const phase = closedState === undefined ? phaseOf(offer, nowMs) : 'closed';
  const left = phase === 'open' ? remainingText(offer.expiresAt, nowMs) : '';
  return (
    <article className="profile offer" data-phase={phase} aria-labelledby={`offer-${offer.id}`}>
      <h3 id={`offer-${offer.id}`}>{tradeText(offer.tradeCode)}</h3>
      <dl>
        <dt>Area</dt>
        <dd data-testid="offer-area">{offer.postalCode ?? 'Area not stated'}</dd>
        <dt>Status</dt>
        <dd>
          <span className="badge" data-testid="offer-phase">
            {phase === 'open' ? 'Open' : phase === 'expired' ? 'Expired' : 'No longer open'}
          </span>
        </dd>
        {offer.expiresAt !== null ? (
          <>
            <dt>{phase === 'open' ? 'Open until' : 'Was open until'}</dt>
            <dd>
              <time dateTime={offer.expiresAt} data-testid="offer-expiry">
                {when(offer.expiresAt)}
              </time>
              {left === '' ? null : <span data-testid="offer-remaining"> ({left})</span>}
            </dd>
          </>
        ) : null}
        {offer.windows.length > 0 ? (
          <>
            <dt>Homeowner is available</dt>
            <dd>
              <ul className="plain">
                {offer.windows.map((w) => (
                  <li key={`${w.startsAt}|${w.endsAt}`} data-testid="offer-window">
                    {when(w.startsAt)} to {when(w.endsAt)}
                  </li>
                ))}
              </ul>
            </dd>
          </>
        ) : null}
      </dl>
      {phase === 'expired' && closedState === undefined ? (
        <p className="notice" data-testid="offer-note">
          This offer has expired. It cannot be acted on.
        </p>
      ) : null}
      {closedState !== undefined ? (
        <p className="notice" data-testid="offer-note">
          {CLOSED_COPY[closedState] ?? CLOSED_FALLBACK}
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

/** The job-offer inbox: polls the server, shows what it says (plan D1 to D5). */
export function JobOffersScreen() {
  const { api, session, reporter } = useServices();
  const [view, setView] = useState<Phase>({ phase: 'loading' });
  const [gone, setGone] = useState<readonly Gone[]>([]);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [refreshing, setRefreshing] = useState(false);
  const shown = useRef<readonly OfferView[]>([]);
  const live = useRef(true);
  const inFlight = useRef(false);
  const contextRef = useRef<TechnicianContext | undefined>(undefined);

  const isLive = (): boolean => live.current;
  const refresh = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setRefreshing(true);
    const { correlationId } = createCorrelation();
    try {
      const answer = await session.withRenewal(
        () => loadOffers(api, correlationId),
        isExpiredAnswer,
      );
      if (!isLive()) return;
      setNowMs(Date.now());
      if (!answer.ok) {
        const state = classifyFailure(answer.failure);
        reporter.report({
          kind: 'error',
          name: 'load_failed',
          route: '/offers',
          state,
          correlationId,
        });
        // an earlier good answer stays on screen under a failed poll; only a first failure is a screen
        setView((current) =>
          current.phase === 'ready'
            ? current
            : { phase: 'error', state, reference: answer.failure.correlationId },
        );
        return;
      }
      const inbox = answer.data;
      const fresh = inbox.kind === 'offers' ? inbox.offers : [];
      const left = vanished(shown.current, fresh);
      shown.current = fresh;
      // the technician status explains a refusal or an empty inbox; a failed read hides nothing
      // (read on the first answer and whenever the list is refused; later polls reuse it)
      if (contextRef.current === undefined || inbox.kind === 'refused') {
        const ctx = await loadTechnicianContext(api, correlationId);
        if (ctx.ok) contextRef.current = ctx.data;
      }
      const context = contextRef.current;
      if (!isLive()) return;
      setView({ phase: 'ready', inbox, context });
      if (left.length > 0) {
        setGone((previous) => [
          ...left
            .filter((o) => !previous.some((p) => p.offer.id === o.id))
            .map((offer) => ({ offer, state: '' })),
          ...previous,
        ]);
        for (const offer of left) {
          void loadClosedState(api, offer.id, correlationId).then((state) => {
            if (!live.current) return;
            setGone((previous) =>
              previous.map((p) => (p.offer.id === offer.id ? { ...p, state: state ?? '' } : p)),
            );
          });
        }
      }
    } finally {
      inFlight.current = false;
      if (live.current) setRefreshing(false);
    }
  }, [api, session, reporter]);

  // first load, polling while visible, refetch when the page becomes visible again
  useEffect(() => {
    live.current = true;
    void refresh();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void refresh();
    }, POLL_INTERVAL_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      live.current = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [refresh]);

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
  const due = nextExpiryMs(offers, 0);
  useEffect(() => {
    if (due === undefined) return undefined;
    const wait = Math.max(0, due - Date.now()) + 1000;
    const timer = setTimeout(() => {
      setNowMs(Date.now());
      void refresh();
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
      <StateView
        state={view.state}
        reference={view.reference}
        onRetry={() => void refresh()}
        alwaysRetry
      />
    );
  }
  const { inbox, context } = view;
  const refreshButton = (
    <button type="button" onClick={() => void refresh()} disabled={refreshing}>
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
          {refreshButton}
        </>
      );
    }
    return (
      <section className="state" data-state="no_technician_profile" aria-labelledby="no-profile">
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
      <p className="notice" data-testid="pull-note">
        Offers appear here while this page is open and it checks again every{' '}
        {String(POLL_INTERVAL_MS / 1000)} seconds. Fixora does not send offer notifications yet.
      </p>
      <p>{refreshButton}</p>
      {offers.length === 0 ? (
        <section className="state" data-state="empty" role="status" aria-labelledby="empty">
          <h2 id="empty">No offers right now</h2>
          <p>
            You have no open job offers. This is normal while matching is not switched on or no job
            fits you. Check back later.
          </p>
        </section>
      ) : (
        <section aria-labelledby="open-offers">
          <h2 id="open-offers">Open offers ({offers.length})</h2>
          <ul className="plain" data-testid="offer-list">
            {offers.map((offer) => (
              <li key={offer.id}>
                <OfferCard offer={offer} nowMs={nowMs} />
              </li>
            ))}
          </ul>
        </section>
      )}
      {gone.length > 0 ? (
        <section aria-labelledby="gone-offers">
          <h2 id="gone-offers">No longer open</h2>
          <ul className="plain" data-testid="gone-list">
            {gone.map(({ offer, state }) => (
              <li key={offer.id}>
                <OfferCard offer={offer} nowMs={nowMs} closedState={state} />
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}
