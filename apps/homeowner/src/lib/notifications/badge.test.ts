import { describe, expect, it } from 'vitest';

import { badgeView } from './badge';
import { createInboxSignal } from './inbox-signal';

describe('FIX-HO-017 D-7: the badge', () => {
  it("shows the server's count above zero, inside the link's accessible name", () => {
    expect(badgeView(3)).toEqual({ shown: '3', label: 'Notifications, 3 unread' });
  });

  it('shows no number for zero, an unknown count or one that cannot be a count', () => {
    for (const count of [0, undefined, -1, 1.5, Number.NaN]) {
      expect(badgeView(count)).toEqual({ shown: null, label: 'Notifications' });
    }
  });

  it('the inbox signal reaches every listener until it unsubscribes, and carries no data', () => {
    const signal = createInboxSignal();
    const heard: unknown[][] = [];
    const off = signal.subscribe((...args: unknown[]) => {
      heard.push(args);
    });
    signal.changed();
    off();
    signal.changed();
    expect(heard).toEqual([[]]);
  });
});
