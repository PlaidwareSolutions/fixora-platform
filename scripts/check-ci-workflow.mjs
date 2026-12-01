#!/usr/bin/env node
/**
 * FIX-DEP-006 - deterministic check of the CI workflow's shape.
 *
 * `.github/workflows/ci.yml` is the gate every pull request passes before a human may merge it.
 * This script reads the file as text (no YAML dependency; the workflow is written in the flat
 * style these checks expect) and reports a finding for every departure from the contract:
 *
 *   - it runs on `pull_request` (opened, synchronize, reopened and ready_for_review, so marking a
 *     draft ready runs the gate) and on `push` to `main`;
 *   - the token is read-only (`permissions: contents: read`, no `write`);
 *   - dependencies are installed from the lockfile (`pnpm install --frozen-lockfile`);
 *   - exactly the jobs `static`, `integration`, `browser` (the work jobs, in parallel) and `checks`
 *     (the required status), each with a timeout;
 *   - (CI speed, 2026-12) each work job carries exactly the draft condition as its job-level `if:`,
 *     so a draft pull request runs no work job and `checks` is red until it is marked ready; the
 *     integration and browser jobs are matrices of fixed parts with `fail-fast: false`, each part
 *     handed to `scripts/ci-suites.mjs` through `CI_SUITE_PART: ${{ matrix.part }}`;
 *   - each work job runs its root commands in the order the Initial Deployment Specification
 *     (section 34) lists them, and nothing else with `pnpm`; its services are exactly the ones its
 *     suites need; it needs no other job;
 *   - `checks` needs every work job, runs `if: always()` and fails unless each concluded `success`,
 *     so it can never be green or skipped while a work job is red, cancelled or skipped;
 *   - no step or job may `continue-on-error`; a pull request has one run per ref (a newer push
 *     cancels the older run), and every push to main runs to the end in its own group (a cancelled
 *     main run skipped its deploy);
 *   - the integration step receives `DATABASE_URL`, `REDIS_URL` and the Redis isolation variable, and
 *     the file carries no credential; the checkout does not persist credentials;
 *   - (owner decision, founder round 32, 2026-11-30) the one action outside the setup list is
 *     `actions/upload-artifact@v4`, at most once, only in `browser`, only as the step right after
 *     `pnpm test:e2e`, only on that step's failure, keeping only `test-results` directories of the
 *     repository for at most 7 days, with no expression, environment or tolerated failure; every
 *     line of the file that names `upload-artifact` lies inside that one validated step, and the
 *     action and its condition are exempt only when it validates (the condition by its line number);
 *   - the reader is line-based, so the file uses LF line endings and each job's `steps:` (its last key)
 *     holds only `- run:` or `- uses:` steps at six spaces (no other run or uses key in a step),
 *     their lines at eight or more, and comments;
 *     anything else there (a bare `-`, a flow-style step, another indent, a comment that would end the
 *     section early) is a finding rather than a line the checks silently skip.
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
 * The integration step: one part of the suites (`scripts/ci-suites.mjs`: every package but the API
 * four at a time then the restore drill rehearsal, or half of the API's files). Since 2026-11 (CI run
 * time) each package's suites run in their own database and, with
 * `FIXORA_INTEGRATION_REDIS_ISOLATION=1`, their own logical Redis database
 * (`@fixora/test-utils/integration`), so packages no longer share the schemas they drop; files still
 * run one at a time within a package.
 */
export const INTEGRATION_CONCURRENCY = 4;
export const INTEGRATION_COMMAND = 'pnpm ci:integration';
/** The browser step: one part of the browser suites (`scripts/ci-suites.mjs`). */
export const E2E_COMMAND = 'pnpm ci:e2e';

/** The job-level condition of every work job: a draft pull request runs none (CI speed, 2026-12). */
export const DRAFT_CONDITION = 'github.event.pull_request.draft != true';

/** The pull request activity types that run the gate: the defaults, and a draft marked ready. */
export const PULL_REQUEST_TYPES = '[opened, synchronize, reopened, ready_for_review]';

/** The step variable that hands a part to the suites script, read from the job's matrix. */
export const PART_ENV_LINE = /^\s*CI_SUITE_PART:\s*\$\{\{\s*matrix\.part\s*\}\}\s*$/;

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
  after: E2E_COMMAND,
  condition: "if: failure() && steps.scope.outputs.docs_only != 'true'",
  /** One artifact per browser part; the part number is the step's one expression. */
  name: 'e2e-test-results-${{ matrix.part }}',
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
    parts: '[rest, api-1, api-2]',
  }),
  browser: Object.freeze({
    commands: Object.freeze([INSTALL_COMMAND, 'pnpm e2e:install', E2E_COMMAND]),
    services: Object.freeze(['postgres']),
    media: false,
    parts: '[1, 2, 3, 4]',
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
  E2E_COMMAND,
]);

