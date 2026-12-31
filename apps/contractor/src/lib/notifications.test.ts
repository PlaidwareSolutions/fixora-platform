import { describe, expect, it, vi } from 'vitest';

import {
  type Notice,
  isAboutCompany,
  noticesChanged,
  pageFor,
  unreadBadge,
  withRead,
} from './notifications';

const ORG = '33333333-3333-4333-8333-333333333333';
const OTHER = '44444444-4444-4444-8444-444444444444';
const notice = (over: Partial<Notice> = {}): Notice => ({
  id: '11111111-1111-4111-8111-111111111111',
  notification_type: 'PAYEE_SETUP_REQUESTED',
  message_class: 'TRANSACTIONAL',
  topic: 'account_notices',
  created_at: '2026-12-30T09:59:00.000Z',
  related_record: { type: 'ORGANIZATION', id: ORG },
  subject: 'Payment setup',
  body: 'Somebody asked.',
  delivered_at: '2026-12-30T10:00:00.000Z',
  read_at: null,
  version: 3,
  ...over,
});

describe('the notices of an administrator (FIX-CON-013 step d)', () => {
  it('only a notice about this very company is one of the company', () => {
    expect(isAboutCompany(notice(), ORG)).toBe(true);
    expect(
      isAboutCompany(notice({ related_record: { type: 'ORGANIZATION', id: OTHER } }), ORG),
    ).toBe(false);
    // a homeowner's record, also where its id happens to be the company's
    for (const type of ['APPOINTMENT', 'SERVICE_REQUEST', 'WORK_ORDER', 'A_LATER_ONE']) {
      expect(isAboutCompany(notice({ related_record: { type, id: ORG } }), ORG), type).toBe(false);
    }
    expect(isAboutCompany(notice({ related_record: null }), ORG)).toBe(false);
  });

  it('only its known type leads to a page, and only for this company', () => {
    expect(pageFor(notice(), ORG)?.href).toBe('/payouts');
    expect(pageFor(notice({ notification_type: 'A_LATER_ONE' }), ORG)).toBeUndefined();
    expect(pageFor(notice({ notification_type: 'constructor' }), ORG)).toBeUndefined();
    expect(pageFor(notice(), OTHER)).toBeUndefined();
  });

  it("the server's answer replaces the listed state only when it is newer", () => {
    const read = { read_at: '2026-12-30T11:00:00.000Z', version: 4 };
    expect(withRead(notice(), read)).toMatchObject(read);
    expect(withRead(notice({ version: 4 }), read).read_at).toBeNull();
    expect(withRead(notice(), undefined)).toEqual(notice());
  });

  it('a number is shown only above zero, and the words say the same one', () => {
    expect(unreadBadge(undefined)).toBeUndefined();
    expect(unreadBadge(0)).toBeUndefined();
    expect(unreadBadge(1)).toEqual({ shown: '1', words: '1 unread' });
    expect(unreadBadge(120)).toEqual({ shown: '99+', words: '99+ unread' });
  });

  it('tells whoever listens, until they stop', () => {
    const heard = vi.fn();
    const stop = noticesChanged.subscribe(heard);
    noticesChanged.tell();
    stop();
    noticesChanged.tell();
    expect(heard).toHaveBeenCalledTimes(1);
  });
});
