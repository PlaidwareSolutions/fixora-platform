import type { ApiClient, ApiResult, CommandOutcome } from '@fixora/api-client';

import { type SendSession, runBound } from './owner';
import { serverHeldText } from './text-bound';

/**
 * The person's own notices, as Engagement holds them (FIX-ENG-002): the list, how many are unread and
 * marking one read. The three reads and writes are for any signed-in person and are self-scoped by
 * the server. Only the fields the page shows or sends leave this module; unread is the server's
 * `read_at === null`. A page with a notice that cannot be read whole is unreadable: a notice is never
 * left out without a word. Fixora writes the words of a notice; they are shown as plain text.
 *
 * Fixora has no notices of its own for technicians yet, so this list is usually empty, and the page
 * says so plainly.
 */
export const NOTIFICATION_OPERATIONS = Object.freeze([
  'listNotifications',
  'getUnreadNotificationCount',
  'markNotificationRead',
] as const);

/** The contract's bounds (`notifications.test.ts` holds them equal to it). */
export const MAX_SUBJECT = 200;
export const MAX_BODY = 4000;
export const MAX_PAGE = 50;

type Caller = Pick<ApiClient, 'call'>;
type Raw = Record<string, unknown>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isRecord = (value: unknown): value is Raw =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const own = (from: Raw, key: string): unknown => (Object.hasOwn(from, key) ? from[key] : undefined);
const isId = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);
const isInstant = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 40 && !Number.isNaN(Date.parse(value));
const isVersion = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1;

export interface NoticeItem {
  readonly id: string;
  /** The one-line subject, or null when the notice has none. */
  readonly subject: string | null;
  readonly body: string;
  readonly deliveredAt: string;
  readonly unread: boolean;
  readonly version: number;
}

export type NoticePage =
  | {
      readonly kind: 'notices';
      readonly items: readonly NoticeItem[];
      /** The id to send for the next, older page; null on the last one. */
      readonly nextAfter: string | null;
    }
  | { readonly kind: 'unreadable' };

function itemOf(raw: unknown): NoticeItem | undefined {
  if (!isRecord(raw)) return undefined;
  const id = own(raw, 'id');
  const rawSubject = own(raw, 'subject');
  const subject = rawSubject === null ? null : serverHeldText(rawSubject, MAX_SUBJECT);
  const body = serverHeldText(own(raw, 'body'), MAX_BODY);
  const deliveredAt = own(raw, 'delivered_at');
  const readAt = own(raw, 'read_at');
  const version = own(raw, 'version');
  if (
    !isId(id) ||
    subject === undefined ||
    body === undefined ||
    !isInstant(deliveredAt) ||
    !(readAt === null || isInstant(readAt)) ||
    !isVersion(version)
  ) {
    return undefined;
  }
  return Object.freeze({ id, subject, body, deliveredAt, unread: readAt === null, version });
}

export function noticePageOf(raw: unknown): NoticePage {
  if (!isRecord(raw)) return { kind: 'unreadable' };
  const list = own(raw, 'notifications');
  const next = own(raw, 'next_after');
  if (!Array.isArray(list) || list.length > MAX_PAGE || !(next === null || isId(next))) {
    return { kind: 'unreadable' };
  }
  const items: NoticeItem[] = [];
  const seen = new Set<string>();
  for (const entry of list as unknown[]) {
    const item = itemOf(entry);
    if (item === undefined || seen.has(item.id.toLowerCase())) return { kind: 'unreadable' };
    seen.add(item.id.toLowerCase());
    items.push(item);
  }
  return Object.freeze({ kind: 'notices', items: Object.freeze(items), nextAfter: next });
}

/**
 * The newest page put on top of what is already shown: its own words win, and a notice that was on
 * the page stays there when newer ones push it out of the newest page. When nothing of the two
 * overlaps and older ones exist, notices in between may be missing, so the newest page starts the
 * list again (`fresh`) rather than hide a gap.
 */
export function withNewest(
  shown: readonly NoticeItem[],
  newest: { readonly items: readonly NoticeItem[]; readonly nextAfter: string | null },
): { readonly items: readonly NoticeItem[]; readonly fresh: boolean } {
  const ids = new Set(newest.items.map((item) => item.id));
  const overlaps = shown.some((item) => ids.has(item.id));
  if (shown.length === 0 || (!overlaps && newest.nextAfter !== null)) {
    return { items: newest.items, fresh: true };
  }
  return { items: [...newest.items, ...shown.filter((item) => !ids.has(item.id))], fresh: false };
}

/** An older page put behind what is shown; one already shown takes the words just read. */
export function withOlder(
  shown: readonly NoticeItem[],
  older: readonly NoticeItem[],
): readonly NoticeItem[] {
  const read = new Map(older.map((item) => [item.id, item]));
  const known = new Set(shown.map((item) => item.id));
  return [
    ...shown.map((item) => read.get(item.id) ?? item),
    ...older.filter((item) => !known.has(item.id)),
  ];
}

/** One page, newest first: the first one sends nothing, an older one sends where to go on. */
export async function loadNotices(
  api: Caller,
  after: string | null,
  correlationId: string,
): Promise<ApiResult<NoticePage>> {
  const answer = await api.call('listNotifications', {
    query: after === null ? {} : { after },
    correlationId,
  });
  return answer.ok ? { ...answer, data: noticePageOf(answer.data) } : answer;
}

/** How many are unread, or undefined when the server did not say so in a form this app can read. */
export async function loadUnreadCount(
  api: Caller,
  correlationId: string,
): Promise<number | undefined> {
  const answer = await api.call('getUnreadNotificationCount', { correlationId });
  if (!answer.ok || !isRecord(answer.data)) return undefined;
  const count = own(answer.data, 'unread_count');
  return typeof count === 'number' && Number.isSafeInteger(count) && count >= 0 ? count : undefined;
}

/** `read`: the server recorded it. `changed`: it was changed meanwhile, so the list is read again. */
export type MarkResult = 'read' | 'changed' | 'failed';

export function markResultOf(outcome: CommandOutcome<unknown>, item: NoticeItem): MarkResult {
  if (!outcome.ok) return outcome.state === 'conflict' ? 'changed' : 'failed';
  const notice = isRecord(outcome.data) ? own(outcome.data, 'notification') : undefined;
  const id = isRecord(notice) ? own(notice, 'id') : undefined;
  const readAt = isRecord(notice) ? own(notice, 'read_at') : undefined;
  // an answer about another notice claims nothing here
  return isId(id) && id.toLowerCase() === item.id.toLowerCase() && isInstant(readAt)
    ? 'read'
    : 'changed';
}

export async function markRead(
  api: Caller,
  session: SendSession,
  item: NoticeItem,
): Promise<MarkResult> {
  const outcome = await runBound(session, (intent) =>
    api.call('markNotificationRead', {
      params: { notificationId: item.id },
      body: { expected_version: item.version },
      idempotencyKey: intent.idempotencyKey,
      correlationId: intent.correlationId,
    }),
  );
  return markResultOf(outcome, item);
}

/** The items with the ones the server just recorded shown as read, until the next read of the list. */
export function withRead(
  items: readonly NoticeItem[],
  read: ReadonlySet<string>,
): readonly NoticeItem[] {
  return items.map((item) =>
    item.unread && read.has(item.id) ? Object.freeze({ ...item, unread: false }) : item,
  );
}
