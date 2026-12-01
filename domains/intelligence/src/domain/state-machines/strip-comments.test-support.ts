/**
 * Removes comments from TypeScript source token-wise (test-only): a state machine that tracks string,
 * template and comment contexts, so a line that merely starts with `/*` or `//` inside code, or a
 * comment marker inside a string, cannot hide or reveal text (copied from FIX-FUL-003 via FIX-ECO-003 and FIX-GROW-003, its security
 * review F4). Regular
 * expression literals are not modelled; the scanned sources do not hide a quote in one.
 */
export function stripComments(source: string): string {
  let out = '';
  let i = 0;
  while (i < source.length) {
    const c = source[i] ?? '';
    const n = source[i + 1];
    if (c === '/' && n === '/') {
      while (i < source.length && source[i] !== '\n') i += 1;
    } else if (c === '/' && n === '*') {
      i += 2;
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) i += 1;
      i += 2;
      out += ' ';
    } else if (c === "'" || c === '"' || c === '`') {
      const quote = c;
      out += c;
      i += 1;
      while (i < source.length && source[i] !== quote) {
        if (source[i] === '\\') {
          out += source[i] ?? '';
          i += 1;
        }
        out += source[i] ?? '';
        i += 1;
      }
      out += quote;
      i += 1;
    } else {
      out += c;
      i += 1;
    }
  }
  return out;
}
