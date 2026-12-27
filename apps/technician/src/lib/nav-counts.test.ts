import { describe, expect, it, vi } from 'vitest';

import { NO_COUNTS, countView, createNavCounts } from './nav-counts';
import { type OfferInbox, openCount } from './offers';

describe('the numbers in the menu', () => {
  it('draws nothing for none, for an unknown count and for one that is no count', () => {
    for (const count of [undefined, 0, -1, 1.5, Number.NaN])
      expect(countView(count, 'open', 'open')).toBeUndefined();
  });
  it('says the whole number and draws a short one', () => {
    expect(countView(1, 'visit', 'visits')).toEqual({ shown: '1', said: '1 visit' });
    expect(countView(9, 'open', 'open')).toEqual({ shown: '9', said: '9 open' });
    expect(countView(12, 'unread', 'unread')).toEqual({ shown: '9+', said: '12 unread' });
  });
  it('tells who listens only when a number changed, and forgets both at the end', () => {
    const store = createNavCounts();
    const heard = vi.fn();
    const stop = store.subscribe(heard);
    store.set({ unread: 2 });
    store.set({ unread: 2 });
    expect(heard).toHaveBeenCalledTimes(1);
    store.set({ offers: 1 });
    expect(store.get()).toEqual({ unread: 2, offers: 1 });
    store.clear();
    expect(store.get()).toEqual(NO_COUNTS);
    stop();
    store.set({ offers: 4 });
    expect(heard).toHaveBeenCalledTimes(3);
  });
  it('counts only the offers that are open now; a refused list is no number', () => {
    const offer = (id: string, state: string, expiresAt: string | null) => ({
      id,
      state,
      expiresAt,
      tradeCode: 'HVAC',
      postalCode: null,
      windows: [],
    });
    const now = Date.parse('2030-01-05T15:00:00Z');
    const inbox: OfferInbox = {
      kind: 'offers',
      offers: [
        offer('a', 'OFFERED', '2030-01-05T16:00:00Z'),
        offer('b', 'OFFERED', '2030-01-05T14:00:00Z'),
        offer('c', 'DECLINED', null),
      ],
    };
    expect(openCount(inbox, now)).toBe(1);
    expect(openCount({ kind: 'refused' }, now)).toBeUndefined();
  });
});
