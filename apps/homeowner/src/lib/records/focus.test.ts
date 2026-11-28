import { describe, expect, it } from 'vitest';

import { applyFocus, confirmHeadingId, focusTargetId, openerId, outcomeId } from './focus';

describe('FIX-HO-016 D-14: focus after each step', () => {
  it('names the confirm heading, the opener and the outcome, with safe ids', () => {
    expect(focusTargetId({ kind: 'confirm', form: 'warranty-new' })).toBe(
      confirmHeadingId('warranty-new'),
    );
    expect(focusTargetId({ kind: 'opener', form: 'warranty-new' })).toBe(openerId('warranty-new'));
    expect(focusTargetId({ kind: 'outcome', list: 'warranty-home' })).toBe(
      outcomeId('warranty-home'),
    );
    expect(outcomeId('a b"c')).toBe('record-outcome-a-b-c');
    expect(focusTargetId(undefined)).toBeUndefined();
  });

  it('focuses the element when it is on the page, and says whether it did', () => {
    const focused: string[] = [];
    const doc = {
      getElementById: (id: string) =>
        id === outcomeId('x') ? { focus: () => focused.push(id) } : null,
    };
    expect(applyFocus({ kind: 'outcome', list: 'x' }, doc)).toBe(true);
    expect(applyFocus({ kind: 'opener', form: 'y' }, doc)).toBe(false);
    expect(focused).toEqual([outcomeId('x')]);
  });
});
