#!/usr/bin/env node
/**
 * Progress-report helper (owner speed decision of 2026-11-08; reworked for the owner's decision of
 * 2026-11-29 that a pull request marks its own requirement DONE,
 * docs/implementation/done-in-completing-pr-plan.md).
 *
 *   node scripts/reconcile.mjs --sync [--root <dir>]
 *       Rewrites every computed part of the report from a fresh computation of the checked tree:
 *       the claims block (all keys but rollbacks, not_implementation and next_step), the
 *       "As of `main` commit" and "Last updated" rows, and the "N / M" counts of the wave rows of
 *       sections 3 and 5. A merge conflict whose two sides consist only of computed lines is
 *       resolved first; any other conflict is refused with its line number. This is the one
 *       command a completing pull request runs after setting its status and its ledger row.
 *
 *   node scripts/reconcile.mjs --manifest <file.json> [--root <dir>]
 *       The same synchronisation plus the narrative edits of a batched narrative refresh, all
 *       text used verbatim from the manifest.
 *
 * Manifest shape (every field optional except where noted; all text is used verbatim):
 *   lastUpdated          "2026-11-08" — the Last updated cell
 *   preparedOn           full text of the Prepared on cell
 *   cells                { "<row label>": "<full replacement line>" } for any `| label | ... |`
 *                        row that appears exactly once (e.g. "Last completed requirement")
 *   replacements         [ { "old": "...", "new": "..." } ] exact unique substring edits
 *   insertAfter          [ { "anchor": "<unique substring of a line>", "lines": ["..."] } ]
 *   changeLogRow         one "| date | ... |" row inserted at the top of the change-log table
 *   otherFiles           [ { "path": "...", "replacements": [...], "insertAfter": [...] } ]
 *
 * `main_sha` is the main commit the computed values were last synchronised from: the merge base of
 * the checked commit and main. It is rewritten only when another computed value changes (or when
 * the cited commit is not a valid base), so a pull request that changes no status leaves it alone.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  AS_OF_ROW,
  DASHBOARD_ROW,
  ROADMAP_ROW,
  REPORT_PATH,
  checkReport,
  compute,
  computedClaims,
  sectionRange,
} from './progress-metrics.mjs';

const LAST_UPDATED_ROW = /^\| Last updated \| (\d{4}-\d{2}-\d{2}) \|$/m;
const COMPUTED_KEYS = [
  'main_sha',
  'catalog_total',
  'wave_totals',
  'wave_0_done',
  'total_done',
  'done',
  'in_progress',
  'awaiting_merge',
  'blocked',
  'next',
  'last_completed',
];

/** Today's UTC calendar date. */
export const todayUtc = () => new Date().toISOString().slice(0, 10);

/** Rewrites the section 3 and section 5 wave counts. */
export function syncWaveRows(text, metrics) {
  const lines = text.split('\n');
  for (const [number, pattern, kind] of [
    [3, DASHBOARD_ROW, 'dashboard'],
    [5, ROADMAP_ROW, 'roadmap'],
  ]) {
    const range = sectionRange(lines, number);
    if (!range) continue;
    for (let index = range.start; index < range.end; index += 1) {
      const match = pattern.exec(lines[index]);
      if (!match) continue;
      const bucket = metrics.waves[Number(match[2])];
      if (!bucket) continue;
      lines[index] =
        kind === 'dashboard'
          ? `${match[1]}${bucket.done} / ${bucket.total}${match[5]}`
          : `${match[1]}${bucket.total}${match[4]}${bucket.done} / ${bucket.total}${match[7]}`;
    }
  }
  return lines.join('\n');
}

/**
 * Synchronises every computed part of the report. `today` is the UTC date written to "Last
 * updated" when anything changes (never earlier than the date present).
 */
export function syncClaims(text, metrics, { today = todayUtc() } = {}) {
  let out = text;
  for (const [key, value] of Object.entries(computedClaims(metrics))) {
    const pattern = new RegExp(`^${key}: .*$`, 'm');
    if (!pattern.test(out)) throw new Error(`claims block has no "${key}:" line`);
    out = out.replace(pattern, `${key}: ${value}`);
  }
  out = syncWaveRows(out, metrics);
  const cited = /^main_sha: (.*)$/m.exec(out)?.[1];
  if (cited === undefined) throw new Error('claims block has no "main_sha:" line');
  const asOf = AS_OF_ROW.exec(out)?.[1];
  if (asOf === undefined) throw new Error('no "As of `main` commit" row');
  const changed = out !== text;
  const base = metrics.base?.sha;
  // The sync point moves only with a computed change, or when the cited one is not a valid base.
  const valid = metrics.isValidBase ? metrics.isValidBase(cited) : cited === base;
  if (base && (changed || !valid || asOf !== cited)) {
    const sha = changed || !valid ? base : cited;
    out = out.replace(/^main_sha: .*$/m, `main_sha: ${sha}`);
    out = out.replace(AS_OF_ROW, `| As of \`main\` commit | \`${sha}\` |`);
  }
  if (changed) {
    const row = LAST_UPDATED_ROW.exec(out);
    if (!row) throw new Error('no "Last updated" row');
    if (today > row[1]) out = out.replace(LAST_UPDATED_ROW, `| Last updated | ${today} |`);
  }
  return out;
}

