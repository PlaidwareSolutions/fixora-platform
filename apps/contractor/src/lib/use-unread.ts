'use client';

import { createCorrelation } from '@fixora/api-client';
import { createContext, useContext, useEffect, useState } from 'react';

import { useServices } from './app-context';
import { noticesChanged } from './notifications';

/** The number the menu shows, and the how-manieth answer of the server it is. */
export interface Unread {
  readonly count: number | undefined;
  readonly answer: number;
}
const NOT_ASKED: Unread = Object.freeze({ count: undefined, answer: 0 });
/** For the page that lists the notices. */
export const UnreadContext = createContext<Unread>(NOT_ASKED);
export const useShownUnread = (): Unread => useContext(UnreadContext);

/**
 * The server's unread count for the menu: read on every page, on return to the tab or the network, and
 * after a notice was marked as read. A failed read shows no number, never an old one. `active`: this
 * person is offered the list; for anyone else nothing is asked.
 */
export function useUnread(active: boolean, path: string | null): Unread {
  const { api } = useServices();
  const [unread, setUnread] = useState(NOT_ASKED);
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
      if (!live) return;
      const count = answer.ok ? answer.data.unread_count : undefined;
      setUnread((before) => ({ count, answer: before.answer + 1 }));
    });
    return () => {
      live = false;
    };
  }, [api, active, path, attempt]);
  return active ? unread : NOT_ASKED;
}
