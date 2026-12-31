'use client';

import type {
  ClientState,
  MarkNotificationReadResponse,
  NotificationListResponse,
} from '@fixora/api-client';
import Link from 'next/link';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';

import { useServices } from '../lib/app-context';
import { minuteText } from '../lib/dates';
import {
  type Notice,
  type ReadState,
  isAboutCompany,
  pageFor,
  noticesChanged,
  noticesWanted,
  withRead,
} from '../lib/notifications';
import { type OrgView, offersSection } from '../lib/org-context';
import { useOrganization } from '../lib/organization';
import { ROUTES } from '../lib/routes';
import { type LoadState, useCommand, useLoad } from '../lib/use-server';
import { useShownUnread } from '../lib/use-unread';
import { CommandFailure } from './command-failure';
import { OrganizationView } from './organization-view';
import { Empty, PageHead, RefusedPage, focusOnMount } from './page';
import { StateView } from './state-view';

/**
 * `/notifications` (FIX-CON-013 Part 3 step d, plan D-23 to D-25): what Fixora told this
 * administrator in the app, newest first. The list is the account's own, as the server answers it, so
 * it fits the unread number in the menu; a notice that is not about this company is text without a
 * link. A subject and a body are text nodes only.
 */
export const NOTIFICATION_WORDS = Object.freeze({
  lead: 'What Fixora told you in the app, newest first.',
  emptyTitle: 'No notifications yet',
  empty: 'We tell you here when somebody asks for a change to how your company is paid.',
  noSubject: 'Notice',
  notCompany:
    'This is not about the company you see in this app. It reached you because you use the same account.',
  marked: 'Marked as read.',
  readAgain: 'The list below was read again.',
  old: 'We could not read your notifications again, so the list below may be out of date.',
  maybeNewer: 'There may be newer notifications. Press the button above to see them.',
  olderUnread: 'You have unread notifications that are older than these.',
  contact: 'Contact Fixora',
  conflict:
    'This notice had changed in the meantime, so nothing was saved. You may have read it in another window or app.',
});

export function NoticeCard({
  notice,
  organizationId,
  marked,
  busy,
  onMarkRead,
  children,
}: {
  readonly notice: Notice;
  readonly organizationId: string;
  /** It was marked as read here, just now. */
  readonly marked: boolean;
  readonly busy: boolean;
  readonly onMarkRead: () => void;
  /** Why the last press did not work, if it was on this notice. */
  readonly children?: ReactNode;
}) {
  const id = `notice-${notice.id}`;
  const title = notice.subject ?? NOTIFICATION_WORDS.noSubject;
  const unread = notice.read_at === null;
  const company = isAboutCompany(notice, organizationId);
  const page = pageFor(notice, organizationId);
  // read in another window while the focus was on the button: the button goes, the focus stays here
  const heading = useRef<HTMLHeadingElement>(null);
  const lost = useRef(false);
  const button = useCallback((element: HTMLButtonElement | null) => {
    if (element === null) return undefined;
    return () => {
      lost.current = document.activeElement === element;
    };
  }, []);
  useEffect(() => {
    if (unread || !lost.current) return;
    lost.current = false;
    if (!marked) heading.current?.focus();
  }, [unread, marked]);
  return (
    <li className="card notice" data-testid="notification" data-read={!unread}>
      <article aria-labelledby={id}>
        <div className="notice-top">
          <h2 id={id} tabIndex={-1} ref={heading}>
            {title}
          </h2>
          {unread ? (
            <span className="chip" data-tone="good">
              Unread
            </span>
          ) : null}
        </div>
        <p className="notice-text">{notice.body}</p>
        <p className="help" id={`${id}-sent`}>
          Sent{' '}
          <time dateTime={notice.delivered_at}>{minuteText(Date.parse(notice.delivered_at))}</time>
        </p>
        {company ? null : <p className="help">{NOTIFICATION_WORDS.notCompany}</p>}
        {page !== undefined || unread ? (
          <div className="actions">
            {page === undefined ? null : (
              <Link href={page.href} className="button">
                {page.label}
              </Link>
            )}
            {unread ? (
              <button
                type="button"
                className="secondary"
                ref={button}
                aria-label={`Mark as read: ${title}`}
                aria-describedby={`${id}-sent`}
                aria-disabled={busy ? true : undefined}
                onClick={onMarkRead}
              >
                Mark as read
              </button>
            ) : null}
            {page === undefined ? null : (
              <Link href={ROUTES.support} className="action-link">
                {NOTIFICATION_WORDS.contact}
              </Link>
            )}
          </div>
        ) : null}
        {/* it takes the place of the button that had the focus */}
        {marked && !unread ? (
          <p className="done" tabIndex={-1} ref={focusOnMount}>
            {NOTIFICATION_WORDS.marked}
          </p>
        ) : null}
        {children}
      </article>
    </li>
  );
}

