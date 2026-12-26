/** Words written in capitals, and the spelling this app uses for a licence. */
const SPELLED: Readonly<Record<string, string>> = Object.freeze({
  hvac: 'HVAC',
  id: 'ID',
  license: 'licence',
});

/**
 * A code of the platform as words: underscores to spaces, the first letter a capital. Nothing is
 * guessed about what a code means, so a new one still reads as words.
 */
export function codeWords(code: string): string {
  const words = code
    .split(/[\s_.-]+/)
    .filter((word) => word !== '')
    .map((word) => word.toLowerCase())
    .map((word) => (Object.hasOwn(SPELLED, word) ? (SPELLED[word] ?? word) : word))
    .join(' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}
