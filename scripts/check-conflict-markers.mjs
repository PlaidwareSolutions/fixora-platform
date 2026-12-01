#!/usr/bin/env node
/**
 * Git conflict markers in tracked files (2026-12-01: #564 committed an unresolved merge of
 * docs/02-architecture/initial-deployment-specification.md with its markers, and no check noticed).
 * Runs as the third step of `pnpm lint`, so every CI run, documentation only included, sees it.
 *
 * A finding is a line that starts with seven `<` or seven `>` followed by a space or the end of the
 * line, in any tracked text file. A line of exactly seven `=` is a finding only in a file that also
 * has one of those markers, because the same line is a valid Markdown heading underline.
 *
 *   node scripts/check-conflict-markers.mjs [--root <dir>]
 *
 * Exit codes: 0 clean, 1 findings, 2 git could not be asked (never a pass).
 */
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

/**
 * `git grep -E` pattern for the three marker lines. `[[:space:]]` also matches the carriage return
 * of a CRLF file (POSIX ERE has no `\r`). Binary files (git's own heuristic, which includes UTF-16
 * and files marked `binary` in .gitattributes) are skipped (-I), as git's merge does not write
 * markers into them either.
 */
export const MARKER_PATTERN = '^(<{7}|>{7})([[:space:]]|$)|^={7}[[:space:]]?$';

const SIDE = /^(<{7}|>{7})(\s|$)/;

/**
 * Findings from `git grep -z -n` output records (`path NUL line NUL text`; with -z the path is
 * neither quoted nor escaped, and may itself contain colons). A separator line counts only in a
 * file that also carries a side marker.
 */
export function findingsFrom(records) {
  const byFile = new Map();
  for (const record of records) {
    const [path, line, ...rest] = record.split('\0');
    if (path === undefined || !/^\d+$/.test(line ?? '')) continue;
    const text = rest.join('\0');
    const entries = byFile.get(path) ?? [];
    entries.push({ path, line: Number(line), side: SIDE.test(text) });
    byFile.set(path, entries);
  }
  const findings = [];
  for (const entries of byFile.values()) {
    if (!entries.some((e) => e.side)) continue;
    for (const { path, line } of entries) findings.push({ path, line });
  }
  return findings;
}

/**
 * Runs `git grep` in `root`. Returns `{ findings }`, or `{ error }` when git fails (git grep exits 1
 * for "no match", which is clean).
 */
export function scan(root, run = execFileSync) {
  let out;
  try {
    out = run('git', ['-C', root, 'grep', '-z', '-n', '-I', '-E', MARKER_PATTERN], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    if (error && error.status === 1) return { findings: [] };
    return { error: error instanceof Error ? error.message.split('\n')[0] : String(error) };
  }
  return { findings: findingsFrom(out.split('\n').filter((line) => line !== '')) };
}

export function main(argv = process.argv.slice(2), run = execFileSync) {
  const { values } = parseArgs({ args: argv, options: { root: { type: 'string' } } });
  const result = scan(resolve(values.root ?? '.'), run);
  if (result.error !== undefined) {
    console.error(`check-conflict-markers: git grep failed (${result.error})`);
    return 2;
  }
  for (const { path, line } of result.findings) {
    console.error(`CONFLICT_MARKER ${path}:${String(line)}`);
  }
  if (result.findings.length > 0) {
    console.error(
      `check-conflict-markers: ${String(result.findings.length)} conflict marker line(s); resolve the merge`,
    );
    return 1;
  }
  console.log('check-conflict-markers OK: no conflict markers in tracked files');
  return 0;
}

const invokedDirectly =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) process.exitCode = main();