/** What the server answered for one page of the list. */
type Page = NotificationListResponse;
interface Shown {
  /** The listed notice with what was marked here since. */
  readonly now: (notice: Notice) => Notice;
  readonly card: (notice: Notice) => ReactNode;
}

/** The notices of one page and, once asked for, the older ones under them. */
function NoticeList({
  page,
  name,
  unread,
  older,
  onOlder,
  now,
  card,
}: Shown & {
  readonly page: Page;
  readonly name: string;
  /** The unread ones on this page and older, as far as it is known. */
  readonly unread: number | undefined;
  readonly older: boolean;
  readonly onOlder: () => void;
}) {
  const shown = page.notifications.map(now);
  const left =
    unread === undefined
      ? undefined
      : unread - shown.filter((notice) => notice.read_at === null).length;
  const next = page.next_after;
  return (
    <>
      <ul className="notices" aria-label={name}>
        {shown.map(card)}
      </ul>
      {next === null ? null : older ? (
        // it takes the place of the button that had the focus
        <div tabIndex={-1} ref={focusOnMount} data-notices>
          <OlderNotices after={next} unread={left} now={now} card={card} />
        </div>
      ) : (
        <>
          {left !== undefined && left > 0 ? (
            <p className="help" id="older-unread">
              {NOTIFICATION_WORDS.olderUnread}
            </p>
          ) : null}
          <p className="actions">
            <button
              type="button"
              className="secondary"
              aria-describedby={left !== undefined && left > 0 ? 'older-unread' : undefined}
              onClick={onOlder}
            >
              Show older notifications
            </button>
          </p>
        </>
      )}
    </>
  );
}

function OlderNotices({
  after,
  unread,
  now,
  card,
}: Shown & { readonly after: string; readonly unread: number | undefined }) {
  const { api } = useServices();
  const [older, setOlder] = useState(false);
  const { result, retry } = useLoad(
    (correlationId) => api.call('listNotifications', { query: { after }, correlationId }),
    `notifications:${after}`,
  );
  if (result.phase === 'loading') return <StateView state="loading" />;
  if (result.phase === 'error') return <ReadFailure result={result} onRetry={retry} />;
  return (
    <NoticeList
      page={result.data}
      name="Older notifications"
      unread={unread}
      older={older}
      onOlder={() => {
        setOlder(true);
      }}
      now={now}
      card={card}
    />
  );
}

function ReadFailure({
  result,
  onRetry,
}: {
  readonly result: Extract<LoadState<Page>, { readonly phase: 'error' }>;
  readonly onRetry: () => void;
}) {
  return (
    <StateView
      state={result.state}
      reference={result.failure.correlationId}
      onRetry={() => {
        // the button goes with the first press: the focus stays with the list it belongs to
        document.activeElement
          ?.closest<HTMLElement>('main, [data-notices]')
          ?.focus({ preventScroll: true });
        onRetry();
      }}
      alwaysRetry
    />
  );
}

/** Answers after which nothing read earlier may stay on the page. */
const REFUSED: ReadonlySet<ClientState> = new Set([
  'forbidden',
  'account_restricted',
  'not_registered',
]);

/** After a notice was marked: the unread number that the menu's next answer should give. */
interface Awaited {
  /** The answer that was shown when it was marked. */
  readonly after: number;
  /** Undefined: the number was not known, so nothing can be told from the next one. */
  readonly count: number | undefined;
  /** Older pages were open, so the list was not read again. */
  readonly older: boolean;
}

