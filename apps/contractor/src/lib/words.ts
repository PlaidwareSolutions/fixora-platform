/**
 * A code of the platform as words. A code this app knows has its usual name; any other is only spelled
 * out (underscores to spaces, the first letter a capital), so nothing is guessed about what it means
 * and a new code still reads as words. The code itself stays in the data that is sent.
 */
const KNOWN: Readonly<Record<string, string>> = Object.freeze({
  GENERAL_LIABILITY: 'General liability insurance',
  WORKERS_COMP: "Workers' compensation insurance",
  WORKERS_COMPENSATION: "Workers' compensation insurance",
});

/** Words written in capitals, and the spelling this app uses for a licence. */
const SPELLED: Readonly<Record<string, string>> = Object.freeze({
  hvac: 'HVAC',
  id: 'ID',
  zip: 'ZIP',
  license: 'licence',
});

export function codeWords(code: string): string {
  if (Object.hasOwn(KNOWN, code)) return KNOWN[code] ?? code;
  const words = code
    .split(/[\s_.-]+/)
    .filter((word) => word !== '')
    .map((word) => word.toLowerCase())
    .map((word) => (Object.hasOwn(SPELLED, word) ? (SPELLED[word] ?? word) : word))
    .join(' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}
