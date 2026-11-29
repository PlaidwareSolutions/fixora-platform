/**
 * Name pins (docs/implementation/derived-count-pins-plan.md): a committed text file, one name per
 * line, sorted, no duplicates, that a test holds equal to a live set (routes, permission keys,
 * tables). A total is derived from the file instead of being a hand-written literal, so two pull
 * requests that each add a name touch different lines and merge cleanly, and the reviewer sees in
 * the diff exactly which names appeared or disappeared.
 *
 * `FIXORA_UPDATE_PINS=1` rewrites the file from the live set (the one-command updater, run with
 * the affected test); it is refused when `CI` is set, so CI always compares, and every rewrite
 * prints one line to stderr, so a shell that left the variable exported cannot rewrite silently.
 */
import { readFileSync, writeFileSync } from 'node:fs';

/**
 * The pin order: JavaScript's default string comparison, by UTF-16 code unit (not by Unicode code
 * point; the two differ only for characters outside the Basic Multilingual Plane). Upper case sorts
 * before lower case (`Z` before `a`).
 */
const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The names of a pin file. Throws when the file is unsorted, has duplicates or blank names. */
export function readPins(file: URL | string): string[] {
  const where = String(file);
  const text = readFileSync(file, 'utf8');
  if (text.includes('\r'))
    throw new Error(
      `${where}: the pin file has CRLF (or CR) line endings; pin files are LF only (.gitattributes forces it; check the file out again or convert it to LF)`,
    );
  const names = text.split('\n');
  if (names.at(-1) === '') names.pop();
  let previous: string | undefined;
  for (const [index, name] of names.entries()) {
    const line = String(index + 1);
    if (name.trim() !== name || name === '')
      throw new Error(`${where}:${line}: a pin line is one name without spaces around it`);
    if (previous !== undefined && byCodeUnit(previous, name) >= 0)
      throw new Error(
        `${where}:${line}: pins must be sorted (by UTF-16 code unit) and unique ("${previous}" then "${name}")`,
      );
    previous = name;
  }
  return names;
}

/** The live names in pin order (duplicates kept so a test can see them). */
export function sortedNames(live: Iterable<string>): string[] {
  return [...live].sort(byCodeUnit);
}

/** The names in `after` and not in `before`, and the reverse. */
function difference(
  before: readonly string[],
  after: readonly string[],
): { added: string[]; removed: string[] } {
  const was = new Set(before);
  const is = new Set(after);
  return {
    added: after.filter((name) => !was.has(name)),
    removed: before.filter((name) => !is.has(name)),
  };
}

/**
 * The assertion message for a pin: which live names the file lacks, which pinned names are gone,
 * and the exact command that rewrites the file. Pass it as the message of the equality assertion.
 */
export function pinMessage(
  file: URL | string,
  live: Iterable<string>,
  updateCommand: string,
): string {
  const rewrite = `rewrite the pin file and review its diff: ${updateCommand} (FIXORA_UPDATE_PINS is refused in CI)`;
  let pinned: string[];
  try {
    pinned = readPins(file);
  } catch (error) {
    return `${error instanceof Error ? error.message : String(error)}\n  ${rewrite}`;
  }
  const { added, removed } = difference(pinned, sortedNames(live));
  return [
    `${String(file)} differs from the live set.`,
    `  live, not pinned: ${added.join(', ') || 'none'}`,
    `  pinned, not live: ${removed.join(', ') || 'none'}`,
    `  if the change is intended, ${rewrite}`,
  ].join('\n');
}

/**
 * The pinned names to compare a live set with:
 * `expect(sortedNames(live), pinMessage(file, live, command)).toEqual(pinnedNames(file, live))`.
 * In update mode the file is first rewritten from the live set, with one line on stderr.
 */
export function pinnedNames(
  file: URL | string,
  live: Iterable<string>,
  env: Readonly<Record<string, string | undefined>> = process.env,
  warn: (line: string) => void = (line) => {
    process.stderr.write(`${line}\n`);
  },
): string[] {
  if (env.FIXORA_UPDATE_PINS === '1') {
    if (env.CI) throw new Error('FIXORA_UPDATE_PINS is refused in CI: pins are compared there');
    const names = [...new Set(sortedNames(live))];
    let before: string[] = [];
    try {
      before = readFileSync(file, 'utf8').replace(/\r/g, '').split('\n').filter(Boolean);
    } catch {
      // a new pin file
    }
    const { added, removed } = difference(before, names);
    writeFileSync(file, names.length ? `${names.join('\n')}\n` : '');
    warn(
      `pin file rewritten (FIXORA_UPDATE_PINS=1): ${String(file)}: ${String(added.length)} added, ${String(removed.length)} removed`,
    );
  }
  return readPins(file);
}
