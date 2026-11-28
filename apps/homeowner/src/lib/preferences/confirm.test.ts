import { describe, expect, it } from 'vitest';

import { confirmHolds, offeredChange } from './confirm';
import type { Choice } from './read';

const choice = (over: Partial<Choice> = {}): Choice => ({
  channel: 'in_app',
  topic: 'service_updates',
  enabled: false,
  canEnable: true,
  ...over,
});

describe('FIX-HO-017 Part 2 D-20: the in-place confirm state', () => {
  it('a control offers only what the server offers: off when on; on only when can_enable', () => {
    expect(offeredChange(choice({ enabled: true }))).toEqual({
      channel: 'in_app',
      topic: 'service_updates',
      enabled: false,
    });
    expect(offeredChange(choice())).toMatchObject({ enabled: true });
    expect(offeredChange(choice({ canEnable: false }))).toBeUndefined();
    // OD-ENG-002-02 placeholder A: switching off is offered whatever can_enable says
    expect(offeredChange(choice({ enabled: true, canEnable: false }))).toMatchObject({
      enabled: false,
    });
  });

  it('holds while the latest read still shows the choice at the other value', () => {
    const on = { channel: 'in_app', topic: 'service_updates', enabled: true };
    expect(confirmHolds(on, [choice()])).toBe(true);
    expect(confirmHolds({ ...on, enabled: false }, [choice({ enabled: true })])).toBe(true);
  });

  it('closes when the choice is gone, already at that value, or can no longer be switched on', () => {
    const on = { channel: 'in_app', topic: 'service_updates', enabled: true };
    expect(confirmHolds(on, undefined)).toBe(false);
    expect(confirmHolds(on, [])).toBe(false);
    expect(confirmHolds(on, [choice({ topic: 'account_notices' })])).toBe(false);
    expect(confirmHolds(on, [choice({ channel: 'other' })])).toBe(false);
    expect(confirmHolds(on, [choice({ enabled: true })])).toBe(false);
    expect(confirmHolds(on, [choice({ canEnable: false })])).toBe(false);
  });
});
