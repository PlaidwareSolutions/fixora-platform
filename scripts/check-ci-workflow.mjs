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
 *   - exactly the jobs `static`, `integration`, `browser` (the work jobs, in parallel) and `checks`
 *     (the required status), each with a timeout;
 *   - each work job runs its root commands in the order the Initial Deployment Specification
 *     (section 34) lists them, and nothing else with `pnpm`; its services are exactly the ones its
 *     suites need; it carries no job-level `if:` and needs no other job;
 *   - `checks` needs every work job, runs `if: always()` and fails unless each concluded `success`,
 *     so it can never be green or skipped while a work job is red, cancelled or skipped;
 *   - no step or job may `continue-on-error`; one run per ref (concurrency, cancel-in-progress);
 *   - the integration step receives `DATABASE_URL`, `REDIS_URL` and the Redis isolation variable, and
 *     the file carries no credential; the checkout does not persist credentials;
 *   - (owner decision, founder round 32, 2026-11-30) the one action outside the setup list is
 *     `actions/upload-artifact@v4`, at most once, only in `browser`, only as the step right after
 *     `pnpm test:e2e`, only on that step's failure, keeping only `test-results` directories of the
 *     repository for at most 7 days, with no expression, environment or tolerated failure.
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
 * The actions a work job may use, exactly (name and version), in the order each job uses them: the
 * checkout, pnpm, Node, the Turborepo cache and, in the browser job, the Playwright browser cache.
 */
export const ALLOWED_ACTIONS = Object.freeze([
  'actions/checkout@v4',
  'pnpm/action-setup@v4',
  'actions/setup-node@v4',
  'actions/cache@v4',
]);

/**
 * The failure-artifact step (owner decision, founder round 32, 2026-11-30): when the browser suites
 * fail, the Playwright traces and screenshots they already write (`trace: 'retain-on-failure'`,
 * `screenshot: 'only-on-failure'`) are uploaded and kept 7 days. It is the one action a work job may
 * use beyond `ALLOWED_ACTIONS`, and only in this exact shape. The repository is public, so the
 * artifact is downloadable by any signed-in GitHub user: the step carries no expression at all, and
 * its paths are only the Playwright output directories (`<package>/test-results`, Playwright's
 * default next to each config's `package.json`).
 */
export const ARTIFACT_STEP = Object.freeze({
  action: 'actions/upload-artifact@v4',
  job: 'browser',
  after: 'pnpm test:e2e',
  condition: "if: failure() && steps.scope.outputs.docs_only != 'true'",
  name: 'e2e-test-results',
  maxRetentionDays: 7,
  /** The `with:` inputs, exactly. */
  inputs: Object.freeze(['name', 'path', 'if-no-files-found', 'retention-days']),
});

/** One `path:` entry of the artifact step: a relative `test-results` directory, no `.`, glob or `$`. */
export const ARTIFACT_PATH_ENTRY = /^(?:[A-Za-z0-9_-]+\/)*test-results$/;

/** `uses:` values of the text, in file order. */
export function usesSteps(text) {
  return text
    .split('\n')
    .map((line) => /^\s*-?\s*uses:\s*(.+?)\s*$/.exec(line))
    .filter(Boolean)
    .map((match) => match[1]);
}

/** The frozen install every work job starts with. */
export const INSTALL_COMMAND = 'pnpm install --frozen-lockfile';

/**
 * The work jobs (owner decision of 2026-11-29: three parallel jobs for a shorter wall time) and the
 * root commands each runs, in order (Repository & Workspace Specification section 9; Initial
 * Deployment Specification section 34, in that order within each job). `contracts:validate`
 * (FIX-API-002) is the contract/schema validation step of section 34. The integration step chains the
 * restore drill rehearsal (FIX-DATA-006 D5). The browser suites (FIX-HO-001 D14) follow the pinned
 * browser install. `services` lists each job's service containers exactly; `media` says whether the
 * FFmpeg step (FIX-DIAG-009) belongs to the job (the real-binary suites run in unit and integration).
 */
