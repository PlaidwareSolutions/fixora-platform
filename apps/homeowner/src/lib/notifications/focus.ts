/**
 * Where focus goes after an inbox action (FIX-HO-017 D-10; review m1; Client Experience Standard
 * section 22). After a recorded "Mark as read" the button is gone, so focus moves to that notice's
 * heading; after "Check for new notifications" the list is replaced, so focus moves to the page
 * heading. Both targets carry `tabIndex={-1}` so they can take focus without joining the tab order.
 */
export const INBOX_HEADING_ID = 'notifications-heading';
export const noticeHeadingId = (notificationId: string): string => `notice-${notificationId}`;

export type FocusTarget =
  { readonly kind: 'notice'; readonly id: string } | { readonly kind: 'heading' } | undefined;

export function focusTargetId(target: FocusTarget): string | undefined {
  if (target === undefined) return undefined;
  return target.kind === 'heading' ? INBOX_HEADING_ID : noticeHeadingId(target.id);
}

/** Moves focus to the target if it is on the page; answers whether it did. */
export function applyFocus(
  target: FocusTarget,
  doc: { getElementById(id: string): { focus(): void } | null },
): boolean {
  const id = focusTargetId(target);
  if (id === undefined) return false;
  const element = doc.getElementById(id);
  if (element === null) return false;
  element.focus();
  return true;
}