/** Whether a line is computed by syncClaims: its shape with the computed values removed. */
function computedShape(line) {
  const key = /^([a-z_0-9]+): /.exec(line)?.[1];
  if (key && COMPUTED_KEYS.includes(key)) return `claim ${key}`;
  if (AS_OF_ROW.test(line)) return 'as-of';
  if (LAST_UPDATED_ROW.test(line)) return 'last-updated';
  const dashboard = DASHBOARD_ROW.exec(line);
  if (dashboard) return `dashboard ${dashboard[1]}#${dashboard[5]}`;
  const roadmap = ROADMAP_ROW.exec(line);
  if (roadmap) return `roadmap ${roadmap[1]}#${roadmap[4]}#${roadmap[7]}`;
  const ledger = ledgerRow(line);
  if (ledger) return `ledger ${ledger.seq}|${ledger.id}|${ledger.title}`;
  return null;
}

/** A wave-ledger row: `| Seq | Requirement | Title | Status | Evidence |`. */
function ledgerRow(line) {
  const cells = line.split('|').map((cell) => cell.trim());
  if (cells.length !== 7 || cells[0] !== '' || cells[6] !== '') return null;
  const [, seq, requirement, title, status] = cells;
  const id = /^`?(FIX-[A-Z]+-\d+[A-Z]?)`?$/.exec(requirement)?.[1];
  if (!/^(\d+|-)$/.test(seq) || !id) return null;
  if (!['DONE', 'IN PROGRESS', 'NOT STARTED', 'BLOCKED'].includes(status)) return null;
  return { seq, id, title, status };
}

/**
 * One line of a computed-only conflict: Last updated keeps the later date; a ledger row keeps the
 * side that is DONE when exactly one is (each completing pull request flips its own row); a
 * ledger row both sides changed differently is refused; anything else keeps this side, and the
 * computed values are rewritten afterwards.
 */
function resolveLine(ours, theirs, where) {
  const a = LAST_UPDATED_ROW.exec(ours);
  const b = LAST_UPDATED_ROW.exec(theirs);
  if (a && b) return b[1] > a[1] ? theirs : ours;
  const mine = ledgerRow(ours);
  const other = ledgerRow(theirs);
  if (mine && other && ours !== theirs) {
    if (mine.status === 'DONE' && other.status !== 'DONE') return ours;
    if (other.status === 'DONE' && mine.status !== 'DONE') return theirs;
    throw new Error(
      `conflict at line ${where}: both sides changed the ledger row of ${mine.id}; resolve it by hand, then run --sync again`,
    );
  }
  return ours;
}

/**
 * Resolves merge-conflict hunks that consist only of computed lines (claims keys, the As-of and
 * Last updated rows, wave rows that differ only in their counts) and of wave-ledger rows where one
 * side made the row DONE (resolveLine); the computed values are recomputed afterwards. Any other
 * conflict is refused with its line number.
 */
export function resolveComputedConflicts(text) {
  const lines = text.split('\n');
  const out = [];
  for (let index = 0; index < lines.length; index += 1) {
    if (!lines[index].startsWith('<<<<<<< ')) {
      if (/^(=======$|>>>>>>> |\|\|\|\|\|\|\| )/.test(lines[index]))
        throw new Error(`unbalanced conflict marker at line ${index + 1}`);
      out.push(lines[index]);
      continue;
    }
    const start = index;
    const ours = [];
    const theirs = [];
    let part = ours;
    for (index += 1; index < lines.length && !lines[index].startsWith('>>>>>>> '); index += 1) {
      if (lines[index].startsWith('||||||| ')) part = [];
      else if (lines[index] === '=======') part = theirs;
      else part.push(lines[index]);
    }
    if (index >= lines.length) throw new Error(`unterminated conflict at line ${start + 1}`);
    const mine = ours.map(computedShape);
    const other = theirs.map(computedShape);
    if (mine.includes(null) || other.includes(null) || mine.join('\n') !== other.join('\n'))
      throw new Error(
        `conflict at line ${start + 1} is not only in computed lines; resolve it by hand, then run --sync again`,
      );
    out.push(...ours.map((line, at) => resolveLine(line, theirs[at], start + 1)));
  }
  return out.join('\n');
}