export const WORK_JOBS = Object.freeze({
  static: Object.freeze({
    commands: Object.freeze([
      INSTALL_COMMAND,
      'pnpm lint',
      'pnpm format:check',
      'pnpm typecheck',
      'pnpm test:architecture',
      'pnpm test',
      'pnpm build',
      'pnpm bundles:check',
      'pnpm contracts:validate',
      'pnpm db:validate',
    ]),
    services: Object.freeze([]),
    media: true,
  }),
  integration: Object.freeze({
    commands: Object.freeze([INSTALL_COMMAND, INTEGRATION_COMMAND]),
    services: Object.freeze(['postgres', 'redis']),
    media: true,
  }),
  browser: Object.freeze({
    commands: Object.freeze([INSTALL_COMMAND, 'pnpm e2e:install', 'pnpm test:e2e']),
    services: Object.freeze(['postgres']),
    media: false,
  }),
});

/** Every root command the gate runs, job by job (the install once per work job). */
export const REQUIRED_COMMANDS = Object.freeze(
  Object.values(WORK_JOBS).flatMap((job) => job.commands),
);

/** The required status: the job branch protection names, which gates on every work job. */
export const GATE_JOB = 'checks';

/**
 * The gate's one step. It fails unless every needed job concluded `success`, so a failed, cancelled
 * or skipped work job makes `checks` red. The results arrive through `env`, not spliced into the
 * script. The comparison does not depend on the order of `needs.*.result`: every entry must be
 * `success`, and there must be exactly one per work job, so a job dropped from `needs` fails too.
 */
export const GATE_COMMAND = `test "$RESULTS" = "${Object.keys(WORK_JOBS)
  .map(() => 'success')
  .join(' ')}"`;
export const GATE_RESULTS_LINE =
  /^\s*RESULTS:\s*\$\{\{\s*join\(needs\.\*\.result,\s*' '\)\s*\}\}\s*$/;

/**
 * The preparation step (owner decision of 2026-11-01 on CI cycle time): in each work job it runs
 * right after the install, decides the documentation-only scope and prunes the task cache. It is
 * not one of the required root commands but one of the two other `pnpm` commands a job may run.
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

/**
 * Each step-level `if:` line with the `run:` command, or the `uses:` action, of the step it belongs
 * to (`undefined` when the step's first line is neither).
 */
export function conditions(text) {
  const lines = text.split('\n');
  const found = [];
  let command;
  let uses;
  for (const raw of lines) {
    const run = /^\s*-\s*run:\s*(.+?)\s*$/.exec(raw);
    const action = /^\s*-\s*uses:\s*(.+?)\s*$/.exec(raw);
    if (run || action || /^\s*-\s/.test(raw)) {
      command = run?.[1]; // a new step
      uses = action?.[1];
    }
    if (/^ {4}if:/.test(raw)) continue; // a job-level condition, checked per job
    const condition = /^\s*(?:-\s*)?(if:.*?)\s*$/.exec(raw);
    if (condition) found.push({ condition: condition[1], command, uses });
  }
  return found;
}

/**
 * The steps of a job, in order: each from its six-space `- ` line to the next line indented six
 * spaces or less (a comment between steps ends the step before it), with the step's `run:` command
 * or `uses:` action.
 */
export function stepBlocks(jobText) {
  const steps = [];
  let inSteps = false;
  let current;
  for (const line of jobText.split('\n')) {
    if (/^ {4}steps:\s*$/.test(line)) {
      inSteps = true;
      continue;
    }
    if (!inSteps || line.trim() === '') continue;
    const indent = /^( *)/.exec(line)[1].length;
    if (indent < 6) {
      inSteps = false;
      current = undefined;
    } else if (/^ {6}-\s/.test(line)) {
      current = [line];
      steps.push(current);
    } else if (indent === 6) current = undefined;
    else current?.push(line);
  }
  return steps.map((lines) => {
    const key = (name) =>
      lines
        .map((line) => new RegExp(`^\\s*(?:-\\s*)?${name}:\\s*(.+?)\\s*$`).exec(line))
        .find(Boolean)?.[1];
    return { lines, text: lines.join('\n'), run: key('run'), uses: key('uses') };
  });
}

