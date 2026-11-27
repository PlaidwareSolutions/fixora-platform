import { describe, expect, it } from 'vitest';

import { INBOX_HEADING_ID, applyFocus, noticeHeadingId } from './focus';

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

  it('no target, or a target not on the page, moves nothing (the screen tries again next render)', () => {
    const doc = fakeDocument([INBOX_HEADING_ID]);
    expect(applyFocus(undefined, doc)).toBe(false);
    expect(applyFocus({ kind: 'notice', id: N1 }, doc)).toBe(false);
    expect(doc.activeElement).toBe(null);
  });
});
