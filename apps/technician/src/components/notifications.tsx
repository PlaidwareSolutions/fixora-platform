'use client';

import { type ClientState, classifyFailure, createCorrelation } from '@fixora/api-client';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';

import { useMountBinding, useServices } from '../lib/app-context';
import { navCounts } from '../lib/nav-counts';
import {
  type NoticeItem,
  type NoticePage,
  loadNotices,
  markRead,
  withRead,
} from '../lib/notifications';
import { POLL_INTERVAL_MS } from '../lib/offers';
import { type Poller, createPoller } from '../lib/poller';
import { ROUTES } from '../lib/routes';
import { whenHere } from '../lib/time';
import { isExpiredAnswer } from '../lib/use-load';
import { StateView } from './state-view';

export type Told = 'one' | 'all' | 'some' | 'changed' | 'failed' | undefined;

export const TOLD_WORDS: Readonly<Record<Exclude<Told, undefined>, string>> = Object.freeze({
  one: 'Marked as read.',
  all: 'All of them are marked as read.',
  some: 'Some could not be marked as read. Try again.',
  changed: 'That one changed meanwhile, so the list was read again.',
  failed: 'It could not be marked as read. Try again.',
});

/** One notice. Its words are Fixora's and are drawn as plain text. */
function Notice({
  item,
  busy,
  onRead,
}: {
  readonly item: NoticeItem;
  readonly busy: boolean;
  readonly onRead: () => void;
}) {
  const heading = item.subject === null || item.subject === '' ? 'Notice' : item.subject;
  return (
    <li
      className="profile notice-item"
      data-testid="notice"
      data-read={item.unread ? 'false' : 'true'}
    >
      <h3 id={`notice-${item.id}`}>{heading}</h3>
      {item.unread ? (
        <span className="badge" data-tone="progress">
          Unread
        </span>
      ) : null}
      <p>{item.body}</p>
      <p className="footnote">
        <time dateTime={item.deliveredAt}>{whenHere(item.deliveredAt)}</time>
      </p>
      {item.unread ? (
        <button
          type="button"
          className="quiet"
          disabled={busy}
          aria-describedby={`notice-${item.id}`}
          onClick={onRead}
          data-testid="notice-read"
        >
          Mark as read
        </button>
      ) : null}
    </li>
  );
}

/** The ready list (static-markup testable). */
export function NoticesView({
  items,
  busy,
  told,
  hasOlder,
  onRead,
  onReadAll,
  onOlder,
}: {
  readonly items: readonly NoticeItem[];
  readonly busy: boolean;
  readonly told: Told;
  readonly hasOlder: boolean;
  readonly onRead: (item: NoticeItem) => void;
  readonly onReadAll: () => void;
  readonly onOlder: () => void;
}) {
  const unread = items.filter((item) => item.unread).length;
  return (
    <>
      <p aria-live="polite" className="told" data-testid="notices-told">
        {told === undefined ? '' : TOLD_WORDS[told]}
      </p>
      {items.length === 0 ? (
        <section
          className="state"
          data-state="empty"
          data-icon="bell"
          data-testid="notices-empty"
          aria-labelledby="notices-empty"
        >
          <h2 id="notices-empty">No notifications</h2>
          <p>
            Notices from Fixora appear here. New offers are on Job offers, and a change to a visit
            is on your schedule.
          </p>
          <p className="actions">
            <Link className="pill" href={ROUTES.offers}>
              See job offers
            </Link>
            <Link className="pill" href={ROUTES.schedule}>
              See your schedule
            </Link>
          </p>
        </section>
      ) : (
        <section aria-labelledby="notices-heading">
          <div className="list-head">
            <h2 id="notices-heading">{unread === 0 ? 'All read' : `${String(unread)} unread`}</h2>
            {unread > 1 ? (
              <button
                type="button"
                className="quiet"
                disabled={busy}
                onClick={onReadAll}
                data-testid="notices-read-all"
              >
                Mark all as read
              </button>
            ) : null}
          </div>
          <ul className="plain" data-testid="notices">
            {items.map((item) => (
              <Notice
                key={item.id}
                item={item}
                busy={busy}
                onRead={() => {
                  onRead(item);
                }}
              />
            ))}
          </ul>
          {hasOlder ? (
            <button
              type="button"
              className="quiet"
              disabled={busy}
              onClick={onOlder}
              data-testid="notices-older"
            >
              Show older notifications
            </button>
          ) : null}
        </section>
      )}
    </>
  );
}

type View =
  | { readonly phase: 'loading' }
  | { readonly phase: 'error'; readonly state: ClientState; readonly reference: string }
  | { readonly phase: 'ready'; readonly page: NoticePage };

/**
 * The person's notices: the newest page asked for again while the page is open, older pages on
 * request, and marking them read, each one its own request to the server (there is none for all).
 */
