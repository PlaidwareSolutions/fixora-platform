import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { NoticeItem } from '../lib/notifications';
import { ConnectionBannerView } from './connection-banner';
import { NoticesView, TOLD_WORDS } from './notifications';
import { TOUR, TourView } from './tour';

const item = (id: string, over: Partial<NoticeItem> = {}): NoticeItem => ({
  id,
  subject: 'Work completed',
  body: 'You have an update.',
  deliveredAt: '2030-01-05T15:00:00Z',
  unread: true,
  version: 1,
  ...over,
});
const nothing = () => undefined;
const draw = (items: readonly NoticeItem[], over = {}) =>
  renderToStaticMarkup(
    <NoticesView
      items={items}
      busy={false}
      told={undefined}
      hasOlder={false}
      onRead={nothing}
      onReadAll={nothing}
      onOlder={nothing}
      {...over}
    />,
  );
const count = (html: string, text: string) => html.split(text).length - 1;

describe('the notifications page', () => {
  it('empty: says so and leads to where offers and visits are', () => {
    const html = draw([]);
    expect(html).toContain('No notifications');
    expect(html).toContain('href="/offers"');
    expect(html).toContain('href="/schedule"');
  });
  it('unread ones can be marked one by one, and all together from two on', () => {
    const one = draw([item('a'), item('b', { unread: false })]);
    expect(count(one, 'data-testid="notice-read"')).toBe(1);
    expect(one).toContain('1 unread');
    expect(one).not.toContain('Mark all as read');
    expect(draw([item('a'), item('b')])).toContain('Mark all as read');
    expect(draw([item('a', { unread: false })])).toContain('All read');
  });
  it('while older notices are not on the page, nothing is said of all of them', () => {
    const older = { hasOlder: true };
    const none = draw([item('a', { unread: false })], older);
    expect(none).toContain('The ones shown here are read');
    expect(none).not.toContain('All read');
    const two = draw([item('a'), item('b')], older);
    expect(two).toContain('2 unread shown here');
    expect(two).toContain('Mark the ones shown as read');
    expect(two).not.toMatch(/Mark all|All read/);
    expect(TOLD_WORDS.shown).toBe('The ones shown here are marked as read.');
  });
  it('the words of a notice are text, never markup or a link', () => {
    const html = draw([item('a', { body: '<a href="x">Open</a> https://example.test' })]);
    expect(html).toContain('&lt;a href=&quot;x&quot;&gt;');
    expect(html).not.toContain('href="https://example.test"');
  });
});

describe('the line across the page', () => {
  const line = (online: boolean, kept: number, onSync = false) =>
    renderToStaticMarkup(<ConnectionBannerView online={online} kept={kept} onSync={onSync} />);
  it('says nothing while connected with nothing waiting', () => {
    expect(line(true, 0)).not.toMatch(/No connection|saved|line-banner"\s*data-line|class=/);
  });
  it('says there is no connection, and how much waits here, with the way to it', () => {
    expect(line(false, 0)).toContain('No connection.');
    const kept = line(true, 2);
    expect(kept).toContain('2 saved on this device, not confirmed by Fixora yet.');
    expect(kept).toContain('href="/sync"');
    expect(line(true, 2, true)).not.toContain('href="/sync"');
  });
});

describe('the introduction', () => {
  it.each(TOUR.map((page, at) => [page.title, at] as const))('%s', (title, at) => {
    const html = renderToStaticMarkup(<TourView at={at} backHref="/home" onGo={nothing} />);
    expect(html).toContain(title);
    expect(html).toContain(`Page ${String(at + 1)} of ${String(TOUR.length)}`);
    // there is always a way out, and it is a link
    expect(count(html, 'href="/home"')).toBe(1);
    expect(html.includes('tour-next')).toBe(at < TOUR.length - 1);
  });
  it('promises nothing the platform does not do', () => {
    expect(JSON.stringify(TOUR)).not.toMatch(
      /urgent|suggest another|another time|timer|stars?|minutes|hours|phone alert|push|\$/i,
    );
  });
});
