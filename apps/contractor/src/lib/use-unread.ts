'use client';

import { createCorrelation } from '@fixora/api-client';
import { createContext, useContext, useEffect, useState } from 'react';

import { useServices } from './app-context';
import { noticesChanged } from './notifications';

/** The number the menu shows, for the page that lists the notices. */
export const UnreadContext = createContext<number | undefined>(undefined);
export const useShownUnread = (): number | undefined => useContext(UnreadContext);

/**
 * The server's unread count for the menu: read on every page, on return to the tab or the network, and
 * after a notice was marked as read. A failed read shows no number, never an old one. `active`: this
 * person is offered the list; for anyone else nothing is asked.
 */
export function useUnread(active: boolean, path: string | null): number | undefined {
  const { api } = useServices();
  const [count, setCount] = useState<number>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const again = () => {
      if (document.visibilityState === 'visible') setAttempt((value) => value + 1);
    };
    const unsubscribe = noticesChanged.subscribe(again);
    document.addEventListener('visibilitychange', again);
    window.addEventListener('online', again);
    return () => {
      unsubscribe();
      document.removeEventListener('visibilitychange', again);
      window.removeEventListener('online', again);
    };
  }, []);
  useEffect(() => {
    if (!active) return;
    let live = true;
    const { correlationId } = createCorrelation();
    void api.call('getUnreadNotificationCount', { correlationId }).then((answer) => {
      if (live) setCount(answer.ok ? answer.data.unread_count : undefined);
    });
    return () => {
      live = false;
    };
  }, [api, active, path, attempt]);
  return active ? count : undefined;
}
