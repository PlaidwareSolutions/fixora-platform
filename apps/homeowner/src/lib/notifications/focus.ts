/**
 * Where focus goes after an inbox action (FIX-HO-017 D-10; review m1; Client Experience Standard
 * section 22). After a recorded "Mark as read" the button is gone, so focus moves to that notice's
 * heading; after "Check for new notifications" the list is replaced, so focus moves to the page
 * heading. Both targets carry `tabIndex={-1}` so they can take focus without joining the tab order.
 * After a "Mark as read" that recorded nothing, focus goes back to that button, or to the notice (or
 * the page heading) where the list read again no longer has it; never away from where the person is.
 */
export const INBOX_HEADING_ID = 'notifications-heading';
export const noticeHeadingId = (notificationId: string): string => `notice-${notificationId}`;

export const markReadId = (notificationId: string): string => `mark-read-${notificationId}`;

export type FocusTarget =
  | { readonly kind: 'notice'; readonly id: string }
  | { readonly kind: 'mark_read'; readonly id: string }
  | { readonly kind: 'heading' }
  | undefined;

interface Focusable {
  focus(): void;
  readonly disabled?: boolean;
}
interface FocusDocument {
  getElementById(id: string): Focusable | null;
  readonly activeElement?: unknown;
  readonly body?: unknown;
}

export function focusTargetId(target: FocusTarget): string | undefined {
  if (target === undefined) return undefined;
  if (target.kind === 'heading') return INBOX_HEADING_ID;
  return target.kind === 'mark_read' ? markReadId(target.id) : noticeHeadingId(target.id);
}

/** Moves focus to the target if it is on the page; answers whether it did. */
export function applyFocus(target: FocusTarget, doc: FocusDocument): boolean {
  const id = focusTargetId(target);
  if (target === undefined || id === undefined) return false;
  let element = doc.getElementById(id);
  if (target.kind === 'mark_read') {
    // the person went on to something else meanwhile
    if (doc.activeElement !== doc.body) return true;
    element ??=
      doc.getElementById(noticeHeadingId(target.id)) ?? doc.getElementById(INBOX_HEADING_ID);
  }
  // a button still switched off cannot take it yet: the next render tries again
  if (element === null || element.disabled === true) return false;
  element.focus();
  return true;
}