/** Content findings for the failure-artifact step (`ARTIFACT_STEP`); empty when it is exact. */
export function artifactStepProblems(step) {
  const problems = [];
  if (step.lines[0] !== `      - uses: ${ARTIFACT_STEP.action}`) {
    problems.push(`its first line is "- uses: ${ARTIFACT_STEP.action}"`);
  }
  if (/\$\{\{/.test(step.text)) {
    problems.push('it carries no ${{ }} expression (no env, secret or context value)');
  }
  if (/continue-on-error/.test(step.text)) problems.push('it does not continue on error');
  const keys = [];
  const inputs = new Map();
  const paths = [];
  let stepKey;
  let input;
  for (const line of step.lines.slice(1)) {
    if (/^\s*#/.test(line)) continue;
    const indent = /^( *)/.exec(line)[1].length;
    const pair = /^\s*([A-Za-z0-9_-]+):\s*(.*?)\s*$/.exec(line);
    if (indent === 8 && pair) {
      stepKey = pair[1];
      input = undefined;
      keys.push(pair[1]);
      if (pair[1] === 'if' && `if: ${pair[2]}` !== ARTIFACT_STEP.condition) {
        problems.push(`its condition is exactly "${ARTIFACT_STEP.condition}"`);
      }
    } else if (indent === 10 && stepKey === 'with' && pair) {
      input = pair[1];
      if (inputs.has(input)) problems.push(`with: ${input} appears once`);
      inputs.set(input, pair[2]);
      if (input === 'path' && pair[2] !== '|') paths.push(pair[2]);
    } else if (indent >= 12 && input === 'path' && inputs.get('path') === '|') {
      paths.push(line.trim());
    } else {
      problems.push(`unexpected line "${line.trim()}"`);
    }
  }
  if (keys.length !== 2 || !keys.includes('if') || !keys.includes('with')) {
    problems.push(`its keys are exactly uses, if and with (found: ${keys.join(', ') || 'none'})`);
  }
  const names = [...inputs.keys()];
  if (
    names.length !== ARTIFACT_STEP.inputs.length ||
    ARTIFACT_STEP.inputs.some((name) => !inputs.has(name))
  ) {
    problems.push(
      `its inputs are exactly ${ARTIFACT_STEP.inputs.join(', ')} (found: ${names.join(', ') || 'none'})`,
    );
  }
  if (inputs.has('name') && inputs.get('name') !== ARTIFACT_STEP.name) {
    problems.push(`name: ${ARTIFACT_STEP.name}`);
  }
  if (inputs.has('if-no-files-found') && inputs.get('if-no-files-found') !== 'ignore') {
    problems.push('if-no-files-found: ignore');
  }
  const retention = inputs.get('retention-days');
  if (
    retention !== undefined &&
    (!/^[1-9]\d*$/.test(retention) || Number(retention) > ARTIFACT_STEP.maxRetentionDays)
  ) {
    problems.push(
      `retention-days is a whole number of at most ${String(ARTIFACT_STEP.maxRetentionDays)} (found: ${retention})`,
    );
  }
  if (inputs.has('path')) {
    const bad = paths.filter((path) => !ARTIFACT_PATH_ENTRY.test(path));
    if (paths.length === 0 || bad.length > 0) {
      problems.push(
        `path lists only test-results directories inside the repository, no ".", glob or expression (found: ${bad.join(', ') || 'none'})`,
      );
    }
  }
  return problems;
}

/**
 * Findings for the failure-artifact step across the workflow: none in any job but `browser`, at most
 * one there, right after the browser suites, and in exactly its shape.
 */
function checkArtifactSteps(jobs, fail) {
  const isArtifact = (step) => step.uses !== undefined && /upload-artifact/.test(step.uses);
  for (const job of jobs) {
    const steps = stepBlocks(job.text);
    const found = steps.flatMap((step, at) => (isArtifact(step) ? [{ step, at }] : []));
    if (found.length === 0) continue;
    if (job.id !== ARTIFACT_STEP.job) {
      fail(
        'CI_ARTIFACT_STEP_MISPLACED',
        `${job.id}: ${ARTIFACT_STEP.action} belongs only to the ${ARTIFACT_STEP.job} job`,
      );
      continue;
    }
    if (found.length > 1) {
      fail('CI_ARTIFACT_STEP_MISPLACED', `${job.id}: ${ARTIFACT_STEP.action} appears at most once`);
    }
    const suites = steps.findIndex((step) => step.run === ARTIFACT_STEP.after);
    for (const { step, at } of found) {
      if (suites === -1 || at !== suites + 1) {
        fail(
          'CI_ARTIFACT_STEP_MISPLACED',
          `${job.id}: ${ARTIFACT_STEP.action} is the step right after ${ARTIFACT_STEP.after}`,
        );
      }
      for (const problem of artifactStepProblems(step)) {
        fail('CI_ARTIFACT_STEP_INVALID', `${job.id}: the ${ARTIFACT_STEP.action} step: ${problem}`);
      }
    }
  }
}

/** `run:` lines of the text, in file order, trimmed. */
export function runCommands(text) {
  return text
    .split('\n')
    .map((line) => /^\s*-\s*run:\s*(.+?)\s*$/.exec(line))
    .filter(Boolean)
    .map((match) => match[1]);
}

/**
 * The jobs of the workflow, in file order: each job id (a two-space key under `jobs:`) with the text
 * of its block. The workflow is written in the flat style these checks expect.
 */
export function jobBlocks(text) {
  const lines = text.split('\n');
  const at = lines.findIndex((line) => /^jobs:\s*$/.test(line));
  if (at === -1) return [];
  const jobs = [];
  let current;
  for (const line of lines.slice(at + 1)) {
    if (/^\S/.test(line)) break; // the next top-level key
    const id = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line);
    if (id) {
      current = { id: id[1], lines: [] };
      jobs.push(current);
      continue;
    }
    current?.lines.push(line);
  }
  return jobs.map((job) => ({ id: job.id, text: job.lines.join('\n') }));
}

/** A job-level key's value (four-space key in the job block), or `undefined`. */
function jobKey(jobText, key) {
  const match = new RegExp(`^ {4}${key}:\\s*(.*?)\\s*$`, 'm').exec(jobText);
  return match?.[1];
}

/** The service container names of a job (six-space keys under `services:`). */
export function jobServices(jobText) {
  const lines = jobText.split('\n');
  const at = lines.findIndex((line) => /^ {4}services:\s*$/.test(line));
  if (at === -1) return [];
  const names = [];
  for (const line of lines.slice(at + 1)) {
    if (line.trim() === '') continue;
    if (/^ {0,4}\S/.test(line)) break;
    const name = /^ {6}([A-Za-z0-9_-]+):\s*$/.exec(line);
    if (name) names.push(name[1]);
  }
  return names;
}

/** The jobs a job needs, from `needs: [a, b]`, or `[]`. */
export function jobNeeds(jobText) {
  const value = jobKey(jobText, 'needs');
  if (value === undefined) return [];
  const list = /^\[(.*)\]$/.exec(value);
  return (list ? list[1].split(',') : [value]).map((item) => item.trim()).filter(Boolean);
}

/** Findings for one work job: its commands in order, preparation, conditions, services. */
function checkWorkJob(id, jobText, spec, fail) {
  const commands = runCommands(jobText);
  const prepareAt = commands.indexOf(PREPARE_COMMAND);
  if (prepareAt !== 1 || commands.lastIndexOf(PREPARE_COMMAND) !== prepareAt) {
    fail(
      'CI_PREPARE_MISPLACED',
      `${id}: ${PREPARE_COMMAND} runs once, right after the frozen install`,
    );
  }
  const mediaAt = commands.indexOf(MEDIA_TOOLS_COMMAND);
  if (
    spec.media
      ? mediaAt !== prepareAt + 1 || commands.lastIndexOf(MEDIA_TOOLS_COMMAND) !== mediaAt
      : mediaAt !== -1
  ) {
    fail(
      'CI_PREPARE_MISPLACED',
      spec.media
        ? `${id}: ${MEDIA_TOOLS_COMMAND} runs once, right after ${PREPARE_COMMAND}`
        : `${id}: ${MEDIA_TOOLS_COMMAND} does not belong to this job`,
    );
  }
  const jobConditions = conditions(jobText);
  for (const { condition, command, uses } of jobConditions) {
    // the failure-artifact step's own condition is checked with the step (checkArtifactSteps)
    if (id === ARTIFACT_STEP.job && uses === ARTIFACT_STEP.action) continue;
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
  if (jobConditions.length > 0 && !/^\s*id:\s*scope\s*$/m.test(jobText)) {
    fail(
      'CI_CONDITION_NOT_ALLOWED',
      `${id}: the documentation-only condition needs the ci:prepare step with id: scope`,
    );
  }
  const pnpmCommands = commands.filter(
    (command) =>
      command.startsWith('pnpm ') && command !== PREPARE_COMMAND && command !== MEDIA_TOOLS_COMMAND,
  );
  const expected = [...spec.commands];
  if (pnpmCommands.length !== expected.length || pnpmCommands.some((c, i) => c !== expected[i])) {
    fail(
      'CI_COMMANDS_MISMATCH',
      `${id}: pnpm commands must be exactly, in order: ${expected.join(' | ')} (found: ${pnpmCommands.join(' | ') || 'none'})`,
    );
  }
  if (commands.some((command) => !command.startsWith('pnpm '))) {
    fail('CI_FOREIGN_RUN_STEP', `${id}: every run step is a pnpm root command; nothing else runs`);
  }
  const actions = usesSteps(jobText);
  const foreign = actions.filter(
    (action) =>
      !ALLOWED_ACTIONS.includes(action) &&
      !(id === ARTIFACT_STEP.job && action === ARTIFACT_STEP.action),
  );
  if (foreign.length > 0) {
    fail(
      'CI_FOREIGN_ACTION',
      `${id}: a work job uses only ${ALLOWED_ACTIONS.join(', ')}${id === ARTIFACT_STEP.job ? ` and ${ARTIFACT_STEP.action}` : ''} (found: ${foreign.join(', ')})`,
    );
  }
  const setup = ALLOWED_ACTIONS.slice(0, 3);
  if (setup.some((action, i) => actions[i] !== action)) {
    fail('CI_FOREIGN_ACTION', `${id}: a work job starts with ${setup.join(', ')}, in that order`);
  }
  if (jobKey(jobText, 'if') !== undefined || jobNeeds(jobText).length > 0) {
    fail(
      'CI_JOB_NOT_ALWAYS_RUN',
      `${id}: a work job carries no job-level if: and needs no other job`,
    );
  }
  const services = jobServices(jobText);
  if (
    services.length !== spec.services.length ||
    spec.services.some((name) => !services.includes(name))
  ) {
    fail(
      'CI_SERVICES_MISMATCH',
      `${id}: services must be exactly ${spec.services.join(', ') || 'none'} (found: ${services.join(', ') || 'none'})`,
    );
  }
  if (!/persist-credentials:\s*false/.test(jobText)) {
    fail(
      'CI_CHECKOUT_PERSISTS_CREDENTIALS',
      `${id}: actions/checkout must set persist-credentials: false`,
    );
  }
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
  // a `defaults:` block or a `shell:` could run every step under another interpreter or options
  // (for example `bash {0}` without -e); only the runner's default shell runs the steps
  if (/^\s*defaults:/m.test(text) || /^\s*-?\s*shell:/m.test(text)) {
    fail(
      'CI_SHELL_CHANGED',
      'no defaults: and no shell: anywhere; every step runs in the default shell',
    );
  }
  if (/continue-on-error/.test(text)) {
    fail('CI_CONTINUE_ON_ERROR', 'no step and no job may continue on error');
  }
  if (
    !/^concurrency:\s*\n\s{2}group:\s*ci-\$\{\{\s*github\.ref\s*\}\}\s*\n\s{2}cancel-in-progress:\s*true\s*$/m.test(
      text,
    )
  ) {
    fail(
      'CI_CONCURRENCY_CHANGED',
      'one run per ref: concurrency group ci-${{ github.ref }} with cancel-in-progress',
    );
  }

  const jobs = jobBlocks(text);
  const ids = jobs.map((job) => job.id);
  const expectedIds = [...Object.keys(WORK_JOBS), GATE_JOB];
  if (ids.length !== expectedIds.length || expectedIds.some((id) => !ids.includes(id))) {
    fail(
      'CI_JOBS_MISMATCH',
      `the jobs must be exactly ${expectedIds.join(', ')} (found: ${ids.join(', ') || 'none'})`,
    );
  }
  for (const job of jobs) {
    if (!/^ {4}timeout-minutes:\s*\d+\s*$/m.test(job.text)) {
      fail('CI_TIMEOUT_MISSING', `${job.id}: the job must declare timeout-minutes`);
    }
    const spec = WORK_JOBS[job.id];
    if (spec !== undefined) checkWorkJob(job.id, job.text, spec, fail);
  }
  checkArtifactSteps(jobs, fail);

  const gate = jobs.find((job) => job.id === GATE_JOB);
  if (gate !== undefined) {
    if (jobKey(gate.text, 'name') !== GATE_JOB) {
      fail('CI_GATE_WEAKENED', `the gate job's name is exactly ${GATE_JOB} (the required status)`);
    }
    const needs = jobNeeds(gate.text);
    const work = Object.keys(WORK_JOBS);
    if (needs.length !== work.length || needs.some((id, i) => id !== work[i])) {
      fail(
        'CI_GATE_WEAKENED',
        `${GATE_JOB} needs exactly [${work.join(', ')}] in that order (found: [${needs.join(', ')}])`,
      );
    }
    if (jobKey(gate.text, 'if') !== 'always()') {
      fail(
        'CI_GATE_WEAKENED',
        `${GATE_JOB} carries if: always(), so a failed or cancelled job cannot leave it skipped (a skipped required check passes)`,
      );
    }
    const gateCommands = runCommands(gate.text);
    if (gateCommands.length !== 1 || gateCommands[0] !== GATE_COMMAND) {
      fail('CI_GATE_WEAKENED', `${GATE_JOB} runs exactly one step: ${GATE_COMMAND}`);
    }
    if (
      !(stepEnvLines(gate.text, GATE_COMMAND) ?? []).some((line) => GATE_RESULTS_LINE.test(line))
    ) {
      fail(
        'CI_GATE_WEAKENED',
        `${GATE_JOB} reads RESULTS: \${{ join(needs.*.result, ' ') }} through env`,
      );
    }
    // a step-level condition could skip the gate step, and a job whose only step is skipped succeeds
    if (/^ {8}if:/m.test(gate.text) || /^ {6}- if:/m.test(gate.text)) {
      fail(
        'CI_GATE_WEAKENED',
        `${GATE_JOB}: the gate step carries no if: (a skipped gate step passes)`,
      );
    }
    if (jobServices(gate.text).length > 0 || /uses:/.test(gate.text)) {
      fail('CI_GATE_WEAKENED', `${GATE_JOB} checks out nothing and runs no action or service`);
    }
  }

  // every step that receives a DATABASE_URL (the integration and browser suites) gets it without a
  // password
  const databaseUrls = text.split('\n').filter((line) => /^\s*DATABASE_URL:/.test(line));
  if (
    databaseUrls.length === 0 ||
    databaseUrls.some(
      (line) => !/^\s*DATABASE_URL:\s*postgres(ql)?:\/\/[^\s:@]+@[^\s]+$/.test(line),
    )
  ) {
    fail(
      'CI_DATABASE_URL_MISSING_OR_CREDENTIALED',
      'the integration and browser steps must receive DATABASE_URL without a password (trust authentication on the throwaway service)',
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
      `check-ci-workflow OK ${path} runs ${String(REQUIRED_COMMANDS.length)} root commands in ${String(Object.keys(WORK_JOBS).length)} parallel jobs gated by ${GATE_JOB}, with read-only permissions and no credential`,
    );
  }
  return findings.length === 0 ? 0 : 1;
}

const invokedDirectly =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) process.exitCode = main(process.argv.slice(2));
