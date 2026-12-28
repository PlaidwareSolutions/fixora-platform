import type { CommandOutcome } from '@fixora/api-client';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import {
  MAX_BODY,
  MAX_PAGE,
  MAX_SUBJECT,
  type NoticeItem,
  loadNotices,
  loadUnreadCount,
  markRead,
  markResultOf,
  noticePageOf,
  withNewest,
  withOlder,
  withRead,
} from './notifications';

const N1 = '11111111-1111-4111-8111-111111111111';
const N2 = '22222222-2222-4222-8222-222222222222';
const AT = '2030-01-05T15:00:00.000Z';
const raw = (id = N1, over: Record<string, unknown> = {}) => ({
  id,
  notification_type: 'WORK_COMPLETED',
  message_class: 'TRANSACTIONAL',
  topic: null,
  related_record: null,
  subject: 'Work completed',
  body: 'You have an update.',
  created_at: AT,
  delivered_at: AT,
  read_at: null,
  version: 2,
  ...over,
});
const page = (list: unknown[], next: unknown = null) => ({
  notifications: list,
  next_after: next,
});
const item: NoticeItem = {
  id: N1,
  subject: 'Work completed',
  body: 'You have an update.',
  deliveredAt: AT,
  unread: true,
  version: 2,
};

describe('the notices of the signed-in person', () => {
  it('reads only what the page shows; unread is the server’s own word', () => {
    expect(noticePageOf(page([raw(), raw(N2, { read_at: AT })], N2))).toEqual({
      kind: 'notices',
      items: [item, { ...item, id: N2, unread: false }],
      nextAfter: N2,
    });
    expect(noticePageOf(page([]))).toEqual({ kind: 'notices', items: [], nextAfter: null });
  });
  it.each([
    ['no list', {}],
    ['a next that is no id', page([], 'x')],
    ['a notice without a body', page([raw(N1, { body: '' })])],
    ['a notice twice', page([raw(), raw()])],
    ['no version', page([raw(N1, { version: 0 })])],
    ['a read time that is no time', page([raw(N1, { read_at: 'soon' })])],
    ['too many', page(Array.from({ length: MAX_PAGE + 1 }, () => raw()))],
  ])('%s: the page is unreadable, never a shorter list', (_name, body) => {
    expect(noticePageOf(body)).toEqual({ kind: 'unreadable' });
  });
  it('the bounds are the contract’s', () => {
    const contract = readFileSync(
      join(__dirname, '../../../../contracts/api/openapi.yaml'),
      'utf8',
    );
    const notice = contract.slice(contract.indexOf('    InboxNotification:'));
    expect(/subject: \{[^}]*maxLength: (\d+)/.exec(notice)?.[1]).toBe(String(MAX_SUBJECT));
    expect(/body: \{[^}]*maxLength: (\d+)/.exec(notice)?.[1]).toBe(String(MAX_BODY));
    const list = contract.slice(contract.indexOf('    NotificationListResponse:'));
    expect(/maxItems: (\d+)/.exec(list)?.[1]).toBe(String(MAX_PAGE));
  });
  it('the first page sends nothing, an older one where to go on', async () => {
    const call = vi.fn().mockResolvedValue({ ok: true, data: page([]) });
    await loadNotices({ call } as never, null, 'c');
    await loadNotices({ call } as never, N1, 'c');
    expect(call.mock.calls).toEqual([
      ['listNotifications', { query: {}, correlationId: 'c' }],
      ['listNotifications', { query: { after: N1 }, correlationId: 'c' }],
    ]);
  });
  it.each([
    [{ ok: true, data: { unread_count: 3 } }, 3],
    [{ ok: true, data: { unread_count: 0 } }, 0],
    [{ ok: true, data: { unread_count: -1 } }, undefined],
    [{ ok: true, data: { unread_count: '3' } }, undefined],
    [{ ok: false, failure: {} }, undefined],
  ])('the count %j is %s: a failed or odd answer is no number', async (answer, expected) => {
    const call = vi.fn().mockResolvedValue(answer);
    expect(await loadUnreadCount({ call } as never, 'c')).toBe(expected);
  });
  it('marking one read sends the version that was shown, with its own key', async () => {
    const call = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      replayed: false,
      correlationId: 'c',
      data: { notification: { id: N1, read_at: AT, version: 3 } },
    });
    const bound = {
      current: () => true,
      withRenewal: <T>(run: () => Promise<T>) => run(),
    };
    const session = { ...bound, bind: () => bound };
    expect(await markRead({ call } as never, session as never, item)).toBe('read');
    const [operation, input] = call.mock.calls[0] as [string, Record<string, unknown>];
    expect(operation).toBe('markNotificationRead');
    expect(input).toMatchObject({
      params: { notificationId: N1 },
      body: { expected_version: 2 },
    });
    expect(input.idempotencyKey).toEqual(expect.any(String));
  });
  it('an answer about another notice, or a conflict, claims nothing', () => {
    const ok = (data: unknown) => ({ ok: true, data }) as CommandOutcome<unknown>;
    expect(markResultOf(ok({ notification: { id: N2, read_at: AT } }), item)).toBe('changed');
    expect(markResultOf(ok(null), item)).toBe('changed');
    const refused = (state: string) => ({ ok: false, state }) as CommandOutcome<unknown>;
    expect(markResultOf(refused('conflict'), item)).toBe('changed');
    expect(markResultOf(refused('server_error'), item)).toBe('failed');
  });
  it('shows as read what the server recorded, and leaves the rest', () => {
    const two = [item, { ...item, id: N2 }];
    expect(withRead(two, new Set([N2])).map((i) => i.unread)).toEqual([true, false]);
  });
});

describe('the pages of notices put together', () => {
  const of = (id: string, over: Partial<NoticeItem> = {}): NoticeItem => ({ ...item, id, ...over });
  const ids = (items: readonly NoticeItem[]) => items.map((i) => i.id).join('');
  it('a new notice never pushes one that is shown off the page', () => {
    const shown = [of('c'), of('b'), of('a')]; // b ends the newest page of two; a came from an older one
    const next = withNewest(shown, { items: [of('d'), of('c')], nextAfter: 'c' });
    expect(ids(next.items)).toBe('dcba');
    expect(next.fresh).toBe(false);
  });
  it('the newest words win', () => {
    const next = withNewest([of('a')], { items: [of('a', { version: 3 })], nextAfter: null });
    expect(next.items[0]?.version).toBe(3);
  });
  it('with no overlap and more behind it, the newest page starts the list again: no hidden gap', () => {
    const next = withNewest([of('b'), of('a')], { items: [of('z'), of('y')], nextAfter: 'y' });
    expect(ids(next.items)).toBe('zy');
    expect(next.fresh).toBe(true);
  });
  it('an older page follows, and refreshes one already shown', () => {
    const all = withOlder([of('c'), of('b')], [of('b', { version: 9 }), of('a')]);
    expect(ids(all)).toBe('cba');
    expect(all[1]?.version).toBe(9);
  });
});
