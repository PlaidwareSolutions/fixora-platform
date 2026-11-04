#!/usr/bin/env node
/**
 * FIX-HO-002 AC-05 and AC-11 (D13), shared kernel K1: the homeowner client holds no geography.
 * Markets, zones, time zones and communities are server data (FD-01, Architecture Constitution), so
 * the non-test sources of `apps/homeowner/src` and, when a build exists, its browser chunks must not
 * contain:
 *   - GEO_ZIP_LITERAL      a five-digit (or ZIP+4) string literal (sources only),
 *   - GEO_TIME_ZONE        an IANA `Area/City` time-zone name,
 *   - GEO_PLACEHOLDER_ID   one of the three seeded placeholder identifiers (migration 0017),
 *   - GEO_CORRIDOR_NAME    a corridor place name from statement 1 of FD-01, read from that document
 *                          at run time, never copied into code.
 * Findings name a path and a rule, never content. Zero third-party dependencies. Run by
 * `pnpm bundles:check` after the bundle inspection.
 *
 *   node scripts/check-homeowner-geography.mjs [--root <dir>] [--json]
 *
 * Exit codes: 0 clean, 1 findings, 2 unreadable input or usage error.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

export const REQUIREMENT = 'FIX-HO-002';

export const GEOGRAPHY_CODES = Object.freeze([
  'GEO_ZIP_LITERAL',
  'GEO_TIME_ZONE',
  'GEO_PLACEHOLDER_ID',
  'GEO_CORRIDOR_NAME',
  'GEO_INPUT_MISSING',
]);

const CLIENT_SOURCES = join('apps', 'homeowner', 'src');
const CLIENT_CHUNKS = join('apps', 'homeowner', '.next', 'static');
const FD01 = join('docs', '01-business', 'founder-decisions', 'FD-01-launch-corridor.md');
const SKIP = new Set(['node_modules', 'dist', 'coverage']);
const SOURCE_FILE = /\.(?:[cm]?[jt]sx?|css)$/;
const TEST_FILE = /(?:\.test\.[cm]?[jt]sx?$|\.test-support\.[cm]?[jt]sx?$|[\\/]test-support[\\/])/;
const CHUNK_FILE = /\.(?:[cm]?js)$/;

const ZIP_LITERAL = /(["'`])[^"'`\n]*\b\d{5}(?:-\d{4})?\b[^"'`\n]*\1/;
const TIME_ZONE =
  /\b(?:Africa|America|Antarctica|Arctic|Asia|Atlantic|Australia|Europe|Indian|Pacific)\/[A-Z][A-Za-z_]+(?:\/[A-Z][A-Za-z_]+)?\b/;
// the three placeholder rows seeded by platform/database/migrations/0017_home-geography.sql
const PLACEHOLDER_IDS = Object.freeze(
  [
    ['acd061c7', '60c3', '4619', 'b6e2', 'c138cbb34abe'],
    ['d5dbcb85', 'f2c8', '48f4', 'a1b0', '90deb6f2d8fd'],
    ['4d91008d', '9742', '4c88', 'b259', 'c1b701ff7f1b'],
  ].map((parts) => parts.join('-')),
);

function* walk(dir) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (SKIP.has(entry.name)) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(path);
    else if (entry.isFile()) yield path;
  }
}

/** The corridor place names of FD-01 statement 1, read from the record (never copied into code). */
export function corridorNames(root) {
  const path = join(root, FD01);
  if (!existsSync(path)) return undefined;
  const line = readFileSync(path, 'utf8')
    .split('\n')
    .find((text) => /^1\.\s+\*\*Corridor\.\*\*/.test(text));
  if (line === undefined) return undefined;
  const list = /Greater Houston:\s*([^(.]+)/.exec(line);
  const names = (list?.[1] ?? '')
    .split(/,\s*|\s+and\s+/)
    .map((name) => name.trim())
    .filter((name) => /^[A-Z][A-Za-z]+(?: [A-Z][A-Za-z]+)*$/.test(name));
  const counties = [...line.matchAll(/\b([A-Z][a-z]+(?: [A-Z][a-z]+)*) County\b/g)].map(
    (match) => match[1],
  );
  return [...new Set([...names, ...counties])];
}

function nameRule(names) {
  if (names.length === 0) return undefined;
  const escaped = names.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(`\\b(?:${escaped.join('|')})\\b`, 'i');
}

function scanText(path, text, { zip, corridor }) {
  const found = [];
  if (zip && ZIP_LITERAL.test(text)) found.push({ path, code: 'GEO_ZIP_LITERAL' });
  if (TIME_ZONE.test(text)) found.push({ path, code: 'GEO_TIME_ZONE' });
  if (PLACEHOLDER_IDS.some((id) => text.toLowerCase().includes(id))) {
    found.push({ path, code: 'GEO_PLACEHOLDER_ID' });
  }
  if (corridor?.test(text)) found.push({ path, code: 'GEO_CORRIDOR_NAME' });
  return found;
}

/**
 * Scans the files given (repository-relative paths and their text): the same rules the whole-tree
 * scan applies, so a change can be checked on the files it adds (AC-11).
 */
export function scanFiles(files, root) {
  const names = corridorNames(root);
  if (names === undefined) {
    return [{ path: FD01.split(sep).join('/'), code: 'GEO_INPUT_MISSING' }];
  }
  const corridor = nameRule(names);
  return files.flatMap(({ path, text }) => scanText(path, text, { zip: true, corridor }));
}

export function inspectGeography(rootInput) {
  const root = resolve(rootInput);
  const names = corridorNames(root);
  if (names === undefined) {
    return {
      findings: [{ path: FD01.split(sep).join('/'), code: 'GEO_INPUT_MISSING' }],
      scanned: 0,
    };
  }
  const corridor = nameRule(names);
  const findings = [];
  let scanned = 0;
  for (const file of walk(join(root, CLIENT_SOURCES))) {
    if (!SOURCE_FILE.test(file) || TEST_FILE.test(file)) continue;
    scanned += 1;
    findings.push(
      ...scanText(relative(root, file).split(sep).join('/'), readFileSync(file, 'utf8'), {
        zip: true,
        corridor,
      }),
    );
  }
  // built chunks: only when a build exists (the bundle inspection fails closed when it does not)
  for (const file of walk(join(root, CLIENT_CHUNKS))) {
    if (!CHUNK_FILE.test(file)) continue;
    scanned += 1;
    findings.push(
      ...scanText(relative(root, file).split(sep).join('/'), readFileSync(file, 'utf8'), {
        zip: false,
        corridor,
      }),
    );
  }
  return { findings, scanned };
}

export function formatFinding(finding) {
  return `${finding.code} ${finding.path}`;
}

export function main(argv) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: { root: { type: 'string' }, json: { type: 'boolean' } },
    }));
  } catch {
    process.stderr.write('usage: check-homeowner-geography.mjs [--root <dir>] [--json]\n');
    return 2;
  }
  const root = values.root ?? resolve(fileURLToPath(new URL('..', import.meta.url)));
  const { findings, scanned } = inspectGeography(root);
  if (values.json === true) {
    process.stdout.write(`${JSON.stringify({ requirement: REQUIREMENT, scanned, findings })}\n`);
  } else {
    for (const finding of findings) process.stdout.write(`${formatFinding(finding)}\n`);
    process.stdout.write(
      `${REQUIREMENT} geography check: ${String(scanned)} files, ${String(findings.length)} findings\n`,
    );
  }
  if (findings.some((finding) => finding.code === 'GEO_INPUT_MISSING')) return 2;
  return findings.length === 0 ? 0 : 1;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
