/**
 * The contract's code pattern for a trade, a skill and a retirement reason
 * (`CreateTradeRequest.trade_code`, `CreateSkillRequest.skill_code`, `RetireReferenceRequest.reason_code`):
 * opaque, upper case, a letter first, at most 64 characters. Checked here so an invalid code is never
 * sent; the server checks it again. Nothing is changed for the person (no upper-casing): what is
 * confirmed is exactly what was typed, because a code cannot be corrected.
 */
export const CODE = /^[A-Z][A-Z0-9_]{0,63}$/;

export const isCode = (value: string): boolean => CODE.test(value);

/** Why a typed code is refused, in plain words, or `undefined` when it matches. */
export function codeProblem(value: string): string | undefined {
  if (value === '') return undefined;
  if (isCode(value)) return undefined;
  if (value.length > 64) return 'A code has at most 64 characters.';
  if (/[a-z]/.test(value)) return 'A code is upper case: use capital letters.';
  if (/\s/.test(value)) return 'A code has no spaces: use an underscore.';
  if (!/^[A-Z]/.test(value)) return 'A code starts with a capital letter.';
  return 'A code has capital letters, digits and underscores only.';
}