/**
 * Each step-level `if:` line with the `run:` command, or the `uses:` action, of the step it belongs
 * to (`undefined` when the step's first line is neither), and its line number in `text`.
 */
export function conditions(text) {
  const lines = text.split('\n');
  const found = [];
  let command;
  let uses;
  lines.forEach((raw, line) => {
    const run = /^\s*-\s*run:\s*(.+?)\s*$/.exec(raw);
    const action = /^\s*-\s*uses:\s*(.+?)\s*$/.exec(raw);
    if (run || action || /^\s*-\s/.test(raw)) {
      command = run?.[1]; // a new step
      uses = action?.[1];
    }
    if (/^ {4}if:/.test(raw)) return; // a job-level condition, checked per job
    const condition = /^\s*(?:-\s*)?(if:.*?)\s*$/.exec(raw);
    if (condition) found.push({ condition: condition[1], command, uses, line });
  });
  return found;
}

/** A step's first line: six spaces, a dash, one space and a plain block-mapping key. */
const STEP_START = /^ {6}- [A-Za-z0-9_-]+:(?:\s|$)/;

/**
 * One non-comment line of a step below its dash line. The reader reads every value from its own
 * line, so a value may not go on to the next line (a plain scalar continued there would be read as
 * the first line alone, for example `- run: pnpm lint` followed by `|| true`). A line at eight
 * spaces is a key of the step; a line at ten spaces is a key under an eight-space key whose value is
 * empty (a mapping such as `with:` or `env:`, never `run` or `if`); a line at twelve or more belongs
 * only to a `|` block-scalar input at ten spaces. Every other line is a problem.
 */
/**
 * Whether a key line's value opens a quoted or flow value it does not close on the same line (YAML
 * would carry it over the next lines, which the line reader would take as keys of their own).
 */
export function opensMultiLineValue(line) {
  const value = /^\s*(?:-\s+)?[A-Za-z0-9_-]+:\s+(.*?)\s*$/.exec(line)?.[1];
  if (value === undefined) return false;
  if (value.startsWith('"')) return !/^"(?:[^"\\]|\\.)*"(?:\s+#.*)?$/.test(value);
  if (value.startsWith("'")) return !/^'(?:[^']|'')*'(?:\s+#.*)?$/.test(value);
  if (value.startsWith('[')) return !/^\[[^\]]*\](?:\s+#.*)?$/.test(value);
  if (value.startsWith('{')) return !/^\{[^}]*\}(?:\s+#.*)?$/.test(value);
  return false;
}

function nesting(step, line, indent, problems) {
  const key = /^ *([A-Za-z0-9_-]+):(?:\s+(.*?))?\s*$/.exec(line);
  if (indent === 8) {
    if (key) {
      step.key8 = { name: key[1], value: key[2] ?? '' };
      step.key10 = undefined;
    } else {
      problems.push(`"${line.trim()}" is not a key of its step (a value goes on one line)`);
    }
    return;
  }
  const mapping =
    step.key8 !== undefined && step.key8.value === '' && !['run', 'if'].includes(step.key8.name);
  if (indent === 10 && mapping && key) {
    step.key10 = { value: key[2] ?? '' };
    return;
  }
  if (indent >= 12 && mapping && step.key10?.value === '|') return;
  problems.push(
    `"${line.trim()}" continues a value on another line (only with:, env: and a | input hold more-indented lines)`,
  );
}

/**
 * The steps of a job and the lines the step reader cannot account for. `steps:` is the job's last
 * key. Each step runs from its six-space `- key:` line over the lines indented eight spaces or more;
 * a comment at six spaces ends the step before it. Every other line inside the section is a problem,
 * so YAML the line reader would misread (a bare `-`, a flow-style step, steps at another indent, a
 * key or a comment that would end the section while step lines follow, or a step's line after a
 * comment that ended it) fails closed. Comments at less than six spaces may only close the job.
 * Each step keeps its lines with their line numbers in `jobText`.
 */
