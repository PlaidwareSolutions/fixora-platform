import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

import { errorMessage, isRecord } from './util.js';
import { type Violation, violation } from './violation.js';

/** The structural validator of FIX-REPO-001 to FIX-REPO-004. It stays where it is; the suite only invokes it. */
export const WORKSPACE_VALIDATOR = 'scripts/validate-workspace.mjs';

export interface ValidatorOptions {
  readonly root: string;
  /** Path of the validator script; defaults to the one inside `root`. */
  readonly script?: string | undefined;
}

/**
 * Runs the workspace validator against `root` through its command-line contract (`--json`, exit 0
 * valid, 1 findings, 2 error) and maps its findings to `ARCH_WORKSPACE_INVALID`. Anything that stops
 * the validator from answering is `ARCH_SCAN_FAILED`.
 */
export function workspaceValidatorRule(options: ValidatorOptions): Violation[] {
  const script = options.script ?? join(options.root, WORKSPACE_VALIDATOR);
  const failed = (message: string): Violation[] => [
    violation('ARCH_SCAN_FAILED', `workspace validator could not run: ${message}`, {
      path: WORKSPACE_VALIDATOR,
    }),
  ];

  const run = spawnSync(process.execPath, [script, '--root', options.root, '--json'], {
    encoding: 'utf8',
  });
  if (run.error !== undefined) return failed(run.error.message);
  if (run.status !== 0 && run.status !== 1) {
    return failed(`exit ${String(run.status)}: ${run.stderr.trim()}`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(run.stdout) as unknown;
  } catch (error) {
    return failed(`output is not JSON (${errorMessage(error)})`);
  }
  if (!isRecord(parsed) || typeof parsed.ok !== 'boolean' || !Array.isArray(parsed.findings)) {
    return failed('output has no "ok" flag or "findings" list');
  }
  if (parsed.ok && run.status === 0) return [];

  const violations: Violation[] = [];
  for (const finding of parsed.findings as unknown[]) {
    if (
      !isRecord(finding) ||
      typeof finding.code !== 'string' ||
      typeof finding.message !== 'string'
    ) {
      return failed('a finding has no code or message');
    }
    violations.push(
      violation('ARCH_WORKSPACE_INVALID', `${finding.code}: ${finding.message}`, {
        path: typeof finding.path === 'string' ? finding.path : undefined,
      }),
    );
  }
  return violations.length > 0 ? violations : failed('validator reported failure without findings');
}
