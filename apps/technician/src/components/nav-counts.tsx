'use client';

import { createCorrelation } from '@fixora/api-client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useSyncExternalStore } from 'react';

import { useServices } from '../lib/app-context';
import { onLineChange } from '../lib/connectivity';
import { NO_COUNTS, countView, navCounts } from '../lib/nav-counts';
import { loadUnreadCount } from '../lib/notifications';
import { loadOffers, openCount } from '../lib/offers';
import { createPoller } from '../lib/poller';
import { ROUTES } from '../lib/routes';

/** How often the numbers are asked for again while the page is visible. Not a policy value. */
export const COUNTS_INTERVAL_MS = 60_000;

/** Reads the menu's numbers while a person is signed in. Draws nothing. */
export function NavCountsReader() {
  const { api } = useServices();
  const path = usePathname();
  const here = useRef(path);
  useEffect(() => {
    here.current = path;
  }, [path]);
  useEffect(() => {
    /** The server refused this person the offers: asking every minute would only be refused again. */
    let refused = false;
    const poller = createPoller({
      intervalMs: COUNTS_INTERVAL_MS,
      isVisible: () => document.visibilityState === 'visible',
      load: async () => {
        const { correlationId } = createCorrelation();
        // the offers page reads the same list itself and hands its number over
        const own = here.current === ROUTES.offers;
        // a number from that page since then means this person may read them now
        const stillRefused = refused && navCounts.get().offers === undefined;
        const [unread, inbox] = await Promise.all([
          loadUnreadCount(api, correlationId),
          own || stillRefused ? undefined : loadOffers(api, correlationId),
        ]);
        return { unread, inbox };
      },
      apply: ({ unread, inbox }) => {
        navCounts.set({ unread });
        if (inbox === undefined) return;
        refused = inbox.ok && inbox.data.kind === 'refused';
        navCounts.set({ offers: inbox.ok ? openCount(inbox.data, Date.now()) : undefined });
      },
    });
    const again = (): void => {
      if (document.visibilityState === 'visible') void poller.refresh();
    };
    poller.start();
    const stopAsking = navCounts.onAsk(again);
    document.addEventListener('visibilitychange', again);
    const stopLine = onLineChange(again);
    return () => {
      poller.stop();
      stopAsking();
      document.removeEventListener('visibilitychange', again);
      stopLine();
      navCounts.clear(); // the numbers were that person's
    };
  }, [api]);
  return null;
}

/** A menu entry with its number: heard as part of the link's own words, drawn as a small badge. */
export function CountedLink({
  href,
  name,
  count,
  one,
  many,
  current,
  testId,
}: {
  readonly href: string;
  readonly name: string;
  readonly count: number | undefined;
  readonly one: string;
  readonly many: string;
  readonly current: boolean;
  readonly testId?: string;
}) {
  const view = countView(count, one, many);
  return (
    <Link
      href={href}
      {...(current ? { 'aria-current': 'page' as const } : {})}
      {...(testId === undefined ? {} : { 'data-testid': testId })}
    >
      <span className="nav-name">{name}</span>
      {view === undefined ? null : (
        <>
          <span className="nav-count" aria-hidden="true">
            {view.shown}
          </span>
          <span className="only-heard"> {view.said}</span>
        </>
      )}
    </Link>
  );
}

export function useNavCounts() {
  return useSyncExternalStore(
    (listener) => navCounts.subscribe(listener),
    () => navCounts.get(),
    () => NO_COUNTS,
  );
}