export function stepsLayout(jobText) {
  const lines = jobText.split('\n');
  const steps = [];
  const problems = [];
  const headers = lines.flatMap((line, i) => (/^ {4}steps:/.test(line) ? [i] : []));
  if (headers.length !== 1) {
    problems.push(
      `a job has exactly one steps: line at four spaces (found ${String(headers.length)})`,
    );
    return { steps, problems };
  }
  const at = headers[0];
  if (!/^ {4}steps:\s*$/.test(lines[at])) {
    problems.push(`"${lines[at].trim()}": steps: carries no value, anchor or comment`);
    return { steps, problems };
  }
  let current;
  let closed = false;
  for (let i = at + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.trim() === '') continue;
    const indent = /^( *)/.exec(line)[1].length;
    const comment = line.trimStart().startsWith('#');
    if (closed) {
      if (!comment) problems.push(`"${line.trim()}" follows a comment that closed the steps`);
    } else if (indent < 6) {
      current = undefined;
      if (comment) closed = true;
      else problems.push(`"${line.trim()}" after steps: (steps is the job's last key)`);
    } else if (indent === 6) {
      current = undefined;
      if (comment) continue;
      if (STEP_START.test(line)) {
        if (opensMultiLineValue(line)) {
          problems.push(`"${line.trim()}": a quoted or flow value closes on its own line`);
        }
        // the command or action is on the dash line, where the command and action lists read it
        if (!/^ {6}- (?:run|uses):/.test(line)) {
          problems.push(`"${line.trim()}": a step's first key is run or uses`);
        }
        current = { lines: [line], at: [i], key8: undefined, key10: undefined };
        steps.push(current);
      } else {
        problems.push(`"${line.trim()}" is not a step of the form "- key: value" at six spaces`);
      }
    } else if (indent >= 8 && current !== undefined) {
      if (/^\s*(?:run|uses):/.test(line)) {
        problems.push(`"${line.trim()}": run and uses appear only on a step's dash line`);
      }
      if (!comment) {
        nesting(current, line, indent, problems);
        if (opensMultiLineValue(line)) {
          problems.push(`"${line.trim()}": a quoted or flow value closes on its own line`);
        }
      }
      current.lines.push(line);
      current.at.push(i);
    } else if (!comment) {
      problems.push(`"${line.trim()}" belongs to no step`);
    }
  }
  return {
    steps: steps.map(({ lines: own, at: numbers }) => {
      const key = (name) =>
        own
          .map((line) => new RegExp(`^\\s*(?:-\\s*)?${name}:\\s*(.+?)\\s*$`).exec(line))
          .find(Boolean)?.[1];
      return {
        lines: own,
        at: numbers,
        text: own.join('\n'),
        run: key('run'),
        uses: key('uses'),
      };
    }),
    problems,
  };
}

/** The steps of a job, in order (`stepsLayout`), each with its `run:` command or `uses:` action. */
export function stepBlocks(jobText) {
  return stepsLayout(jobText).steps;
}

/**
 * Content findings for the failure-artifact step (`ARTIFACT_STEP`), empty when it is exact, and the
 * line number (in its job's text) of its one `if:` line.
 */
