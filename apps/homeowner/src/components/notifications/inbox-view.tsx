import Link from 'next/link';
import type { ReactNode } from 'react';

import { markReadId, noticeHeadingId } from '../../lib/notifications/focus';
import { recordTarget } from '../../lib/notifications/links';
import { MARK_READ_COPY } from '../../lib/notifications/mark-read';
import type { InboxItem } from '../../lib/notifications/read';
import { type ReadSince, useReadSince, withNewest } from '../../lib/property-dashboard/read-since';
import { ROUTES } from '../../lib/routes';
import { StateView, type ViewState } from '../state-view';
import { TryAgain } from '../try-again';

/**
 * The inbox's presentation (FIX-HO-017 D-3, D-4, D-5, D-10). Every list, state and outcome comes
 * from the server through `lib/notifications`; a notice's subject and body are rendered as text
 * nodes only (no markup, no markdown, no auto-linking: the FIX-ENG-002 review hand-off).
 */

export const INBOX_WORDS = Object.freeze({
  heading: 'Notifications',
  intro: 'Notices Fixora sent you in this app, newest first.',
  empty: 'You have no notifications.',
  unread: 'Unread',
  noSubject: 'Notice',
  delivered: 'Sent',
  markRead: 'Mark as read',
  open: 'Open',
  older: 'Show older notifications',
  checkNew: 'Check for new notifications',
  unreadable:
    'Fixora sent your notifications in a form this app could not read, so none are shown.',
  stale: 'Fixora could not be reached just now, so this list may be out of date.',
  openNowhere: 'Fixora could not find the record this notice is about.',
  preferences: 'Notification preferences',
  updatesOff: 'Service updates are switched off for you. To see or change this, go to',
});

const sent = new Intl.DateTimeFormat('en-US', {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZoneName: 'short',
});

/** The outcome shown in the polite region: about one notice, or about the whole list. */
export type InboxNotice =
  | { readonly kind: 'read'; readonly id: string }
  | { readonly kind: 'conflict' }
  | { readonly kind: 'unreadable_answer' }
  | { readonly kind: 'open_nowhere'; readonly id: string }
  | undefined;

export function noticeWords(notice: InboxNotice, since: ReadSince = 'landed'): string {
  if (notice === undefined) return '';
  switch (notice.kind) {
    case 'read':
      return MARK_READ_COPY.read;
    case 'conflict':
      return withNewest(MARK_READ_COPY.conflict, since);
    case 'unreadable_answer':
      return withNewest(MARK_READ_COPY.unreadable, since);
    case 'open_nowhere':
      return INBOX_WORDS.openNowhere;
  }
}

export interface ItemFailure {
  readonly state: ViewState;
  readonly reference?: string;
  /** It answers a "Mark as read", not the opening of a record. */
  readonly change?: boolean;
}

export interface InboxListProps {
  readonly items: readonly InboxItem[];
  /** The server said an older page exists (`next_after` is not null). */
  readonly hasOlder: boolean;
  /** Older pages are shown: the timed refresh is off and "check for new" re-reads from page one. */
  readonly olderShown: boolean;
  readonly stale: boolean;
  /** The ids whose read is being sent. */
  readonly sending: ReadonlySet<string>;
  /** The ids whose record is being read for "Open" (review n1). */
  readonly opening: ReadonlySet<string>;
  readonly loadingOlder: boolean;
  /** A failure of a send or an open, beside the notice it is about. */
  readonly failures: ReadonlyMap<string, ItemFailure>;
  readonly olderFailure: ItemFailure | undefined;
  readonly onMarkRead: (item: InboxItem) => void;
  readonly onOpen: (item: InboxItem) => void;
  readonly onOlder: () => void;
  readonly onCheckNew: () => void;
  /** Reads the list again, from the note that it may be out of date. */
  readonly onReadAgain: () => unknown;
  /** Said under the empty inbox, when there is something to say. */
  readonly whenEmpty?: ReactNode;
}

/** The server says "Service updates" is off: the fact and where the choice is, nothing more. */
export function ServiceUpdatesOff() {
  return (
    <p data-testid="inbox-updates-off">
      {INBOX_WORDS.updatesOff}{' '}
      <Link href={ROUTES.accountPreferences} className="in-text">
        {INBOX_WORDS.preferences}
      </Link>
      .
    </p>
  );
}

export function InboxNoticeRegion({
  notice,
  rereading,
  reads,
}: {
  readonly notice: InboxNotice;
  /** A notice was refused as out of date and the list is being read again: said beside any outcome. */
  readonly rereading: boolean;
  readonly reads: { readonly failed: boolean; readonly running: boolean };
}) {
  const since = useReadSince(notice, reads);
  const words = noticeWords(notice, since);
  // the outcome of another notice may say already that the newest is being read: said once
  const said =
    since === 'running' && (notice?.kind === 'conflict' || notice?.kind === 'unreadable_answer');
  return (
    <div aria-live="polite" data-testid="inbox-outcome">
      {words === '' ? null : <p>{words}</p>}
      {rereading && !said ? <p>{MARK_READ_COPY.rereading}</p> : null}
    </div>
  );
}

