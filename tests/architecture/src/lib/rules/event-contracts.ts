import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

import { errorMessage, isRecord } from '../util.js';
import { type Violation, violation } from '../violation.js';

/**
 * The event contract checker of FIX-EVT-001 (`@fixora/platform-events`, built output). The suite
 * only invokes it; the rules stay in that package.
 */
export const EVENT_CONTRACTS_CHECKER = 'platform/events/dist/cli.js';

export interface EventContractsOptions {
  readonly root: string;
  /** Path of the checker; defaults to the one inside `root`. */
  readonly script?: string | undefined;
}

/**
 * Runs the event contract checker against `root` through its command-line contract (`validate
 * --json`, exit 0 clean, 1 findings, 2 usage or unreadable input) and maps its findings to
 * `ARCH_EVENT_CONTRACTS_INVALID`: unregistered canonical event contracts, a registry entry outside
 * the documentation catalog, an invalid schema or a failing canonical example (Constitution 30;
 * Repository & Workspace Specification 14; Canonical Event Catalog 24 and 25). Anything that stops
 * the checker from answering is `ARCH_SCAN_FAILED`.
 */
export function eventContractsRule(options: EventContractsOptions): Violation[] {
  const script = options.script ?? join(options.root, EVENT_CONTRACTS_CHECKER);
  const failed = (message: string): Violation[] => [
    violation('ARCH_SCAN_FAILED', `event contract checker could not run: ${message}`, {
      path: EVENT_CONTRACTS_CHECKER,
    }),
  ];

  const run = spawnSync(process.execPath, [script, 'validate', '--root', options.root, '--json'], {
    encoding: 'utf8',
  });
  if (run.error !== undefined) return failed(run.error.message);
  if (run.status !== 0 && run.status !== 1) {
    return failed(`exit ${String(run.status)}: ${(run.stderr || run.stdout).trim()}`);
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
      violation('ARCH_EVENT_CONTRACTS_INVALID', `${finding.code}: ${finding.message}`, {
        path: typeof finding.path === 'string' ? finding.path : undefined,
      }),
    );
  }
  return violations.length > 0 ? violations : failed('checker reported failure without findings');
}
