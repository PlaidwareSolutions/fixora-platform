import { serverHeldText } from '../text-bound';

/**
 * What the homeowner's inbox reads of Engagement (FIX-HO-017 D-3): field allowlists over
 * `NotificationListResponse`, `MarkNotificationReadResponse` and `UnreadNotificationCountResponse`.
 * Only the fields the inbox shows or sends leave this module; nothing is computed (unread is the
 * server's `read_at === null`). An item that cannot be read whole makes the whole page unreadable:
 * a notice is never dropped from a person's inbox silently.
 */

/** The contract's bounds (`InboxNotification.subject` and `.body`, `maxLength`); `read.test.ts` holds them EQUAL to the contract. */
export const MAX_SUBJECT = 200;
export const MAX_BODY = 4000;
/** The contract's page bound (`NotificationListResponse.notifications`, `maxItems`). */
export const MAX_PAGE = 50;

type Raw = Record<string, unknown>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
const isRecord = (value: unknown): value is Raw =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const own = (from: Raw, key: string): unknown => (Object.hasOwn(from, key) ? from[key] : undefined);
const isId = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);
const isInstant = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 40 && !Number.isNaN(Date.parse(value));
const isVersion = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1;

export interface RelatedRecord {
  readonly type: string;
  readonly id: string;
}

export interface InboxItem {
  readonly id: string;
  /** The server's code of what the notice is about, for the inbox's own words (`words.ts`). */
  readonly kind: string;
  readonly related: RelatedRecord | null;
  /** The template's one-line subject, or null when the template has none. */
  readonly subject: string | null;
  readonly body: string;
  readonly deliveredAt: string;
  /** Null while unread, as the server holds it. */
  readonly readAt: string | null;
  readonly version: number;
}

export interface InboxPage {
  readonly items: readonly InboxItem[];
  /** The id to send as `after` for the next (older) page; null on the last page. */
  readonly nextAfter: string | null;
}

export type ParsedPage =
  { readonly kind: 'page'; readonly page: InboxPage } | { readonly kind: 'unreadable' };

function readRelated(raw: unknown): RelatedRecord | null | undefined {
  if (raw === null) return null;
  if (!isRecord(raw)) return undefined;
  const type = own(raw, 'type');
  const id = own(raw, 'id');
  if (typeof type !== 'string' || !CODE.test(type) || !isId(id)) return undefined;
  return Object.freeze({ type, id });
}

function readItem(raw: unknown): InboxItem | undefined {
  if (!isRecord(raw)) return undefined;
  const id = own(raw, 'id');
  const kind = own(raw, 'notification_type');
  const related = readRelated(own(raw, 'related_record'));
  const rawSubject = own(raw, 'subject');
  const subject = rawSubject === null ? null : serverHeldText(rawSubject, MAX_SUBJECT);
  const body = serverHeldText(own(raw, 'body'), MAX_BODY);
  const deliveredAt = own(raw, 'delivered_at');
  const readAt = own(raw, 'read_at');
  const version = own(raw, 'version');
  if (
    !isId(id) ||
    typeof kind !== 'string' ||
    !CODE.test(kind) ||
    related === undefined ||
    subject === undefined ||
    body === undefined ||
    !isInstant(deliveredAt) ||
    !(readAt === null || isInstant(readAt)) ||
    !isVersion(version)
  ) {
    return undefined;
  }
  return Object.freeze({ id, kind, related, subject, body, deliveredAt, readAt, version });
}

/** `listNotifications`'s `data`: the page, or unreadable when any part cannot be read whole. */
export function parseInboxPage(raw: unknown): ParsedPage {
  if (!isRecord(raw)) return { kind: 'unreadable' };
  const list = own(raw, 'notifications');
  const next = own(raw, 'next_after');
  if (!Array.isArray(list) || list.length > MAX_PAGE) return { kind: 'unreadable' };
  if (!(next === null || isId(next))) return { kind: 'unreadable' };
  const items: InboxItem[] = [];
  const seen = new Set<string>();
  for (const entry of list as unknown[]) {
    const item = readItem(entry);
    if (item === undefined || seen.has(item.id.toLowerCase())) return { kind: 'unreadable' };
    seen.add(item.id.toLowerCase());
    items.push(item);
  }
  return {
    kind: 'page',
    page: Object.freeze({ items: Object.freeze(items), nextAfter: next }),
  };
}

/** What `markNotificationRead` answered for one notice: its id, read time and new version. */
export interface ReadAnswer {
  readonly id: string;
  readonly readAt: string;
  readonly version: number;
}

/** `markNotificationRead`'s `data`, for the notice it was sent for; undefined when it names another or cannot be read. */
export function parseReadAnswer(raw: unknown, notificationId: string): ReadAnswer | undefined {
  if (!isRecord(raw)) return undefined;
  const n = own(raw, 'notification');
  if (!isRecord(n)) return undefined;
  const id = own(n, 'id');
  const readAt = own(n, 'read_at');
  const version = own(n, 'version');
  if (!isId(id) || id.toLowerCase() !== notificationId.toLowerCase()) return undefined;
  if (!isInstant(readAt) || !isVersion(version)) return undefined;
  return Object.freeze({ id, readAt, version });
}

/** `getUnreadNotificationCount`'s `data`: the count, or undefined when it cannot be read. */
export function parseUnreadCount(raw: unknown): number | undefined {
  if (!isRecord(raw)) return undefined;
  const count = own(raw, 'unread_count');
  return typeof count === 'number' && Number.isSafeInteger(count) && count >= 0 ? count : undefined;
}

/**
 * The items shown (D-8): page one, then the older pages not already on page one, each replaced by
 * the server's mark-read answer for it when that answer is newer than the listed version.
 */
export function shownItems(
  pageOne: readonly InboxItem[],
  older: readonly InboxItem[],
  answers: ReadonlyMap<string, ReadAnswer>,
): readonly InboxItem[] {
  const onPageOne = new Set(pageOne.map((item) => item.id.toLowerCase()));
  const all = [...pageOne, ...older.filter((item) => !onPageOne.has(item.id.toLowerCase()))];
  return all.map((item) => {
    const answer = answers.get(item.id.toLowerCase());
    return answer !== undefined && answer.version > item.version
      ? Object.freeze({ ...item, readAt: answer.readAt, version: answer.version })
      : item;
  });
}
