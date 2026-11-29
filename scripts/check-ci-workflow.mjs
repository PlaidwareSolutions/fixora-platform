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
 * The integration step: the turbo suites, several packages at a time, then the restore drill
 * rehearsal. Since 2026-11 (CI run time) each package's suites run in their own database and, with
 * `FIXORA_INTEGRATION_REDIS_ISOLATION=1`, their own logical Redis database
 * (`@fixora/test-utils/integration`), so packages no longer share the schemas they drop; files still
 * run one at a time within a package.
 */
export const INTEGRATION_CONCURRENCY = 4;
export const INTEGRATION_COMMAND = `pnpm test:integration --concurrency=${String(INTEGRATION_CONCURRENCY)} && pnpm test:integration:recovery`;

/** The variable that gives each Redis-using package its own logical database; required by the step. */
export const REDIS_ISOLATION_LINE = /^\s*FIXORA_INTEGRATION_REDIS_ISOLATION:\s*'1'\s*$/;

/**
 * The `env:` entries of the step whose `run:` is `command`, or `undefined` when no such step or no
 * `env:` block exists. A step runs from its `- ` line to the next line at that indent or less; its
 * `env:` block is the lines indented deeper than `env:` itself.
 */
export function stepEnvLines(text, command) {
  const lines = text.split('\n');
  const at = lines.findIndex((line) => {
    const run = /^\s*-\s*run:\s*(.+?)\s*$/.exec(line);
    return run !== null && run[1] === command;
  });
  if (at === -1) return undefined;
  const stepIndent = /^(\s*)-/.exec(lines[at])?.[1].length ?? 0;
  let envIndent;
  const found = [];
  for (let i = at + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.trim() === '') continue;
    const indent = /^(\s*)/.exec(line)[1].length;
    if (indent <= stepIndent) break;
    if (envIndent === undefined) {
      if (/^\s*env:\s*$/.test(line)) envIndent = indent;
      continue;
    }
    if (indent <= envIndent) break;
    found.push(line);
  }
  return envIndent === undefined ? undefined : found;
}

/**
 * The root commands every pull request runs, in order (Repository & Workspace Specification
 * section 9; Initial Deployment Specification section 34). `contracts:validate` (FIX-API-002) is the
 * contract/schema validation step of section 34; `test:e2e` (FIX-HO-001 D14) runs last, after
 * the browser install; the PWA checks have no root command yet and join this list when their owning
 * requirement creates them.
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
  // The integration suites, one database per package (CI run time, 2026-11; before it they shared
  // one test database and ran one at a time, FIX-SEC-003 S-11 / D-11); then, in the same step, the
  // restore drill rehearsal (FIX-DATA-006 D5). One step, so no job and no Actions minutes are added.
  INTEGRATION_COMMAND,
  // FIX-HO-001 D14: the pinned Playwright browser, then the browser suites (same job, after the
  // integration suites, which share the test database)
  'pnpm e2e:install',
  'pnpm test:e2e',
]);

/**
 * The preparation step (owner decision of 2026-11-01 on CI cycle time): it runs right after the
 * install, decides the documentation-only scope and prunes the task cache. It is not one of the
 * required root commands but the only other `pnpm` command the gate may run.
 */
export const PREPARE_COMMAND = 'pnpm ci:prepare';

/**
 * FIX-DIAG-009 (security review M3): the media-tools step installs FFmpeg right after the preparation,
 * and only when it found a change to the AI worker's media code (its one allowed condition).
 */
export const MEDIA_TOOLS_COMMAND = 'pnpm ci:media-tools';
export const MEDIA_TOOLS_CONDITION = "if: steps.scope.outputs.media_tools == 'true'";

/** The one condition a step may carry: skipped for a documentation-only pull request. */
export const DOCS_ONLY_CONDITION = "if: steps.scope.outputs.docs_only != 'true'";

/** The commands a documentation-only pull request may skip; every other command always runs. */
export const SKIPPABLE_COMMANDS = Object.freeze([
  'pnpm typecheck',
  'pnpm test:architecture',
  'pnpm build',
  'pnpm bundles:check',
  'pnpm contracts:validate',
  'pnpm db:validate',
  INTEGRATION_COMMAND,
  'pnpm e2e:install',
  'pnpm test:e2e',
]);

