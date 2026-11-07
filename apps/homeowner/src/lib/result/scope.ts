/**
 * The reviewer's scope as paragraphs (FIX-HO-007). The scope content is free prose only in the
 * internal alpha (a release composition returns none, A-46); its shape is not part of the contract
 * (`unknown`), so the screen shows the plain-text values of the top level and nothing else: no key,
 * no number, no nested value, never markup (the text is escaped by the renderer).
 */
const MAX_PARAGRAPHS = 20;

export function scopeParagraphs(content: unknown): readonly string[] {
  if (typeof content === 'string') return content.trim() === '' ? [] : [content];
  if (typeof content !== 'object' || content === null || Array.isArray(content)) return [];
  return Object.values(content)
    .filter((value): value is string => typeof value === 'string' && value.trim() !== '')
    .slice(0, MAX_PARAGRAPHS);
}