export function InboxUnreadable({ onRetry }: { readonly onRetry: () => void }) {
  return (
    <section data-testid="inbox-unreadable">
      <p>{INBOX_WORDS.unreadable}</p>
      <TryAgain onRetry={onRetry} />
    </section>
  );
}

function headingOf(item: InboxItem): string {
  return item.subject !== null && item.subject !== '' ? item.subject : INBOX_WORDS.noSubject;
}

export function InboxItemView({
  item,
  sending,
  opening = false,
  failure,
  onMarkRead,
  onOpen,
}: {
  readonly item: InboxItem;
  readonly sending: boolean;
  /** Its record is being read for "Open": the button is disabled (review n1). */
  readonly opening?: boolean;
  readonly failure: ItemFailure | undefined;
  readonly onMarkRead: (item: InboxItem) => void;
  readonly onOpen: (item: InboxItem) => void;
}) {
  const headingId = noticeHeadingId(item.id);
  const heading = headingOf(item);
  const target = recordTarget(item.related);
  const unread = item.readAt === null;
  return (
    <article
      aria-labelledby={headingId}
      data-testid="inbox-item"
      data-id={item.id}
      data-read={unread ? 'false' : 'true'}
    >
      <div className="notice-head">
        <h2 id={headingId} tabIndex={-1}>
          {heading}
        </h2>
        {unread ? (
          <p className="chip" data-tone="good" data-testid="inbox-unread">
            {INBOX_WORDS.unread}
          </p>
        ) : null}
      </div>
      <p className="notice-body">{item.body}</p>
      <p className="help">
        {INBOX_WORDS.delivered}{' '}
        <time dateTime={item.deliveredAt}>{sent.format(new Date(item.deliveredAt))}</time>
      </p>
      <p className="actions">
        {target.kind === 'route' ? (
          <Link
            href={target.href}
            data-testid="inbox-open"
            aria-label={`${INBOX_WORDS.open}: ${heading}`}
            className="button secondary"
          >
            {INBOX_WORDS.open}
          </Link>
        ) : null}
        {target.kind === 'appointment' || target.kind === 'work_order' ? (
          <button
            type="button"
            data-testid="inbox-open"
            className="secondary"
            aria-label={`${INBOX_WORDS.open}: ${heading}`}
            disabled={opening}
            onClick={() => {
              onOpen(item);
            }}
          >
            {INBOX_WORDS.open}
          </button>
        ) : null}{' '}
        {unread ? (
          <button
            className="secondary"
            type="button"
            id={markReadId(item.id)}
            data-testid="inbox-mark-read"
            aria-label={`${INBOX_WORDS.markRead}: ${heading}`}
            disabled={sending}
            onClick={() => {
              onMarkRead(item);
            }}
          >
            {INBOX_WORDS.markRead}
          </button>
        ) : null}
      </p>
      {failure === undefined ? null : (
        <StateView
          state={failure.state}
          change={failure.change === true}
          {...(failure.reference === undefined ? {} : { reference: failure.reference })}
        />
      )}
    </article>
  );
}

export function InboxList(props: InboxListProps) {
  if (props.items.length === 0) {
    return (
      <>
        {props.stale ? (
          <p className="notice stale" data-testid="inbox-stale">
            {INBOX_WORDS.stale} <TryAgain onRetry={props.onReadAgain} />
          </p>
        ) : null}
        <section className="empty">
          <span aria-hidden="true" className="icon-chip" data-icon="bell" />
          <p data-testid="inbox-empty">{INBOX_WORDS.empty}</p>
          {props.whenEmpty}
        </section>
      </>
    );
  }
  return (
    <>
      {props.stale ? (
        <p className="notice stale" data-testid="inbox-stale">
          {INBOX_WORDS.stale} <TryAgain onRetry={props.onReadAgain} />
        </p>
      ) : null}
      {props.olderShown ? (
        <p>
          <button
            className="secondary"
            type="button"
            data-testid="inbox-check-new"
            onClick={props.onCheckNew}
          >
            {INBOX_WORDS.checkNew}
          </button>
        </p>
      ) : null}
      <div data-testid="inbox-list">
        {props.items.map((item) => (
          <InboxItemView
            key={item.id}
            item={item}
            sending={props.sending.has(item.id)}
            opening={props.opening.has(item.id)}
            failure={props.failures.get(item.id)}
            onMarkRead={props.onMarkRead}
            onOpen={props.onOpen}
          />
        ))}
      </div>
      {props.olderFailure === undefined ? null : (
        <StateView
          state={props.olderFailure.state}
          {...(props.olderFailure.reference === undefined
            ? {}
            : { reference: props.olderFailure.reference })}
        />
      )}
      {props.hasOlder ? (
        <p>
          <button
            className="secondary"
            type="button"
            data-testid="inbox-older"
            disabled={props.loadingOlder}
            onClick={props.onOlder}
          >
            {INBOX_WORDS.older}
          </button>
        </p>
      ) : null}
    </>
  );
}
