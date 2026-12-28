'use client';

import { type ClientState, classifyFailure, createCorrelation } from '@fixora/api-client';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';

import { useMountBinding, useServices } from '../lib/app-context';
import { navCounts } from '../lib/nav-counts';
import {
  type NoticeItem,
  loadNotices,
  markRead,
  withNewest,
  withOlder,
  withRead,
} from '../lib/notifications';
import { POLL_INTERVAL_MS } from '../lib/offers';
import { type Poller, createPoller } from '../lib/poller';
import { ROUTES } from '../lib/routes';
import { whenHere } from '../lib/time';
import { isExpiredAnswer } from '../lib/use-load';
import { StateView } from './state-view';

export type Told = 'one' | 'all' | 'shown' | 'some' | 'changed' | 'failed' | undefined;

export const TOLD_WORDS: Readonly<Record<Exclude<Told, undefined>, string>> = Object.freeze({
  one: 'Marked as read.',
  all: 'All of them are marked as read.',
  shown: 'The ones shown here are marked as read.',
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

/** Of all of them only while all of them are on the page. */
const headingOf = (unread: number, hasOlder: boolean): string =>
  unread === 0
    ? hasOlder
      ? 'The ones shown here are read'
      : 'All read'
    : `${String(unread)} unread${hasOlder ? ' shown here' : ''}`;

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
            <h2 id="notices-heading">{headingOf(unread, hasOlder)}</h2>
            {unread > 1 ? (
              <button
                type="button"
                className="quiet"
                disabled={busy}
                onClick={onReadAll}
                data-testid="notices-read-all"
              >
                {hasOlder ? 'Mark the ones shown as read' : 'Mark all as read'}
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

/** What is on the page, newest first, and where the next older page starts (null: none is left). */
interface Shown {
  readonly items: readonly NoticeItem[];
  readonly next: string | null;
}

type View =
  | { readonly phase: 'loading' }
  | { readonly phase: 'error'; readonly state: ClientState; readonly reference: string }
  | { readonly phase: 'unreadable' }
  | { readonly phase: 'ready'; readonly list: Shown };

/**
 * The person's notices: the newest page asked for again while the page is open, older pages on
 * request, and marking them read, each one its own request to the server (there is none for all).
 */
export function NotificationsScreen() {
  const { api, session, reporter } = useServices();
  const bound = useMountBinding();
  const [view, setView] = useState<View>({ phase: 'loading' });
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
          const newest = answer.data;
          setView((was) => {
            if (newest.kind !== 'notices') return { phase: 'unreadable' };
            if (was.phase !== 'ready') {
              return { phase: 'ready', list: { items: newest.items, next: newest.nextAfter } };
            }
            const { items, fresh } = withNewest(was.list.items, newest);
            return {
              phase: 'ready',
              list: { items, next: fresh ? newest.nextAfter : was.list.next },
            };
          });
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
          // a failed check keeps the list; a refusal means it is no longer this person's to see
          was.phase === 'ready' && state !== 'forbidden'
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

  const shown = view.phase === 'ready' ? view.list : undefined;
  const items = withRead(shown?.items ?? [], read);

  /**
   * Reads one notice again after it was changed elsewhere: the page that starts with it is the one
   * after its neighbour. The newest one is on the page the poll reads. False when it could not be read.
   */
  const readAgain = async (item: NoticeItem): Promise<boolean> => {
    const at = items.findIndex((i) => i.id === item.id);
    const before = items[at - 1];
    if (before === undefined) return true;
    const { correlationId } = createCorrelation();
    const answer = await session.withRenewal(
      () => loadNotices(api, before.id, correlationId),
      isExpiredAnswer,
    );
    if (!mounted.current || !answer.ok || answer.data.kind !== 'notices') return false;
    const again = answer.data.items.filter((i) => i.id === item.id);
    setView((was) =>
      was.phase === 'ready'
        ? { phase: 'ready', list: { ...was.list, items: withOlder(was.list.items, again) } }
        : was,
    );
    return true;
  };

  const next = shown?.next ?? null;
  /** Marks the given ones read, one after another, and says how it went. */
  const mark = async (wanted: readonly NoticeItem[]): Promise<void> => {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setTold(undefined);
    const gone = (): boolean => !mounted.current || !bound.current();
    let done = 0;
    let changed = false;
    for (const item of wanted) {
      const result = await markRead(api, bound, item);
      if (gone()) return;
      if (result === 'read') {
        done += 1;
        setRead((was) => new Set([...was, item.id]));
      } else if (result === 'changed') {
        const readable = await readAgain(item);
        if (gone()) return;
        // not read again: the page may not say it was, and the next one would most likely fail too
        if (!readable) break;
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
          : next === null
            ? 'all'
            : 'shown'
        : wanted.length > 1
          ? 'some'
          : changed
            ? 'changed'
            : 'failed',
    );
  };

  const showOlder = async (): Promise<void> => {
    if (working.current || next === null) return;
    working.current = true;
    setBusy(true);
    setTold(undefined); // it was said of what the page showed then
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
      setView((was) =>
        // a list started again meanwhile has another end, which these do not follow
        was.phase === 'ready' && was.list.next === next
          ? { phase: 'ready', list: { items: withOlder(was.list.items, more), next: nextAfter } }
          : was,
      );
    } else {
      setFailed(true);
      const state = answer.ok ? undefined : classifyFailure(answer.failure);
      if (state === 'forbidden') setView({ phase: 'error', state, reference: correlationId });
    }
  };

  if (view.phase === 'loading') return <StateView state="loading" />;
  if (view.phase === 'error') {
    return (
      <StateView state={view.state} reference={view.reference} onRetry={refresh} alwaysRetry />
    );
  }
  if (view.phase === 'unreadable') {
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
