#!/usr/bin/env node
/**
 * FIX-DEP-006 - deterministic check of the CI workflow's shape.
 *
 * `.github/workflows/ci.yml` is the gate every pull request passes before a human may merge it.
 * This script reads the file as text (no YAML dependency; the workflow is written in the flat
 * style these checks expect) and reports a finding for every departure from the contract:
 *
 *   - it runs on `pull_request` and on `push` to `main`;
 *   - the token is read-only (`permissions: contents: read`, no `write`);
 *   - dependencies are installed from the lockfile (`pnpm install --frozen-lockfile`);
 *   - every required root command runs, in the order the Initial Deployment Specification
 *     (section 34) lists them, and nothing else runs with `pnpm`;
 *   - no step may `continue-on-error`;
 *   - the integration step receives `DATABASE_URL` and `REDIS_URL` and the file carries no credential;
 *   - the checkout does not persist credentials and the job has a timeout.
 *
 * A finding is a shape the gate must not have; the check never passes a workflow it cannot read.
 *
 *   node scripts/check-ci-workflow.mjs [path]      exit 0 ok, 1 findings, 2 unreadable
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const WORKFLOW_PATH = '.github/workflows/ci.yml';

/**
 * The root commands every pull request runs, in order (Repository & Workspace Specification
 * section 9; Initial Deployment Specification section 34). `contracts:validate` (FIX-API-002) is the
 * contract/schema validation step of section 34; `test:e2e` and the PWA checks have no root command
 * yet and join this list when their owning requirement creates them.
 */
export const REQUIRED_COMMANDS = Object.freeze([
  'pnpm install --frozen-lockfile',
  'pnpm lint',
  'pnpm format:check',
  'pnpm typecheck',
  'pnpm test:architecture',
  'pnpm test',
  'pnpm build',
  'pnpm bundles:check',
  'pnpm contracts:validate',
  'pnpm db:validate',
  // Serialised: the integration suites share one test database (FIX-SEC-003 S-11 / D-11).
  'pnpm test:integration --concurrency=1',
]);

/** `run:` lines of the workflow, in file order, trimmed. */
export function runCommands(text) {
  return text
    .split('\n')
    .map((line) => /^\s*-\s*run:\s*(.+?)\s*$/.exec(line))
    .filter(Boolean)
    .map((match) => match[1]);
}

/** Findings for a workflow text; empty when the workflow satisfies the contract. */
export function checkWorkflow(text) {
  const findings = [];
  const fail = (code, message) => findings.push({ code, message });

  if (!/^on:\s*$/m.test(text) || !/^\s{2}pull_request:\s*$/m.test(text)) {
    fail('CI_TRIGGER_PULL_REQUEST_MISSING', 'the workflow must run on pull_request');
  }
  if (!/^\s{2}push:\s*\n\s{4}branches:\s*\n\s{6}-\s*main\s*$/m.test(text)) {
    fail('CI_TRIGGER_PUSH_MAIN_MISSING', 'the workflow must run on push to main');
  }
  if (!/^permissions:\s*\n\s{2}contents:\s*read\s*$/m.test(text)) {
    fail('CI_PERMISSIONS_NOT_READ_ONLY', 'permissions must be exactly contents: read');
  }
  if (/^\s*[a-z-]+:\s*write\s*$/m.test(text)) {
    fail('CI_PERMISSIONS_NOT_READ_ONLY', 'no permission may be write');
  }
  if (/continue-on-error/.test(text)) {
    fail('CI_CONTINUE_ON_ERROR', 'no step may continue on error');
  }
  if (!/^\s*timeout-minutes:\s*\d+\s*$/m.test(text)) {
    fail('CI_TIMEOUT_MISSING', 'the job must declare timeout-minutes');
  }
  if (!/persist-credentials:\s*false/.test(text)) {
    fail(
      'CI_CHECKOUT_PERSISTS_CREDENTIALS',
      'actions/checkout must set persist-credentials: false',
    );
  }

  const commands = runCommands(text);
  const pnpmCommands = commands.filter((command) => command.startsWith('pnpm '));
  const expected = [...REQUIRED_COMMANDS];
  if (pnpmCommands.length !== expected.length || pnpmCommands.some((c, i) => c !== expected[i])) {
    fail(
      'CI_COMMANDS_MISMATCH',
      `pnpm commands must be exactly, in order: ${expected.join(' | ')} (found: ${pnpmCommands.join(' | ') || 'none'})`,
    );
  }
  if (commands.some((command) => !command.startsWith('pnpm '))) {
    fail('CI_FOREIGN_RUN_STEP', 'every run step is a pnpm root command; nothing else runs');
  }
  if (!/^\s*DATABASE_URL:\s*postgres(ql)?:\/\/[^\s:@]+@[^\s]+$/m.test(text)) {
    fail(
      'CI_DATABASE_URL_MISSING_OR_CREDENTIALED',
      'the integration step must receive DATABASE_URL without a password (trust authentication on the throwaway service)',
    );
  }
  if (!/^\s*REDIS_URL:\s*redis:\/\/[^\s@]+$/m.test(text)) {
    fail(
      'CI_REDIS_URL_MISSING_OR_CREDENTIALED',
      'the integration step must receive REDIS_URL without a credential (the throwaway redis service)',
    );
  }
  if (/\$\{\{\s*secrets\./.test(text)) {
    fail('CI_READS_SECRET', 'the gate reads no repository secret');
  }
  if (!/POSTGRES_HOST_AUTH_METHOD:\s*trust/.test(text) || /POSTGRES_PASSWORD/.test(text)) {
    fail(
      'CI_DATABASE_CREDENTIAL',
      'the PostgreSQL service uses trust authentication and no password',
    );
  }
  return findings;
}

export function main(argv) {
  const path = resolve(argv[0] ?? WORKFLOW_PATH);
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    console.error(`check-ci-workflow ERROR cannot read ${path}: ${error.message}`);
    return 2;
  }
  const findings = checkWorkflow(text);
  for (const finding of findings)
    console.error(`check-ci-workflow FAIL ${finding.code} ${finding.message}`);
  if (findings.length === 0) {
    console.log(
      `check-ci-workflow OK ${path} runs ${String(REQUIRED_COMMANDS.length)} root commands in order with read-only permissions and no credential`,
    );
  }
  return findings.length === 0 ? 0 : 1;
}

const invokedDirectly =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) process.exitCode = main(process.argv.slice(2));
