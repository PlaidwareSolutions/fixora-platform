import { describe, expect, it } from 'vitest';

import {
  applyFocus,
  confirmHeadingId,
  fieldId,
  focusTargetId,
  openerId,
  outcomeId,
  reviewId,
} from './focus';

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
    // review m-1 and m-2: the Review button after Go back, the first refused field after Review
    expect(focusTargetId({ kind: 'review', form: 'warranty-new' })).toBe(reviewId('warranty-new'));
    expect(focusTargetId({ kind: 'field', form: 'warranty-new', field: 'endDate' })).toBe(
      'warranty-new-endDate',
    );
    expect(fieldId('maintenance-new', 'description')).toBe('maintenance-new-description');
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
