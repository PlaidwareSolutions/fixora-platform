/**
 * The ZIP list of a coverage change (FIX-MGMT-002 D-7). Presentation help only: the server checks
 * every code again (`HOME_REQUEST_INVALID`) and refuses a ZIP of another region
 * (`HOME_POSTAL_CODE_COVERED`). The contract's item pattern is five digits; a repeated ZIP counts once
 * on the server, so it is shown once here.
 */

/** The contract's item pattern (`UpdateServiceRegionCoverageRequest.postal_codes`). */
export const ZIP = /^[0-9]{5}$/;

export interface ParsedZips {
  /** The valid codes, once each, in ascending order. */
  readonly codes: readonly string[];
  /** Every entry that is not a five-digit ZIP, as typed, once each. */
  readonly invalid: readonly string[];
}

/** Splits on whitespace, commas and semicolons. An empty text is an empty list (it clears coverage). */
export function parseZips(text: string): ParsedZips {
  const entries = text
    .split(/[\s,;]+/)
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '');
  const codes = [...new Set(entries.filter((entry) => ZIP.test(entry)))].sort();
  const invalid = [...new Set(entries.filter((entry) => !ZIP.test(entry)))];
  return { codes, invalid };
}

export interface CoverageChange {
  readonly added: readonly string[];
  readonly removed: readonly string[];
}

/** What a new list adds to and removes from the current one, each in ascending order. */
export function coverageChange(
  current: readonly string[],
  next: readonly string[],
): CoverageChange {
  const before = new Set(current);
  const after = new Set(next);
  return {
    added: [...after].filter((code) => !before.has(code)).sort(),
    removed: [...before].filter((code) => !after.has(code)).sort(),
  };
}

/** The list as one text, one ZIP per line: what the form starts from. */
export const zipText = (codes: readonly string[]): string => [...codes].sort().join('\n');