export function applyEdits(text, manifest, path = REPORT_PATH) {
  let out = text;
  const fail = (what) => {
    throw new Error(`${path}: ${what}`);
  };
  if (manifest.lastUpdated) {
    const row = /^\| Last updated \| \d{4}-\d{2}-\d{2} \|$/m;
    if (!row.test(out)) fail('no "Last updated" row');
    out = out.replace(row, `| Last updated | ${manifest.lastUpdated} |`);
  }
  if (manifest.preparedOn) {
    const row = /^\| Prepared on \|.*\|$/m;
    if (!row.test(out)) fail('no "Prepared on" row');
    out = out.replace(row, `| Prepared on | ${manifest.preparedOn} |`);
  }
  for (const [label, line] of Object.entries(manifest.cells ?? {})) {
    const pattern = new RegExp(
      `^\\| ${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\|.*\\|$`,
      'gm',
    );
    const count = (out.match(pattern) ?? []).length;
    if (count !== 1) fail(`row "${label}" matched ${count} times, need exactly 1`);
    out = out.replace(pattern, line);
  }
  for (const { old, new: next } of manifest.replacements ?? []) {
    const count = out.split(old).length - 1;
    if (count !== 1)
      fail(`replacement target found ${count} times, need exactly 1: ${old.slice(0, 60)}`);
    out = out.replace(old, next);
  }
  for (const { anchor, lines } of manifest.insertAfter ?? []) {
    const hits = out.split('\n').filter((line) => line.includes(anchor)).length;
    if (hits !== 1)
      fail(`insert anchor found ${hits} times, need exactly 1: ${anchor.slice(0, 60)}`);
    out = out
      .split('\n')
      .flatMap((line) => (line.includes(anchor) ? [line, ...lines] : [line]))
      .join('\n');
  }
  return out;
}

export function insertChangeLogRow(text, row) {
  // The change-log table is the last `| date | ... |` table of section 10; new rows go directly
  // under the newest existing dated row (the table is oldest-first; see the report's own order).
  const lines = text.split('\n');
  let last = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (/^\| \d{4}-\d{2}-\d{2} \|/.test(lines[i])) last = i;
  }
  if (last === -1) throw new Error('no dated change-log row found');
  lines.splice(last + 1, 0, row);
  return lines.join('\n');
}

function verified(text, metrics) {
  const failures = checkReport(text, metrics);
  if (failures.length > 0) {
    const detail = failures
      .map((failure) => `${failure.code} ${failure.message ?? ''}`.trim())
      .join('\n  ');
    throw new Error(`report still disagrees with evidence after edits:\n  ${detail}`);
  }
  return text;
}

/** `--sync`: resolve computed-only conflicts, recompute, verify, write. */
export function sync(root, options = {}) {
  const reportPath = join(root, REPORT_PATH);
  const before = readFileSync(reportPath, 'utf8');
  const resolved = resolveComputedConflicts(before);
  // Written before computing: the rollbacks and not_implementation claims are read from it.
  if (resolved !== before) writeFileSync(reportPath, resolved);
  const metrics = compute(root, options);
  const text = verified(syncClaims(resolved, metrics, options), metrics);
  writeFileSync(reportPath, text);
  return { changed: text !== before, base: metrics.base.sha, done: metrics.totals.done };
}

/** `--manifest`: the synchronisation plus a narrative refresh. */
export function reconcile(root, manifest, options = {}) {
  const metrics = compute(root, options);
  const reportPath = join(root, REPORT_PATH);
  let text = readFileSync(reportPath, 'utf8');
  text = syncClaims(text, metrics, options);
  text = applyEdits(text, manifest);
  if (manifest.changeLogRow) text = insertChangeLogRow(text, manifest.changeLogRow);
  writeFileSync(reportPath, verified(text, metrics));
  for (const other of manifest.otherFiles ?? []) {
    const otherPath = join(root, other.path);
    let otherText = readFileSync(otherPath, 'utf8');
    otherText = applyEdits(otherText, other, other.path);
    writeFileSync(otherPath, otherText);
  }
  return { failures: [], base: metrics.base.sha, done: metrics.totals.done };
}

const invokedDirectly = process.argv[1]?.endsWith('reconcile.mjs');
if (invokedDirectly) {
  const args = process.argv.slice(2);
  const option = (name) => {
    const index = args.indexOf(name);
    return index === -1 ? undefined : args[index + 1];
  };
  const root = option('--root') ?? process.cwd();
  const manifestPath = option('--manifest');
  if (!manifestPath && !args.includes('--sync')) {
    console.error(
      'usage: node scripts/reconcile.mjs --sync [--root <dir>]\n       node scripts/reconcile.mjs --manifest <file.json> [--root <dir>]',
    );
    process.exit(2);
  }
  try {
    if (manifestPath) {
      const result = reconcile(root, JSON.parse(readFileSync(manifestPath, 'utf8')));
      console.log(
        `reconcile OK report synchronised at ${result.base.slice(0, 7)}, ${result.done} DONE; run prettier, format:check and the metrics/site suites before committing`,
      );
    } else {
      const result = sync(root);
      console.log(
        `reconcile --sync OK ${result.changed ? 'report updated' : 'report already current'} (base ${result.base.slice(0, 7)}, ${result.done} DONE)`,
      );
    }
  } catch (error) {
    console.error(`reconcile FAIL ${error.message}`);
    process.exit(1);
  }
}
