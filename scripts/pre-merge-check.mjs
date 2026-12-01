#!/usr/bin/env node
/**
 * The pre-merge check of a completing pull request (docs/implementation/done-in-completing-pr-plan.md,
 * review of #520; Operating Manual section 24, "Completing pull request", step 5). The lead's merge
 * tooling calls it in a checkout of the pull request with current `main` merged in, immediately
 * before merging:
 *
 *   node scripts/pre-merge-check.mjs [--root <dir>]
 *
 * Exit 0: the report is current for this merge (`--sync` would change nothing) and the check has
 * no finding of this change's own. Exit 1: `main` moved since CI ran in a way that changes the
 * report, or the merge is inconsistent; the message says what to do (sync, push, wait for CI on the
 * new head). Exit 2: usage, a conflict still in the tree, or a git error. It never writes a file.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { REPORT_PATH, evaluate } from './progress-metrics.mjs';
import { sync } from './reconcile.mjs';

export function preMergeCheck(root, options = {}) {
  const text = readFileSync(join(root, REPORT_PATH), 'utf8');
  if (/^(<{7}|={7}|>{7}) ?/m.test(text))
    return {
      code: 2,
      message: `${REPORT_PATH} still has conflict markers: run node scripts/reconcile.mjs --sync, commit, push, and wait for CI`,
    };
  let would;
  try {
    would = sync(root, { ...options, dryRun: true, log: () => undefined });
  } catch (error) {
    return {
      code: 1,
      message: `the merged report does not verify: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  if (would.changed)
    return {
      code: 1,
      message:
        'main moved since CI ran and the merge changes the report: run node scripts/reconcile.mjs --sync on this merge, commit, push, and merge only after CI passes on that head',
    };
  const { failures } = evaluate(root, options);
  if (failures.length > 0)
    return {
      code: 1,
      message: `the merge has findings of its own:\n  ${failures.map((f) => `${f.code} ${f.message}`).join('\n  ')}`,
    };
  return { code: 0, message: 'the report is current for this merge' };
}

const invokedDirectly =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  const args = process.argv.slice(2);
  const at = args.indexOf('--root');
  const root = resolve(at === -1 ? process.cwd() : args[at + 1]);
  try {
    const { code, message } = preMergeCheck(root);
    (code === 0 ? console.log : console.error)(
      `pre-merge-check ${code === 0 ? 'OK' : 'FAIL'} ${message}`,
    );
    process.exitCode = code;
  } catch (error) {
    console.error(
      `pre-merge-check ERROR ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 2;
  }
}
