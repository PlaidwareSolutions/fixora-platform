import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { Notice } from '../lib/notifications';
import { MainMenu } from './main-menu';
import { NOTIFICATION_WORDS, NoticeCard, NotificationsFrame } from './notifications';

const ORG = '33333333-3333-4333-8333-333333333333';
const NOTICE: Notice = {
  id: '11111111-1111-4111-8111-111111111111',
  notification_type: 'PAYEE_SETUP_REQUESTED',
  message_class: 'TRANSACTIONAL',
  topic: 'account_notices',
  created_at: '2026-12-30T09:59:00.000Z',
  related_record: { type: 'ORGANIZATION', id: ORG },
  subject: 'Payment setup',
  body: 'Somebody asked. <b>Press</b>',
  delivered_at: '2026-12-30T10:00:00.000Z',
  read_at: null,
  version: 3,
};
const card = (over: Partial<Notice> = {}, marked = false, busy = false) =>
  renderToStaticMarkup(
    <NoticeCard
      notice={{ ...NOTICE, ...over }}
      organizationId={ORG}
      marked={marked}
      busy={busy}
      onMarkRead={() => undefined}
    />,
  );
const READ = { read_at: '2026-12-30T11:00:00.000Z' };

describe('a notice in the Contractor app (FIX-CON-013 step d)', () => {
  it('about the company: unread in words, the way on to the payouts page and to support, and can be marked as read', () => {
    const markup = card();
    expect(markup).toContain('>Unread<');
    expect(markup.match(/href="[^"]*"/g)).toEqual(['href="/payouts"', 'href="/support"']);
    expect(markup).toContain('aria-label="Mark as read: Payment setup"');
    expect(markup).toContain(`aria-describedby="notice-${NOTICE.id}-sent"`);
    expect(markup).not.toContain(NOTIFICATION_WORDS.notCompany);
  });

  it('its text is text: markup in it is shown, never used', () => {
    expect(card()).toContain('&lt;b&gt;Press&lt;/b&gt;');
  });

  it('about anything else: the text without any link, saying that it is not about the company', () => {
    for (const related_record of [
      { type: 'APPOINTMENT', id: ORG },
      { type: 'ORGANIZATION', id: NOTICE.id },
      null,
    ]) {
      const markup = card({ related_record });
      expect(markup).not.toContain('href=');
      expect(markup).toContain(NOTIFICATION_WORDS.notCompany);
      expect(markup).toContain('Mark as read');
    }
  });

  it('about the company, of a type this app does not know: no link, and not called somebody else’s', () => {
    const markup = card({ notification_type: 'A_LATER_ONE' });
    expect(markup).not.toContain('href=');
    expect(markup).not.toContain(NOTIFICATION_WORDS.notCompany);
  });

  it('read: no mark and no button; just read here: said once in its place', () => {
    expect(card(READ)).not.toMatch(/Unread|<button|Marked as read/);
    expect(card(READ, true)).toContain(NOTIFICATION_WORDS.marked);
    expect(card({}, true)).not.toContain(NOTIFICATION_WORDS.marked);
  });

  it('while one is being sent the buttons say so, and keep the focus', () => {
    expect(card({}, false, true)).toContain('aria-disabled="true"');
    expect(card({}, false, true)).not.toContain('disabled=""');
  });

  it('a notice without a subject still has a heading', () => {
    expect(card({ subject: null })).toContain('>Notice</h2>');
  });

  it("a technician of the company is refused, and nothing of the server's is mounted", () => {
    const markup = renderToStaticMarkup(
      <NotificationsFrame
        view={{ phase: 'ready', organizationId: ORG, name: 'Acme', role: 'technician' }}
        retry={() => undefined}
      />,
    );
    expect(markup).toContain('data-state="forbidden"');
    expect(markup).not.toContain('Notifications');
  });
});

describe('the unread number in the menu', () => {
  const menu = (unread: number | undefined) =>
    renderToStaticMarkup(
      <MainMenu opened="/dashboard" unread={unread}>
        {null}
      </MainMenu>,
    );
  it('is nothing without an unread notice, and the name of the closed menu says it with one', () => {
    for (const none of [0, undefined]) expect(menu(none)).not.toMatch(/badge|unread/);
    expect(menu(1)).toContain('aria-label="Menu, 1 unread notification"');
    expect(menu(2)).toContain('aria-label="Menu, 2 unread notifications"');
    expect(menu(2)).toContain('aria-hidden="true"> 2<');
  });
});
