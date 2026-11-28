/**
 * Where focus goes on the preference screen (FIX-HO-017 Part 2, plan D-25; Client Experience
 * Standard section 22): to the confirm state's heading when it opens; after an answer, to the
 * heading of the choice it was about (its control changed or is gone); after Go back, to the control
 * that opened it. Headings carry `tabIndex={-1}`.
 */
export const PREFERENCES_HEADING_ID = 'preferences-heading';
export const CONFIRM_HEADING_ID = 'preference-confirm-heading';
export const choiceHeadingId = (key: string): string => `choice-${key.replace(/[^a-z0-9_]/g, '-')}`;
export const choiceControlId = (key: string): string =>
  `choice-control-${key.replace(/[^a-z0-9_]/g, '-')}`;

export type FocusTarget =
  | { readonly kind: 'confirm' }
  | { readonly kind: 'choice'; readonly key: string }
  | { readonly kind: 'control'; readonly key: string }
  | undefined;

export function focusTargetId(target: FocusTarget): string | undefined {
  if (target === undefined) return undefined;
  if (target.kind === 'confirm') return CONFIRM_HEADING_ID;
  return target.kind === 'choice' ? choiceHeadingId(target.key) : choiceControlId(target.key);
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
