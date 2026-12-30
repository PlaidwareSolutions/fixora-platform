/**
 * Plain words for what the server sends as data (Client Standard section 24): closed codes.
 * Times are the staff shell's (`whenText`, `When`).
 * Presentation only; what is sent back to the server is never taken from here.
 */

/**
 * A closed code as words: `NO_ELIGIBLE_TECHNICIAN` reads "No eligible technician". A short single
 * word is an abbreviation (`HVAC`) and stays as it is; so does anything that is no code.
 */
export function readableCode(code: string): string {
  if (!/^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$/.test(code)) return code;
  if (!code.includes('_') && code.length <= 4) return code;
  return readableStatus(code);
}

/** The same for a record's status, which is never an abbreviation: `OPEN` reads "Open". */
export function readableStatus(code: string): string {
  if (!/^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$/.test(code)) return code;
  const words = code.toLowerCase().split('_').join(' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}
