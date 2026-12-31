'use client';

import type { MarkNotificationReadResponse } from '@fixora/api-client';
import Link from 'next/link';
import { type ReactNode, useRef, useState } from 'react';

import { useServices } from '../lib/app-context';
import { minuteText } from '../lib/dates';
import {
  type Notice,
  type ReadState,
  isAboutCompany,
  pageFor,
  noticesChanged,
  withRead,
} from '../lib/notifications';
import { type OrgView, offersSection } from '../lib/org-context';
import { useOrganization } from '../lib/organization';
import { ROUTES } from '../lib/routes';
import { useCommand, useLoad } from '../lib/use-server';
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
  conflict:
    'This notice had changed in the meantime, so nothing was saved. You may have read it in another window or app. The list below is up to date.',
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
  return (
    <li className="card notice" data-testid="notification" data-read={!unread}>
      <article aria-labelledby={id}>
        <div className="notice-top">
          <h2 id={id}>{title}</h2>
          {unread ? (
            <span className="chip" data-tone="good">
              Unread
            </span>
          ) : null}
        </div>
        <p className="notice-text">{notice.body}</p>
        <p className="help">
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
                aria-label={`Mark as read: ${title}`}
                aria-disabled={busy ? true : undefined}
                onClick={onMarkRead}
              >
                Mark as read
              </button>
            ) : null}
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

/** One page of the list and, once asked for, the older one under it. */
function NoticePage({
  after,
  card,
}: {
  readonly after: string | null;
  readonly card: (notice: Notice) => ReactNode;
}) {
  const { api } = useServices();
  const [older, setOlder] = useState(false);
  const { result, retry } = useLoad(
    (correlationId) =>
      api.call('listNotifications', { query: after === null ? {} : { after }, correlationId }),
    `notifications:${after ?? 'newest'}`,
  );
  if (result.phase === 'loading') return <StateView state="loading" />;
  if (result.phase === 'error') {
    return (
      <StateView
        state={result.state}
        reference={result.failure.correlationId}
        onRetry={retry}
        alwaysRetry
      />
    );
  }
  const { notifications, next_after: next } = result.data;
  if (notifications.length === 0 && after === null) {
    return (
      <Empty icon="bell" title={NOTIFICATION_WORDS.emptyTitle}>
        <p>{NOTIFICATION_WORDS.empty}</p>
      </Empty>
    );
  }
  return (
    <>
      <ul className="notices" aria-label={after === null ? 'Notifications' : 'Older notifications'}>
        {notifications.map(card)}
      </ul>
      {next === null ? null : older ? (
        // it takes the place of the button that had the focus
        <div tabIndex={-1} ref={focusOnMount}>
          <NoticePage after={next} card={card} />
        </div>
      ) : (
        <p className="actions">
          <button
            type="button"
            className="secondary"
            onClick={() => {
              setOlder(true);
            }}
          >
            Show older notifications
          </button>
        </p>
      )}
    </>
  );
}

function Notifications({ organizationId }: { readonly organizationId: string }) {
  const { api } = useServices();
  // another number: the whole list is read again from its newest page
  const [reading, setReading] = useState(0);
  const again = () => {
    setReading((value) => value + 1);
  };
  const [read, setRead] = useState<ReadonlyMap<string, ReadState>>(new Map());
  const [pressed, setPressed] = useState<string>();
  const sending = useRef(false);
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
    }
    // also after a refusal: the number may be the one thing that is out of date
    noticesChanged.tell();
  };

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
      {failed?.state === 'conflict' ? (
        <p
          key={failed.intent.idempotencyKey}
          className="caution"
          tabIndex={-1}
          ref={focusOnMount}
          data-testid="notification-conflict"
        >
          {NOTIFICATION_WORDS.conflict}
        </p>
      ) : null}
      <NoticePage
        key={reading}
        after={null}
        card={(listed) => {
          const notice = withRead(listed, read.get(listed.id));
          return (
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
        }}
      />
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