/** Each `if:` line with the `run:` command of the step it belongs to (`undefined` when none). */
export function conditions(text) {
  const lines = text.split('\n');
  const found = [];
  let command;
  for (const raw of lines) {
    const run = /^\s*-\s*run:\s*(.+?)\s*$/.exec(raw);
    if (run) command = run[1];
    else if (/^\s*-\s/.test(raw)) command = undefined; // a new step without run
    const condition = /^\s*(?:-\s*)?(if:.*?)\s*$/.exec(raw);
    if (condition) found.push({ condition: condition[1], command });
  }
  return found;
}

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
  const prepareAt = commands.indexOf(PREPARE_COMMAND);
  if (
    prepareAt !== -1 &&
    (prepareAt !== 1 || commands.lastIndexOf(PREPARE_COMMAND) !== prepareAt)
  ) {
    fail('CI_PREPARE_MISPLACED', `${PREPARE_COMMAND} runs once, right after the frozen install`);
  }
  const mediaAt = commands.indexOf(MEDIA_TOOLS_COMMAND);
  if (
    mediaAt !== -1 &&
    (mediaAt !== prepareAt + 1 || commands.lastIndexOf(MEDIA_TOOLS_COMMAND) !== mediaAt)
  ) {
    fail(
      'CI_PREPARE_MISPLACED',
      `${MEDIA_TOOLS_COMMAND} runs once, right after ${PREPARE_COMMAND}`,
    );
  }
  for (const { condition, command } of conditions(text)) {
    if (command === MEDIA_TOOLS_COMMAND) {
      if (condition !== MEDIA_TOOLS_CONDITION) {
        fail(
          'CI_CONDITION_NOT_ALLOWED',
          `${MEDIA_TOOLS_COMMAND} carries only "${MEDIA_TOOLS_CONDITION}"`,
        );
      }
      continue;
    }
    if (condition !== DOCS_ONLY_CONDITION || !SKIPPABLE_COMMANDS.includes(command)) {
      fail(
        'CI_CONDITION_NOT_ALLOWED',
        `only the code-only steps may carry "${DOCS_ONLY_CONDITION}"; lint, format:check, test and the install always run (found "${condition}" on ${command ?? 'a step without run'})`,
      );
    }
  }
  if (conditions(text).length > 0 && !/^\s*id:\s*scope\s*$/m.test(text)) {
    fail(
      'CI_CONDITION_NOT_ALLOWED',
      'the documentation-only condition needs the ci:prepare step with id: scope',
    );
  }
  const pnpmCommands = commands.filter(
    (command) =>
      command.startsWith('pnpm ') && command !== PREPARE_COMMAND && command !== MEDIA_TOOLS_COMMAND,
  );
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
  // every step that receives a DATABASE_URL (the integration suites and, since FIX-HO-001, the
  // browser suites) gets it without a password
  const databaseUrls = text.split('\n').filter((line) => /^\s*DATABASE_URL:/.test(line));
  if (
    databaseUrls.length === 0 ||
    databaseUrls.some(
      (line) => !/^\s*DATABASE_URL:\s*postgres(ql)?:\/\/[^\s:@]+@[^\s]+$/.test(line),
    )
  ) {
    fail(
      'CI_DATABASE_URL_MISSING_OR_CREDENTIALED',
      'the integration step must receive DATABASE_URL without a password (trust authentication on the throwaway service)',
    );
  }
  const integrationEnv = stepEnvLines(text, INTEGRATION_COMMAND) ?? [];
  if (!integrationEnv.some((line) => REDIS_ISOLATION_LINE.test(line))) {
    fail(
      'CI_REDIS_ISOLATION_MISSING',
      `the integration step runs ${String(INTEGRATION_CONCURRENCY)} packages at a time and must set FIXORA_INTEGRATION_REDIS_ISOLATION: '1' in its own env block so each Redis-using package has its own logical database`,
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