function Notifications({ organizationId }: { readonly organizationId: string }) {
  const { api } = useServices();
  const { result, retry } = useLoad(
    (correlationId) => api.call('listNotifications', { query: {}, correlationId }),
    'notifications:newest',
  );
  // the last answer stays on the page while it is read again, so nothing moves and no focus is lost
  const [kept, setKept] = useState<Page>();
  if (result.phase === 'success' && result.data !== kept) setKept(result.data);
  if (result.phase === 'error' && REFUSED.has(result.state) && kept !== undefined) {
    setKept(undefined);
  }
  const [older, setOlder] = useState(false);
  const [maybeNewer, setMaybeNewer] = useState(false);
  const [read, setRead] = useState<ReadonlyMap<string, ReadState>>(new Map());
  const [pressed, setPressed] = useState<string>();
  const sending = useRef(false);
  const menu = useShownUnread();
  // after a press the number of before stays until the server gave the next one: it no longer fits the list
  const [awaited, setAwaited] = useState<Awaited>();
  if (awaited !== undefined && menu.answer > awaited.after) {
    setAwaited(undefined);
    // one arrived meanwhile, and the open older pages keep the list from being read again
    if (awaited.older && (menu.count ?? 0) > (awaited.count ?? Infinity)) setMaybeNewer(true);
  }
  // no word about older ones while the newest ones may be missing on the page
  const unread =
    awaited !== undefined || maybeNewer || result.phase !== 'success' ? undefined : menu.count;
  // what a press finds once its answer is there
  const latest = useRef({ older, menu, awaited });
  useEffect(() => {
    latest.current = { older, menu, awaited };
  });

  /** From the newest notice on: the older pages belong to the list as it was. */
  const again = useCallback(() => {
    setOlder(false);
    setMaybeNewer(false);
    setAwaited(undefined);
    retry();
  }, [retry]);
  useEffect(() => noticesWanted.subscribe(again), [again]);
  // the menu reads its number again at the same moments, and the list has to fit it
  useEffect(() => {
    const back = () => {
      if (document.visibilityState !== 'visible' || sending.current) return;
      if (older) setMaybeNewer(true);
      else retry();
    };
    document.addEventListener('visibilitychange', back);
    window.addEventListener('online', back);
    return () => {
      document.removeEventListener('visibilitychange', back);
      window.removeEventListener('online', back);
    };
  }, [older, retry]);

  const command = useCommand<MarkNotificationReadResponse>(again);
  const failed = command.outcome?.ok === false && !command.pending ? command.outcome : undefined;

  const markRead = async (notice: Notice) => {
    if (sending.current) return;
    sending.current = true;
    setPressed(notice.id);
    const body = { expected_version: notice.version };
    const outcome = await command.submit(
      { id: notice.id, ...body },
      ({ idempotencyKey, correlationId }) =>
        api.call('markNotificationRead', {
          params: { notificationId: notice.id },
          body,
          idempotencyKey,
          correlationId,
        }),
    );
    sending.current = false;
    if (outcome.ok) {
      const { id, read_at, version } = outcome.data.notification;
      setRead((known) => new Map(known).set(id, { read_at, version }));
      const { older: isOlder, menu: shown, awaited: earlier } = latest.current;
      const before = earlier === undefined ? shown.count : earlier.count;
      setAwaited({
        after: shown.answer,
        count: before === undefined ? undefined : before - 1,
        older: isOlder,
      });
      // the menu reads its number again, and the list has to fit it
      if (!isOlder) retry();
    }
    // also after a refusal: the number may be the one thing that is out of date
    noticesChanged.tell();
  };

  const now = (notice: Notice) => withRead(notice, read.get(notice.id));
  const card = (notice: Notice) => (
    <NoticeCard
      key={notice.id}
      notice={notice}
      organizationId={organizationId}
      marked={pressed === notice.id && command.outcome?.ok === true}
      busy={command.pending}
      onMarkRead={() => void markRead(notice)}
    >
      {pressed === notice.id && failed?.state !== 'conflict' ? (
        <CommandFailure failed={failed} />
      ) : null}
    </NoticeCard>
  );

  return (
    <>
      <PageHead title="Notifications" lead={NOTIFICATION_WORDS.lead}>
        <button
          type="button"
          className="secondary"
          onClick={() => {
            again();
            noticesChanged.tell();
          }}
        >
          Check for new ones
        </button>
      </PageHead>
      <p role="status" className="help" data-testid="notifications-newer">
        {maybeNewer ? NOTIFICATION_WORDS.maybeNewer : ''}
      </p>
      {failed?.state === 'conflict' ? (
        <p
          key={failed.intent.idempotencyKey}
          className="caution"
          tabIndex={-1}
          ref={focusOnMount}
          data-testid="notification-conflict"
        >
          {NOTIFICATION_WORDS.conflict}
          {result.phase === 'success' ? ` ${NOTIFICATION_WORDS.readAgain}` : null}
        </p>
      ) : null}
      {result.phase === 'error' ? (
        <>
          {kept === undefined ? null : <p className="caution">{NOTIFICATION_WORDS.old}</p>}
          <ReadFailure result={result} onRetry={again} />
        </>
      ) : null}
      {kept === undefined ? (
        result.phase === 'loading' ? (
          <StateView state="loading" />
        ) : null
      ) : kept.notifications.length === 0 ? (
        <Empty icon="bell" title={NOTIFICATION_WORDS.emptyTitle}>
          <p>{NOTIFICATION_WORDS.empty}</p>
        </Empty>
      ) : (
        <NoticeList
          page={kept}
          name="Notifications"
          unread={unread}
          older={older}
          onOlder={() => {
            setOlder(true);
          }}
          now={now}
          card={card}
        />
      )}
    </>
  );
}

/** Only a role the menu offers the list mounts it; for anyone else nothing is asked of the server. */
export function NotificationsFrame({
  view,
  retry,
}: {
  readonly view: OrgView;
  readonly retry: () => void;
}) {
  if (view.phase !== 'ready') return <OrganizationView view={view} retry={retry} />;
  if (!offersSection(view.role, ROUTES.notifications)) return <RefusedPage />;
  return <Notifications key={view.organizationId} organizationId={view.organizationId} />;
}

export function NotificationsScreen() {
  const { view, retry } = useOrganization();
  return <NotificationsFrame view={view} retry={retry} />;
}
