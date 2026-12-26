'use client';

import { createCorrelation } from '@fixora/api-client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';

import { useServices } from '../../lib/app-context';
import { createRefreshLoop } from '../../lib/booking/refresh-loop';
import { badgeView } from '../../lib/notifications/badge';
import { inboxSignal } from '../../lib/notifications/inbox-signal';
import { unreadCount } from '../../lib/notifications/unread-count';
import { loadUnreadCount } from '../../lib/notifications/load';
import { ROUTES } from '../../lib/routes';
import { POLL } from '../../lib/status/polling';

/**
 * The header's "Notifications" link with the server's unread count (FIX-HO-017 D-7). The count is
 * read on mount, on every route change, on return to the tab, on `online`, every `POLL.ceilingMs`
 * while the tab is visible and after the inbox recorded a read. A failed read shows no number; the
 * count is never stored. Rendered by the shell only for a signed-in session.
 */
export function NotificationsLink() {
  const { api } = useServices();
  const path = usePathname();
  const [count, setCount] = useState<number | undefined>(undefined);
  const [attempt, setAttempt] = useState(0);
  const again = useCallback(() => {
    setAttempt((value) => value + 1);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const { correlationId } = createCorrelation();
    void loadUnreadCount(api, correlationId, controller.signal).then((value) => {
      if (controller.signal.aborted) return;
      setCount(value);
      unreadCount.set(value);
    });
    return () => {
      controller.abort();
    };
  }, [api, path, attempt]);

  // the link leaves with the session: the number was that person's
  useEffect(
    () => () => {
      unreadCount.set(undefined);
    },
    [],
  );

  useEffect(() => {
    const loop = createRefreshLoop({
      delayMs: POLL.ceilingMs,
      isVisible: () => document.visibilityState === 'visible',
      refresh: again,
      setTimer: (run, ms) => window.setTimeout(run, ms),
      clearTimer: (handle) => {
        window.clearTimeout(handle as number);
      },
    });
    const onVisible = (): void => {
      loop.onVisibilityChange();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', again);
    const unsubscribe = inboxSignal.subscribe(again);
    loop.start();
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', again);
      unsubscribe();
      loop.stop();
    };
  }, [again]);

  return <NotificationsLinkView count={count} />;
}

/** Presentation of the link (pure, for the component tests). */
export function NotificationsLinkView({ count }: { readonly count: number | undefined }) {
  const view = badgeView(count);
  return (
    <Link
      href={ROUTES.notifications}
      aria-label={view.label}
      data-testid="notifications-link"
      data-unread={count === undefined ? 'unknown' : String(count)}
    >
      Notifications
      {view.shown === null ? null : (
        <span className="badge" aria-hidden="true">
          {' '}
          {view.shown}
        </span>
      )}
    </Link>
  );
}
