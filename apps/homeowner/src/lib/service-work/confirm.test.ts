import { describe, expect, it } from 'vitest';

import { confirmHolds, sameChange } from './confirm';
import type { ChangeView, PendingChangeView } from './read';

const change: PendingChangeView = {
  id: '88888888-8888-4888-8888-888888888888',
  version: 2,
  requestedAt: '2030-03-01T15:30:00.000Z',
  baseText: 'a',
  proposedId: '77777777-7777-4777-8777-777777777772',
  proposedText: 'b',
};
const view = (over: Partial<ChangeView> = {}): ChangeView => ({
  outcome: 'change_waiting',
  pending: change,
  canApprove: true,
  canReject: true,
  ...over,
});

describe('review note-7: the confirm state holds only for the change it names', () => {
  it('holds while the same change (id, version, proposal) is shown and the answer is offered', () => {
    expect(confirmHolds({ answer: 'approve', change }, view())).toBe(true);
    expect(confirmHolds({ answer: 'reject', change }, view())).toBe(true);
  });

  it('closes on another change, a new version or proposal, no change, or an answer no longer offered', () => {
    const c = { answer: 'approve', change } as const;
    expect(
      confirmHolds(c, view({ pending: { ...change, id: '99999999-9999-4999-8999-999999999999' } })),
    ).toBe(false);
    expect(confirmHolds(c, view({ pending: { ...change, version: 3 } }))).toBe(false);
    expect(confirmHolds(c, view({ pending: { ...change, proposedId: change.id } }))).toBe(false);
    expect(confirmHolds(c, view({ pending: null }))).toBe(false);
    expect(confirmHolds(c, undefined)).toBe(false);
    expect(confirmHolds(c, view({ canApprove: false }))).toBe(false);
    expect(confirmHolds({ answer: 'reject', change }, view({ canReject: false }))).toBe(false);
    expect(sameChange(change, { ...change, baseText: 'other words' })).toBe(true);
  });
});