export function artifactStepProblems(step) {
  const problems = [];
  if (step.lines[0] !== `      - uses: ${ARTIFACT_STEP.action}`) {
    problems.push(`its first line is "- uses: ${ARTIFACT_STEP.action}"`);
  }
  // the name's part number is the one expression allowed: a fixed matrix value, never an env,
  // secret or context value
  if (/\$\{\{/.test(step.text.replace(`name: ${ARTIFACT_STEP.name}`, ''))) {
    problems.push(
      'it carries no ${{ }} expression but the part number in its name (no env, secret or context value)',
    );
  }
  if (/continue-on-error/.test(step.text)) problems.push('it does not continue on error');
  const keys = [];
  const inputs = new Map();
  const paths = [];
  let stepKey;
  let input;
  let ifLine;
  step.lines.slice(1).forEach((line, n) => {
    const indent = /^( *)/.exec(line)[1].length;
    // inside the path block a "#" line is a path, not a comment
    if (indent >= 12 && input === 'path' && inputs.get('path') === '|') {
      paths.push(line.trim());
      return;
    }
    if (/^\s*#/.test(line)) return;
    const pair = /^\s*([A-Za-z0-9_-]+):\s*(.*?)\s*$/.exec(line);
    if (indent === 8 && pair) {
      stepKey = pair[1];
      input = undefined;
      keys.push(pair[1]);
      if (pair[1] === 'with' && pair[2] !== '') {
        problems.push(`with: carries no value (found "${pair[2]}")`);
      }
      if (pair[1] === 'if') {
        ifLine = step.at[n + 1];
        if (`if: ${pair[2]}` !== ARTIFACT_STEP.condition) {
          problems.push(`its condition is exactly "${ARTIFACT_STEP.condition}"`);
        }
      }
    } else if (indent === 10 && stepKey === 'with' && pair) {
      input = pair[1];
      if (inputs.has(input)) problems.push(`with: ${input} appears once`);
      inputs.set(input, pair[2]);
      if (input === 'path' && pair[2] !== '|') paths.push(pair[2]);
    } else {
      problems.push(`unexpected line "${line.trim()}"`);
    }
  });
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
  return { problems, ifLine };
}

/**
 * Findings for the failure-artifact step across the workflow: none in any job but `browser`, at most
 * one there, right after the browser suites, in exactly its shape, and every line of the file that
 * names `upload-artifact` inside that one validated step. Returns the allowance the browser job's
 * checks use, `{ ifLine }` (the line number of the step's `if:` in the browser job's text), only
 * when all of that holds; otherwise `undefined`, and the action and its condition stay refused.
 */
function checkArtifactSteps(text, jobs, fail) {
  const isArtifact = (step) => step.uses !== undefined && /upload-artifact/.test(step.uses);
  const mentions = text.split('\n').filter((line) => /upload-artifact/.test(line)).length;
  let validated = 0;
  let allowance;
  let clean = true;
  for (const job of jobs) {
    const steps = stepBlocks(job.text);
    const found = steps.flatMap((step, at) => (isArtifact(step) ? [{ step, at }] : []));
    if (found.length === 0) continue;
    if (job.id !== ARTIFACT_STEP.job) {
      clean = false;
      fail(
        'CI_ARTIFACT_STEP_MISPLACED',
        `${job.id}: ${ARTIFACT_STEP.action} belongs only to the ${ARTIFACT_STEP.job} job`,
      );
      continue;
    }
    if (found.length > 1) {
      clean = false;
      fail('CI_ARTIFACT_STEP_MISPLACED', `${job.id}: ${ARTIFACT_STEP.action} appears at most once`);
    }
    const suites = steps.findIndex((step) => step.run === ARTIFACT_STEP.after);
    for (const { step, at } of found) {
      if (suites === -1 || at !== suites + 1) {
        clean = false;
        fail(
          'CI_ARTIFACT_STEP_MISPLACED',
          `${job.id}: ${ARTIFACT_STEP.action} is the step right after ${ARTIFACT_STEP.after}`,
        );
      }
      const { problems, ifLine } = artifactStepProblems(step);
      for (const problem of problems) {
        fail('CI_ARTIFACT_STEP_INVALID', `${job.id}: the ${ARTIFACT_STEP.action} step: ${problem}`);
      }
      validated += 1;
      if (problems.length > 0) clean = false;
      else allowance = { ifLine };
    }
  }
  if (mentions !== validated) {
    fail(
      'CI_ARTIFACT_STEP_MISPLACED',
      `every line naming upload-artifact is the uses: line of the one validated ${ARTIFACT_STEP.job} step (found ${String(mentions)} lines, ${String(validated)} steps)`,
    );
    clean = false;
  }
  return clean && validated === 1 ? allowance : undefined;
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
    // the next top-level key; a comment at column 0 stays with the job it is in, so the step reader
    // sees it (and refuses it inside steps)
    if (/^[^\s#]/.test(line)) break;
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

/**
 * A job's matrix parts: the value of `part:` when its `strategy:` block is exactly `fail-fast: false`
 * and `matrix:` with one `part:` list (so no part can be dropped by another failing, and no other
 * dimension or include/exclude multiplies or changes the parts); `undefined` without a strategy,
 * and `'invalid'` for any other strategy.
 */
export function matrixParts(jobText) {
  const lines = jobText.split('\n');
  const at = lines.findIndex((line) => /^ {4}strategy:/.test(line));
  if (at === -1) return undefined;
  const block = [];
  for (const line of lines.slice(at + 1)) {
    if (line.trim() === '' || /^\s*#/.test(line)) continue;
    if (/^ {0,4}\S/.test(line)) break;
    block.push(line);
  }
  const part = /^ {8}part:\s*(\[[^\]]*\])\s*$/.exec(block[2] ?? '');
  if (
    lines[at] !== '    strategy:' ||
    block.length !== 3 ||
    block[0] !== '      fail-fast: false' ||
    block[1] !== '      matrix:' ||
    part === null
  ) {
    return 'invalid';
  }
  return part[1];
}

/** The jobs a job needs, from `needs: [a, b]`, or `[]`. */
export function jobNeeds(jobText) {
  const value = jobKey(jobText, 'needs');
  if (value === undefined) return [];
  const list = /^\[(.*)\]$/.exec(value);
  return (list ? list[1].split(',') : [value]).map((item) => item.trim()).filter(Boolean);
}

/** Findings for one work job: its commands in order, preparation, conditions, services. */
function checkWorkJob(id, jobText, spec, fail, artifact) {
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
  for (const { condition, command, line } of jobConditions) {
    // the one validated failure-artifact step's own if: line, by line number (checkArtifactSteps)
    if (id === ARTIFACT_STEP.job && artifact !== undefined && line === artifact.ifLine) continue;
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
      !(id === ARTIFACT_STEP.job && artifact !== undefined && action === ARTIFACT_STEP.action),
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
  if (jobKey(jobText, 'if') !== DRAFT_CONDITION || jobNeeds(jobText).length > 0) {
    fail(
      'CI_JOB_NOT_ALWAYS_RUN',
      `${id}: a work job's only job-level if: is exactly "${DRAFT_CONDITION}" and it needs no other job`,
    );
  }
  const strategy = matrixParts(jobText);
  if (spec.parts === undefined ? strategy !== undefined : strategy !== spec.parts) {
    fail(
      'CI_MATRIX_CHANGED',
      spec.parts === undefined
        ? `${id}: a single job, no strategy:`
        : `${id}: strategy is exactly fail-fast: false and matrix part: ${spec.parts} (found: ${strategy ?? 'none'})`,
    );
  }
  if (spec.parts !== undefined) {
    const suite = spec.commands[spec.commands.length - 1];
    if (!(stepEnvLines(jobText, suite) ?? []).some((line) => PART_ENV_LINE.test(line))) {
      fail(
        'CI_MATRIX_CHANGED',
        `${id}: the ${suite} step receives CI_SUITE_PART: \${{ matrix.part }} in its own env block`,
      );
    }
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
  // the key itself, at ten spaces directly under the checkout step's with: (a comment or a line of
  // another value does not count)
  const persists = (step) => {
    let parent;
    return step.lines.slice(1).some((line) => {
      const key8 = /^ {8}([A-Za-z0-9_-]+):/.exec(line);
      if (key8) parent = key8[1];
      return parent === 'with' && /^ {10}persist-credentials:\s*false\s*$/.test(line);
    });
  };
  const checkouts = stepBlocks(jobText).filter((step) => step.uses === ALLOWED_ACTIONS[0]);
  if (checkouts.length === 0 || !checkouts.every(persists)) {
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
  const prTypes = /^ {2}pull_request:\s*\n {4}types:\s*(.*?)\s*\n(?! {4,}\S)/m.exec(text);
  if (prTypes === null || prTypes[1] !== PULL_REQUEST_TYPES) {
    fail(
      'CI_TRIGGER_PULL_REQUEST_MISSING',
      `pull_request carries exactly types: ${PULL_REQUEST_TYPES} (a draft marked ready runs the gate)`,
    );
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
    !/^concurrency:\n {2}group: ci-\$\{\{ github\.event_name == 'pull_request' && github\.ref \|\| github\.sha \}\}\n {2}cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}\n(?! )/m.test(
      text,
    ) ||
    (text.match(/^\s*(?:concurrency|cancel-in-progress):/gm) ?? []).length !== 2
  ) {
    fail(
      'CI_CONCURRENCY_CHANGED',
      "one run per pull request ref, cancelled by a newer one, and one group per main commit, never cancelled: group ci-${{ github.event_name == 'pull_request' && github.ref || github.sha }} with cancel-in-progress ${{ github.event_name == 'pull_request' }}, and no other concurrency",
    );
  }

  // the step reader below is line-based: a carriage return would hide what a line ends with
  if (text.includes('\r')) {
    fail('CI_STEPS_UNREADABLE', 'the workflow uses LF line endings only');
  }
  const jobs = jobBlocks(text);
  const artifact = checkArtifactSteps(text, jobs, fail);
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
    for (const problem of stepsLayout(job.text).problems) {
      fail('CI_STEPS_UNREADABLE', `${job.id}: ${problem}`);
    }
    if (spec !== undefined) checkWorkJob(job.id, job.text, spec, fail, artifact);
  }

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
      `the integration step runs up to ${String(INTEGRATION_CONCURRENCY)} packages at a time and must set FIXORA_INTEGRATION_REDIS_ISOLATION: '1' in its own env block so each Redis-using package has its own logical database`,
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
