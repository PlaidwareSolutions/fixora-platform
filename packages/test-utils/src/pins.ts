/**
 * Name pins (docs/implementation/derived-count-pins-plan.md): a committed text file, one name per
 * line, sorted by code point, no duplicates, that a test holds equal to a live set (routes,
 * permission keys, tables). A total is derived from the file instead of being a hand-written
 * literal, so two pull requests that each add a name touch different lines and merge cleanly,
 * and the reviewer sees in the diff exactly which names appeared or disappeared.
 *
 * `FIXORA_UPDATE_PINS=1` rewrites the file from the live set (the one-command updater, run with
 * the affected test); it is refused when `CI` is set, so CI always compares.
 */
import { readFileSync, writeFileSync } from 'node:fs';

const byCodePoint = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The names of a pin file. Throws when the file is unsorted, has duplicates or blank names. */
export function readPins(file: URL | string): string[] {
  const where = String(file);
  const names = readFileSync(file, 'utf8').split('\n');
  if (names.at(-1) === '') names.pop();
  let previous: string | undefined;
  for (const [index, name] of names.entries()) {
    const line = String(index + 1);
    if (name.trim() !== name || name === '')
      throw new Error(`${where}:${line}: a pin line is one name without spaces around it`);
    if (previous !== undefined && byCodePoint(previous, name) >= 0)
      throw new Error(
        `${where}:${line}: pins must be sorted by code point and unique ("${previous}" then "${name}")`,
      );
    previous = name;
  }
  return names;
}

/** The live names in pin order (sorted by code point, duplicates kept so a test can see them). */
export function sortedNames(live: Iterable<string>): string[] {
  return [...live].sort(byCodePoint);
}

/**
 * The pinned names to compare a live set with: `expect(sortedNames(live)).toEqual(pinnedNames(file,
 * live))`. In update mode the file is first rewritten from the live set.
 */
export function pinnedNames(
  file: URL | string,
  live: Iterable<string>,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string[] {
  if (env.FIXORA_UPDATE_PINS === '1') {
    if (env.CI) throw new Error('FIXORA_UPDATE_PINS is refused in CI: pins are compared there');
    const names = [...new Set(sortedNames(live))];
    writeFileSync(file, names.length ? `${names.join('\n')}\n` : '');
  }
  return readPins(file);
}
