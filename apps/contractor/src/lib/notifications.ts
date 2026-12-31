import type { NotificationListResponse } from '@fixora/api-client';

import { ROUTES } from './routes';

/**
 * The notices of the signed-in account (FIX-CON-013 Part 3 step d). The server answers a person their
 * own notices only, whichever app they belong to, and counts them together. Nothing here decides who
 * may read what: it only tells a notice about the company of this screen from every other one.
 */
export type Notice = NotificationListResponse['notifications'][number];

/**
 * Whether a notice is about this very company. Everything else the account has (a booking of the
 * person's own home, another company) has no page in this app and stays text.
 */
export function isAboutCompany(notice: Notice, organizationId: string): boolean {
  const { related_record: record } = notice;
  return record?.type === 'ORGANIZATION' && record.id === organizationId;
}

/** Where a notice about this company leads, by its type; a type this app does not know leads nowhere. */
const PAGES: Readonly<Record<string, { readonly href: string; readonly label: string }>> =
  Object.freeze({
    PAYEE_SETUP_REQUESTED: { href: ROUTES.payouts, label: 'Open your payment setup' },
  });
export function pageFor(notice: Notice, organizationId: string) {
  return isAboutCompany(notice, organizationId) && Object.hasOwn(PAGES, notice.notification_type)
    ? PAGES[notice.notification_type]
    : undefined;
}

/** What the server answered to "Mark as read"; it replaces the listed state only when it is newer. */
export type ReadState = Pick<Notice, 'read_at' | 'version'>;
export function withRead(notice: Notice, read: ReadState | undefined): Notice {
  return read !== undefined && read.version > notice.version
    ? { ...notice, read_at: read.read_at, version: read.version }
    : notice;
}

/** The number beside a name in the menu; nothing at zero or while it is not known. */
export function unreadBadge(
  count: number | undefined,
): { readonly shown: string; readonly words: string } | undefined {
  if (count === undefined || count <= 0) return undefined;
  const shown = count > 99 ? '99+' : String(count);
  return { shown, words: `${shown} unread` };
}

/** A word between the menu and the page. It carries no data: each side asks the server again. */
function createSignal() {
  const listeners = new Set<() => void>();
  return Object.freeze({
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    tell(): void {
      for (const listener of [...listeners]) listener();
    },
  });
}
/** From the page: a notice was marked as read, so the menu reads its number again. */
export const noticesChanged = createSignal();
/** From the menu: its entry was pressed on the page itself, so the page reads its list again. */
export const noticesWanted = createSignal();
