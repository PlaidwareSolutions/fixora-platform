/**
 * Where focus goes on the record screens (FIX-HO-016 plan D-14; the FIX-HO-017 D-25 precedent;
 * Client Experience Standard section 22): to the confirm heading when a confirm state opens; back to
 * the control that opened the form after Go back; to the outcome notice after an answer. Targets
 * carry `tabIndex={-1}`.
 */
const safe = (key: string): string => key.replace(/[^a-z0-9-]/g, '-');

export const confirmHeadingId = (form: string): string => `record-confirm-${safe(form)}`;
export const openerId = (form: string): string => `record-open-${safe(form)}`;
export const outcomeId = (list: string): string => `record-outcome-${safe(list)}`;

export type FocusTarget =
  | { readonly kind: 'confirm'; readonly form: string }
  | { readonly kind: 'opener'; readonly form: string }
  | { readonly kind: 'outcome'; readonly list: string }
  | undefined;

export function focusTargetId(target: FocusTarget): string | undefined {
  if (target === undefined) return undefined;
  if (target.kind === 'confirm') return confirmHeadingId(target.form);
  return target.kind === 'opener' ? openerId(target.form) : outcomeId(target.list);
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
