import { describe, expect, it } from 'vitest';

import { INBOX_HEADING_ID, applyFocus, markReadId, noticeHeadingId } from './focus';

/**
 * A minimal document (the app has no DOM library): `getElementById` and `focus()`, with
 * `activeElement` set by `focus()` as a browser does. The real focus is proved in the browser specs.
 */
function fakeDocument(ids: readonly string[]) {
  const doc: {
    activeElement: { id: string } | null;
    getElementById(id: string): { id: string; focus(): void } | null;
  } = {
    activeElement: null,
    getElementById(id) {
      if (!ids.includes(id)) return null;
      const element = {
        id,
        focus() {
          doc.activeElement = element;
        },
      };
      return element;
    },
  };
  return doc;
}

const N1 = '11111111-1111-4111-8111-111111111111';

describe('FIX-HO-017 D-10, review m1: focus after an inbox action', () => {
  it("after a recorded read, focus moves to that notice's heading", () => {
    const doc = fakeDocument([INBOX_HEADING_ID, noticeHeadingId(N1)]);
    expect(applyFocus({ kind: 'notice', id: N1 }, doc)).toBe(true);
    expect(doc.activeElement?.id).toBe(`notice-${N1}`);
  });

  it('after "Check for new notifications", focus moves to the page heading', () => {
    const doc = fakeDocument([INBOX_HEADING_ID, noticeHeadingId(N1)]);
    expect(applyFocus({ kind: 'heading' }, doc)).toBe(true);
    expect(doc.activeElement?.id).toBe('notifications-heading');
  });

  it('after a mark-read that recorded nothing: the button, else the notice, else the page; never away from the person', () => {
    const all = [INBOX_HEADING_ID, noticeHeadingId(N1), markReadId(N1)];
    for (const [ids, expected] of [
      [all, markReadId(N1)],
      [all.slice(0, 2), noticeHeadingId(N1)],
      [all.slice(0, 1), INBOX_HEADING_ID],
    ] as const) {
      let focused: string | undefined;
      const target = {
        activeElement: null,
        body: null,
        getElementById: (id: string) =>
          ids.some((known) => known === id) ? { focus: () => void (focused = id) } : null,
      };
      expect(applyFocus({ kind: 'mark_read', id: N1 }, target)).toBe(true);
      expect(focused).toBe(expected);
      focused = undefined;
      expect(applyFocus({ kind: 'mark_read', id: N1 }, { ...target, activeElement: {} })).toBe(
        true,
      );
      expect(focused).toBeUndefined();
    }
    const off = {
      activeElement: null,
      body: null,
      getElementById: () => ({ focus: () => undefined, disabled: true }),
    };
    expect(applyFocus({ kind: 'mark_read', id: N1 }, off)).toBe(false);
  });

  it('no target, or a target not on the page, moves nothing (the screen tries again next render)', () => {
    const doc = fakeDocument([INBOX_HEADING_ID]);
    expect(applyFocus(undefined, doc)).toBe(false);
    expect(applyFocus({ kind: 'notice', id: N1 }, doc)).toBe(false);
    expect(doc.activeElement).toBe(null);
  });
});
