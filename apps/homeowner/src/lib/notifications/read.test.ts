import { describe, expect, it } from 'vitest';

import { doc, schema, validate } from '../property-dashboard/contract-schema.test-support';
import { AT, N1, N2, N3, REC, inboxItem, inboxPage, readAnswer } from './fixtures.test-support';
import {
  MAX_BODY,
  MAX_PAGE,
  MAX_SUBJECT,
  parseInboxPage,
  parseReadAnswer,
  parseUnreadCount,
  shownItems,
} from './read';

const page = (raw: unknown) => {
  const parsed = parseInboxPage(raw);
  if (parsed.kind !== 'page') throw new Error('unreadable');
  return parsed.page;
};

describe('FIX-HO-017 D-3: what the inbox reads', () => {
  it('the fixtures are the published contract', () => {
    expect(validate(schema('NotificationListResponse'), inboxPage([inboxItem(N1)], N1))).toEqual(
      [],
    );
    expect(validate(schema('MarkNotificationReadResponse'), readAnswer(N1))).toEqual([]);
    expect(validate(schema('UnreadNotificationCountResponse'), { unread_count: 3 })).toEqual([]);
  });

  it('holds the bounds to the published contract', () => {
    const item = doc.components.schemas.InboxNotification as unknown as {
      properties: { subject: { maxLength: number }; body: { maxLength: number } };
    };
    const list = doc.components.schemas.NotificationListResponse as unknown as {
      properties: { notifications: { maxItems: number } };
    };
    expect(MAX_SUBJECT).toBe(item.properties.subject.maxLength);
    expect(MAX_BODY).toBe(item.properties.body.maxLength);
    expect(MAX_PAGE).toBe(list.properties.notifications.maxItems);
  });

  it('copies exactly the fields the inbox shows or sends, in the server order', () => {
    const read = page(
      inboxPage([inboxItem(N1), inboxItem(N2, { read_at: AT, subject: null })], N2),
    );
    expect(read.nextAfter).toBe(N2);
    expect(read.items).toEqual([
      {
        id: N1,
        kind: 'WORK_COMPLETED',
        related: { type: 'WORK_ORDER', id: REC },
        subject: 'Work completed',
        body: 'You have an update in Fixora.',
        deliveredAt: AT,
        readAt: null,
        version: 2,
      },
      {
        id: N2,
        kind: 'WORK_COMPLETED',
        related: { type: 'WORK_ORDER', id: REC },
        subject: null,
        body: 'You have an update in Fixora.',
        deliveredAt: AT,
        readAt: AT,
        version: 2,
      },
    ]);
    // the topic is not copied: nothing on the screen depends on it
    expect(JSON.stringify(read)).not.toMatch(/service_updates/);
  });

  it('a notice whose kind is missing or not a code makes the page unreadable', () => {
    for (const kind of [undefined, null, 7, 'work completed'])
      expect(parseInboxPage(inboxPage([inboxItem(N1, { notification_type: kind })])).kind).toBe(
        'unreadable',
      );
  });

  it('a notice with no record is read with none', () => {
    expect(page(inboxPage([inboxItem(N1, { related_record: null })])).items[0]?.related).toBe(null);
  });

  it('any item it cannot read whole makes the whole page unreadable (never a silent drop)', () => {
    const bad: Record<string, unknown>[] = [
      { id: 'not-a-uuid' },
      { body: '' },
      { body: '   ' },
      { body: 'x'.repeat(MAX_BODY + 1) },
      { subject: 'x'.repeat(MAX_SUBJECT + 1) },
      { subject: 7 },
      { delivered_at: 'yesterday' },
      { read_at: 'soon' },
      { version: 0 },
      { version: 1.5 },
      { related_record: { type: 'work order', id: REC } },
      { related_record: { type: 'WORK_ORDER', id: 'x' } },
      { related_record: 'WORK_ORDER' },
    ];
    for (const over of bad) {
      expect(
        parseInboxPage(inboxPage([inboxItem(N1), inboxItem(N2, over)])),
        JSON.stringify(over),
      ).toEqual({
        kind: 'unreadable',
      });
    }
    expect(parseInboxPage(inboxPage([inboxItem(N1), inboxItem(N1)]))).toEqual({
      kind: 'unreadable',
    });
    expect(parseInboxPage(inboxPage([inboxItem(N1)], 'x'))).toEqual({ kind: 'unreadable' });
    expect(parseInboxPage({ notifications: 'x', next_after: null })).toEqual({
      kind: 'unreadable',
    });
    expect(
      parseInboxPage(
        inboxPage(
          Array.from({ length: MAX_PAGE + 1 }, (_, i) =>
            inboxItem(`${N3.slice(0, -2)}${String(10 + i)}`),
          ),
        ),
      ),
    ).toEqual({ kind: 'unreadable' });
    expect(parseInboxPage(null)).toEqual({ kind: 'unreadable' });
  });

  it('a read answer is read only for the notice it was sent for', () => {
    expect(parseReadAnswer(readAnswer(N1, 4), N1)).toEqual({ id: N1, readAt: AT, version: 4 });
    expect(parseReadAnswer(readAnswer(N2), N1)).toBeUndefined();
    expect(
      parseReadAnswer({ notification: { id: N1, read_at: null, version: 3 } }, N1),
    ).toBeUndefined();
    expect(parseReadAnswer({}, N1)).toBeUndefined();
  });

  it('the unread count is the server number or nothing', () => {
    expect(parseUnreadCount({ unread_count: 0 })).toBe(0);
    expect(parseUnreadCount({ unread_count: 12 })).toBe(12);
    expect(parseUnreadCount({ unread_count: -1 })).toBeUndefined();
    expect(parseUnreadCount({ unread_count: '2' })).toBeUndefined();
    expect(parseUnreadCount(null)).toBeUndefined();
  });
});

describe('FIX-HO-017 D-8: the items shown', () => {
  const one = page(inboxPage([inboxItem(N1), inboxItem(N2)])).items;
  const older = page(inboxPage([inboxItem(N2), inboxItem(N3)])).items;

  it('page one, then the older pages not on page one, in the server order', () => {
    expect(shownItems(one, older, new Map()).map((i) => i.id)).toEqual([N1, N2, N3]);
  });

  it('a mark-read answer replaces its notice only when it is newer than the listed version', () => {
    const answers = new Map([[N2, { id: N2, readAt: AT, version: 3 }]]);
    const shown = shownItems(one, [], answers);
    expect(shown[1]).toMatchObject({ id: N2, readAt: AT, version: 3 });
    expect(shown[0]).toMatchObject({ id: N1, readAt: null, version: 2 });
    const stale = new Map([[N2, { id: N2, readAt: AT, version: 2 }]]);
    expect(shownItems(one, [], stale)[1]).toMatchObject({ readAt: null, version: 2 });
  });
});
