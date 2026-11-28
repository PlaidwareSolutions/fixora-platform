import { describe, expect, it } from 'vitest';

import {
  CONFIRM_HEADING_ID,
  applyFocus,
  choiceControlId,
  choiceHeadingId,
  focusTargetId,
} from './focus';

/** A minimal document whose elements record focus (the app has no DOM library). */
function doc(ids: readonly string[]) {
  let active: string | undefined;
  return {
    getElementById: (id: string) =>
      ids.includes(id)
        ? {
            focus: () => {
              active = id;
            },
          }
        : null,
    active: () => active,
  };
}

describe('FIX-HO-017 Part 2 D-25: focus follows the action', () => {
  it('to the confirm heading, the choice heading after an answer, the control after Go back', () => {
    const key = 'in_app:service_updates';
    expect(focusTargetId({ kind: 'confirm' })).toBe(CONFIRM_HEADING_ID);
    expect(focusTargetId({ kind: 'choice', key })).toBe(choiceHeadingId(key));
    expect(focusTargetId({ kind: 'control', key })).toBe(choiceControlId(key));
    expect(choiceHeadingId(key)).toBe('choice-in_app-service_updates');
    const d = doc([choiceHeadingId(key)]);
    expect(applyFocus({ kind: 'choice', key }, d)).toBe(true);
    expect(d.active()).toBe(choiceHeadingId(key));
  });

  it('no target, or a target not on the page, moves nothing', () => {
    const d = doc([]);
    expect(applyFocus(undefined, d)).toBe(false);
    expect(applyFocus({ kind: 'confirm' }, d)).toBe(false);
    expect(d.active()).toBeUndefined();
  });
});