export function NotificationsScreen() {
  const { api, session, reporter } = useServices();
  const bound = useMountBinding();
  const [view, setView] = useState<View>({ phase: 'loading' });
  const [older, setOlder] = useState<readonly NoticeItem[]>([]);
  /** Where the next older page starts; undefined while none was asked for. */
  const [olderNext, setOlderNext] = useState<string | null | undefined>(undefined);
  const [read, setRead] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [told, setTold] = useState<Told>(undefined);
  const [failed, setFailed] = useState(false);
  const mounted = useRef(true);
  const working = useRef(false);
  const pollerRef = useRef<Poller | undefined>(undefined);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    const poller = createPoller({
      intervalMs: POLL_INTERVAL_MS,
      isVisible: () => document.visibilityState === 'visible',
      load: () => {
        const { correlationId } = createCorrelation();
        return session.withRenewal(() => loadNotices(api, null, correlationId), isExpiredAnswer);
      },
      apply: (answer) => {
        if (answer.ok) {
          setFailed(false);
          setView({ phase: 'ready', page: answer.data });
          return;
        }
        const state = classifyFailure(answer.failure);
        reporter.report({
          kind: 'error',
          name: 'load_failed',
          route: ROUTES.notifications,
          state,
          correlationId: answer.failure.correlationId,
        });
        setFailed(true);
        setView((was) =>
          was.phase === 'ready'
            ? was
            : { phase: 'error', state, reference: answer.failure.correlationId },
        );
      },
    });
    pollerRef.current = poller;
    poller.start();
    const again = (): void => {
      if (document.visibilityState === 'visible') void poller.refresh();
    };
    document.addEventListener('visibilitychange', again);
    return () => {
      poller.stop();
      document.removeEventListener('visibilitychange', again);
    };
  }, [api, session, reporter]);

  const refresh = useCallback(() => {
    void pollerRef.current?.refresh();
  }, []);

  const page = view.phase === 'ready' && view.page.kind === 'notices' ? view.page : undefined;
  const newest = page?.items ?? [];
  const known = new Set(newest.map((item) => item.id));
  const items = withRead([...newest, ...older.filter((item) => !known.has(item.id))], read);

  /** Marks the given ones read, one after another, and says how it went. */
  const mark = async (wanted: readonly NoticeItem[]): Promise<void> => {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setTold(undefined);
    let done = 0;
    let changed = false;
    for (const item of wanted) {
      const result = await markRead(api, bound, item);
      if (!mounted.current || !bound.current()) return;
      if (result === 'read') {
        done += 1;
        setRead((was) => new Set([...was, item.id]));
      } else if (result === 'changed') {
        changed = true;
      } else {
        break; // the next one would most likely fail the same way
      }
    }
    working.current = false;
    setBusy(false);
    navCounts.ask();
    if (changed) refresh();
    setTold(
      done === wanted.length
        ? wanted.length === 1
          ? 'one'
          : 'all'
        : wanted.length > 1
          ? 'some'
          : changed
            ? 'changed'
            : 'failed',
    );
  };

  const next = olderNext === undefined ? (page?.nextAfter ?? null) : olderNext;
  const showOlder = async (): Promise<void> => {
    if (working.current || next === null) return;
    working.current = true;
    setBusy(true);
    const { correlationId } = createCorrelation();
    const answer = await session.withRenewal(
      () => loadNotices(api, next, correlationId),
      isExpiredAnswer,
    );
    if (!mounted.current) return;
    working.current = false;
    setBusy(false);
    if (answer.ok && answer.data.kind === 'notices') {
      const { items: more, nextAfter } = answer.data;
      setFailed(false);
      setOlder((was) => [...was, ...more]);
      setOlderNext(nextAfter);
    } else {
      setFailed(true);
    }
  };

  if (view.phase === 'loading') return <StateView state="loading" />;
  if (view.phase === 'error') {
    return (
      <StateView state={view.state} reference={view.reference} onRetry={refresh} alwaysRetry />
    );
  }
  if (page === undefined) {
    return (
      <section className="state" data-state="unreadable" data-testid="notices-unreadable">
        <h2>Your notifications could not be shown</h2>
        <p>Fixora sent an answer this app cannot show safely, so nothing from it is displayed.</p>
        <button type="button" onClick={refresh}>
          Try again
        </button>
      </section>
    );
  }
  return (
    <>
      {failed ? (
        <p className="notice" data-testid="notices-stale">
          The latest check with Fixora failed, so newer notices may be missing.
        </p>
      ) : null}
      <NoticesView
        items={items}
        busy={busy}
        told={told}
        hasOlder={next !== null}
        onRead={(item) => {
          void mark([item]);
        }}
        onReadAll={() => {
          void mark(items.filter((item) => item.unread));
        }}
        onOlder={() => {
          void showOlder();
        }}
      />
    </>
  );
}
