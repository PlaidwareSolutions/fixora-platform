/**
 * The one mark of draft wording a person sees (owner decision 2026-12-26, placeholder wording): the
 * sentence reads as the finished product and ends with this, once per card. It is a note to the
 * reader, never the release control: a draft set stays `NOT_FOR_RELEASE` and every release assertion
 * refuses it, with or without the mark.
 */
export const PLACEHOLDER_MARK = '(Placeholder)';

/** A draft sentence that carries the mark of its card. */
export const draft = (text: string): string => `${text} ${PLACEHOLDER_MARK}`;

/** The same sentence for a card on which another sentence already carries the mark. */
export function withoutMark(text: string): string {
  const mark = ` ${PLACEHOLDER_MARK}`;
  return text.endsWith(mark) ? text.slice(0, -mark.length) : text;
}
