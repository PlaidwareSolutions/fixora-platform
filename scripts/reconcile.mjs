#!/usr/bin/env node
/**
 * Reconciliation helper (owner speed decision of 2026-11-08): applies the MECHANICAL edits of a
 * progress-report reconciliation and verifies the result with the progress-metrics checker. All
 * narrative text (ledger evidence, change-log entry, snapshot cells) is authored by the engineer
 * in a manifest file; this script only places it and synchronises the machine-readable claims,
 * so the judgment stays human and the bookkeeping cannot drift.
 *
 * Usage: node scripts/reconcile.mjs --manifest <file.json> [--root <dir>]
 *
 * Manifest shape (every field optional except where noted; all text is used verbatim):
 *   lastUpdated          "2026-11-08" — the Last updated cell (defaults to main's commit date)
 *   preparedOn           full text of the Prepared on cell (required)
 *   cells                { "<row label>": "<full replacement line>" } for any `| label | ... |`
 *                        row that appears exactly once (e.g. "Last completed requirement")
 *   replacements         [ { "old": "...", "new": "..." } ] exact unique substring edits
 *   insertAfter          [ { "anchor": "<unique substring of a line>", "lines": ["..."] } ]
 *   changeLogRow         one "| date | ... |" row inserted at the top of the change-log table
 *   otherFiles           [ { "path": "...", "replacements": [...], "insertAfter": [...] } ]
 *
 * The claims block (main_sha, total_done, done, in_progress, awaiting_merge, blocked, next,
 * last_completed) and the "As of `main` commit" row are synchronised from computed evidence
 * automatically and may not appear in the manifest.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { compute, checkReport, REPORT_PATH } from './progress-metrics.mjs';

export function syncClaims(text, metrics) {
  const list = (ids) => (ids.length === 0 ? 'none' : ids.join(','));
  const fields = {
    main_sha: metrics.main.sha,
    total_done: String(metrics.totals.done),
    done: list(metrics.done),
    in_progress: list(metrics.inProgress),
    awaiting_merge: list(metrics.awaitingMerge),
    blocked: list(metrics.blocked),
    next: metrics.next ?? 'none',
    last_completed: metrics.lastCompleted ?? 'none',
  };
  let out = text;
  for (const [key, value] of Object.entries(fields)) {
    const pattern = new RegExp(`^${key}: .*$`, 'm');
    if (!pattern.test(out)) throw new Error(`claims block has no "${key}:" line`);
    out = out.replace(pattern, `${key}: ${value}`);
  }
  const asOf = /^\| As of `main` commit \| `[0-9a-f]{40}` \|$/m;
  if (!asOf.test(out)) throw new Error('no "As of `main` commit" row');
  out = out.replace(asOf, `| As of \`main\` commit | \`${metrics.main.sha}\` |`);
  return out;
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

export function reconcile(root, manifest) {
  const metrics = compute(root);
  const reportPath = join(root, REPORT_PATH);
  let text = readFileSync(reportPath, 'utf8');
  text = syncClaims(text, metrics);
  text = applyEdits(text, manifest);
  if (manifest.changeLogRow) text = insertChangeLogRow(text, manifest.changeLogRow);
  const failures = checkReport(text, metrics);
  if (failures.length > 0) {
    const detail = failures
      .map((failure) => `${failure.code} ${failure.message ?? ''}`.trim())
      .join('\n  ');
    throw new Error(`report still disagrees with evidence after edits:\n  ${detail}`);
  }
  writeFileSync(reportPath, text);
  for (const other of manifest.otherFiles ?? []) {
    const otherPath = join(root, other.path);
    let otherText = readFileSync(otherPath, 'utf8');
    otherText = applyEdits(otherText, other, other.path);
    writeFileSync(otherPath, otherText);
  }
  return { failures: [], main: metrics.main.sha, done: metrics.totals.done };
}

const invokedDirectly = process.argv[1]?.endsWith('reconcile.mjs');
if (invokedDirectly) {
  const args = process.argv.slice(2);
  const option = (name) => {
    const index = args.indexOf(name);
    return index === -1 ? undefined : args[index + 1];
  };
  const manifestPath = option('--manifest');
  if (!manifestPath) {
    console.error('usage: node scripts/reconcile.mjs --manifest <file.json> [--root <dir>]');
    process.exit(2);
  }
  const root = option('--root') ?? process.cwd();
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const result = reconcile(root, manifest);
    console.log(
      `reconcile OK report at ${result.main.slice(0, 7)}, ${result.done} DONE; run prettier, format:check and the metrics/site suites before committing`,
    );
  } catch (error) {
    console.error(`reconcile FAIL ${error.message}`);
    process.exit(1);
  }
}
