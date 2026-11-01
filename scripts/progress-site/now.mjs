#!/usr/bin/env node
/**
 * Sets the "Now" status block in the description of an open pull request (owner request of
 * 2026-11-01; see README.md, "The Now tile"). The engineering lead runs it at every step change of
 * a requirement; the progress-site Worker shows the newest block as the first live status tile.
 *
 *   node scripts/progress-site/now.mjs --pr <n> --step <step> --detail "<text>"
 *        [--waiting "<question>"] [--log "<text>"]
 *
 * Steps: research, plan, implement, checks, review, fixes, ready, merge, reconcile, and waiting
 * (blocked on the owner; needs --waiting, which no other step accepts). Texts are short plain text
 * (live-now.mjs `textProblem`). The block's `updated` time is now, to the minute; a log line is
 * appended (its text --log, else the question while waiting, else the detail) and the newest five
 * are kept. The format lives in live-now.mjs, shared with the Worker.
 *
 * Reads the body with `gh pr view <n> -R <repository> --json body` and writes it back with
 * `gh pr edit <n> -R <repository> --body-file -` on stdin. Everything is validated before any `gh`
 * call, and the new body is parsed back before the edit. A description holding an unclosed block
 * is refused (its end cannot be known). A failed call prints the first line of `gh`'s stderr,
 * never the description. Every `gh` call goes through an injectable
 * runner, so the tests never call GitHub. Zero dependencies: Node.js built-ins only.
 *
 * Exit codes: 0 updated, 1 a `gh` call failed, 2 usage error or refusal (nothing was edited).
 */
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import {
  NOW_STEPS,
  NowFormatError,
  WAITING_STEP,
  parseNowBlock,
  textProblem,
  updateNowBody,
} from './live-now.mjs';
import { REPOSITORY_NAME, REPOSITORY_OWNER } from './repository.mjs';

const TAG = 'progress-now';
export const REPOSITORY = `${REPOSITORY_OWNER}/${REPOSITORY_NAME}`;
const PULL_NUMBER = /^[1-9]\d{0,8}$/;
const USAGE = `usage: now.mjs --pr <n> --step <${NOW_STEPS.join('|')}> --detail "<text>" [--waiting "<question>"] [--log "<text>"]`;

/** The runner of the real `gh` CLI: argv and stdin text in, exit status, stdout and stderr out. */
export function createRunner() {
  return (args, { input = '' } = {}) => {
    const result = spawnSync('gh', args, {
      encoding: 'utf8',
      input,
      stdio: ['pipe', 'pipe', 'pipe'],
      maxBuffer: 8 * 1024 * 1024,
    });
    return {
      status: result.status ?? 1,
      stdout: result.stdout ?? '',
      stderr: result.stderr ?? (result.error ? result.error.message : ''),
    };
  };
}

/**
 * The first non-empty line of a failed `gh` call's stderr (for example an authentication or
 * not-found message), stripped of control characters and capped, for the failure line. Never stdout,
 * which may hold the pull request description.
 */
export function firstErrorLine(stderr) {
  const line =
    String(stderr ?? '')
      .split(/\r?\n/)
      .map((text) => text.trim())
      .find((text) => text !== '') ?? '';
  // eslint-disable-next-line no-control-regex -- control characters are removed on purpose
  const clean = line.replace(/[\u0000-\u001f\u007f-\u009f]/g, '');
  return clean.length > 200 ? `${clean.slice(0, 199)}…` : clean;
}

const failure = (call, pr, result) => {
  const reason = firstErrorLine(result.stderr);
  return `${TAG} FAIL gh pr ${call} ${pr} exited ${String(result.status)}${reason ? `: ${reason}` : ''}`;
};

/** The validated options, or a string naming the first problem. */
export function readOptions(argv) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: false,
      options: {
        pr: { type: 'string' },
        step: { type: 'string' },
        detail: { type: 'string' },
        waiting: { type: 'string' },
        log: { type: 'string' },
      },
    });
  } catch (error) {
    return error.message;
  }
  const { pr, step, detail, waiting, log } = parsed.values;
  if (!PULL_NUMBER.test(pr ?? '')) return '--pr must be a pull request number';
  if (!NOW_STEPS.includes(step)) return `--step must be one of ${NOW_STEPS.join(', ')}`;
  if (step === WAITING_STEP && waiting === undefined) {
    return '--step waiting needs --waiting "<question>"';
  }
  if (step !== WAITING_STEP && waiting !== undefined) {
    return '--waiting is accepted only with --step waiting';
  }
  for (const [name, value] of [
    ['--detail', detail],
    ['--waiting', waiting],
    ['--log', log],
  ]) {
    if (value === undefined && name !== '--detail') continue;
    const problem = textProblem(value);
    if (problem) return `${name} ${problem}`;
  }
  return {
    pr,
    step,
    detail,
    waiting: waiting ?? null,
    logText: log ?? null,
  };
}

export function main(argv, { runner = createRunner(), out = console.log, now = Date.now } = {}) {
  const options = readOptions(argv);
  if (typeof options === 'string') {
    out(`${TAG} REFUSED ${options}`);
    out(`${TAG} ${USAGE}`);
    return 2;
  }
  const view = runner(['pr', 'view', options.pr, '-R', REPOSITORY, '--json', 'body']);
  if (view.status !== 0) {
    out(failure('view', options.pr, view));
    return 1;
  }
  let body;
  try {
    const parsed = JSON.parse(view.stdout);
    body = parsed?.body ?? '';
    if (typeof body !== 'string') throw new TypeError('body is not text');
  } catch {
    out(`${TAG} FAIL gh pr view ${options.pr} did not return a body`);
    return 1;
  }
  const nowMs = now();
  let result;
  try {
    result = updateNowBody(body, { ...options, nowMs });
  } catch (error) {
    if (!(error instanceof NowFormatError)) throw error;
    out(`${TAG} REFUSED ${error.code} ${error.message}`);
    return 2;
  }
  const check = parseNowBlock(result.body, { nowMs });
  if (check.error || !check.block) {
    out(`${TAG} REFUSED the new body does not read back (${check.error ?? 'no block'})`);
    return 2;
  }
  if (result.previousError) {
    out(`${TAG} NOTE the previous block could not be read (${result.previousError}); replaced`);
  }
  const edit = runner(['pr', 'edit', options.pr, '-R', REPOSITORY, '--body-file', '-'], {
    input: result.body,
  });
  if (edit.status !== 0) {
    out(failure('edit', options.pr, edit));
    return 1;
  }
  out(
    `${TAG} OK #${options.pr} ${result.block.step} at ${result.block.updated} (${String(result.block.log.length)} log line(s))`,
  );
  return 0;
}

const invokedDirectly =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) process.exitCode = main(process.argv.slice(2));
