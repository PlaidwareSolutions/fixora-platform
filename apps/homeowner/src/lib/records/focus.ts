/**
 * Where focus goes on the record screens (FIX-HO-016 plan D-14; the FIX-HO-017 D-25 precedent;
 * Client Experience Standard section 22): to the confirm heading when a confirm state opens; to the
 * form's Review button after Go back (review m-1); to the first refused field after Review (review
 * m-2); to the control that opened the form after Cancel; to the outcome notice after an answer.
 * Headings and the outcome carry `tabIndex={-1}`.
 */
const safe = (key: string): string => key.replace(/[^a-z0-9-]/g, '-');

export const confirmHeadingId = (form: string): string => `record-confirm-${safe(form)}`;
export const openerId = (form: string): string => `record-open-${safe(form)}`;
export const outcomeId = (list: string): string => `record-outcome-${safe(list)}`;
/** The form's Review button: focus returns here after Go back (review m-1). */
export const reviewId = (form: string): string => `record-review-${safe(form)}`;
/** A form field's input id, as `RecordForm` names it. */
export const fieldId = (form: string, field: string): string => `${form}-${field}`;

export type FocusTarget =
  | { readonly kind: 'confirm'; readonly form: string }
  | { readonly kind: 'opener'; readonly form: string }
  | { readonly kind: 'outcome'; readonly list: string }
  | { readonly kind: 'review'; readonly form: string }
  | { readonly kind: 'field'; readonly form: string; readonly field: string }
  | undefined;

export function focusTargetId(target: FocusTarget): string | undefined {
  if (target === undefined) return undefined;
  switch (target.kind) {
    case 'confirm':
      return confirmHeadingId(target.form);
    case 'opener':
      return openerId(target.form);
    case 'review':
      return reviewId(target.form);
    case 'field':
      return fieldId(target.form, target.field);
    case 'outcome':
      return outcomeId(target.list);
  }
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
