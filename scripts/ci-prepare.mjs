#!/usr/bin/env node
/**
 * CI preparation (owner decision of 2026-11-01 on CI cycle time). Its jobs:
 *
 * 1. The scope: whether a pull request changes documentation only (owner decision of 2026-11-01 on CI
 * cycle time). A documentation-only pull request still runs the install, `pnpm lint` (the workspace
 * validator, the secret scan and every linter), `pnpm format:check` and `pnpm test` (which includes
 * the progress-report and planning-document checks); the code-only steps it cannot affect (typecheck,
 * the architecture gate, the build, the bundle, contract and migration checks, the integration suites)
 * are skipped. Anything else, and anything this script cannot establish, runs everything: the scope is
 * an optimisation that fails toward the full gate, never toward a weaker one.
 *
 * 2. The cache housekeeping: Turborepo's task cache (`.turbo/cache`) is restored from the previous run
 *    and saved again after this one, so entries written more than a week ago are removed first; the
 *    cache would otherwise only grow (Turborepo does not refresh an entry it replays, so an entry
 *    still in use is simply written again by its next run). A removed entry costs one re-run of its task, never a wrong
 *    result: Turborepo replays an entry only for identical inputs.
 *
 * 3. The suite scope (CI speed, 2026-12): `scope` is `docs` (documentation only, as above), `affected`
 *    (a pull request whose every changed path is documentation, a domain package under `domains/`
 *    or one of the five web apps) or `full` (anything else: the API, the workers, `platform/`,
 *    `packages/`, `contracts/`, `tests/`, `scripts/`, `.github/`, the lockfile and every other root
 *    file, so migrations, shared code and the gate itself always run everything; a push to main; an
 *    unreadable diff). Under `affected` the integration suites run only for the changed packages and
 *    the packages that depend on them (`scripts/ci-suites.mjs`); the browser suites always run in
 *    full (docs/implementation/ci-run-time-2026-11.md section 7: the specs cross apps).
 *
 * 4. The media tools (FIX-DIAG-009, security review M3 and m-F, lead ruling): whether the change
 *    touches the AI worker or a package its real-binary suites depend on, so the next step installs FFmpeg and the real-binary
 *    suites run. A pull request is judged by its diff against the base; a push to main by its own
 *    commit (`HEAD^1..HEAD`, the merged pull request). A diff that cannot be read installs nothing:
 *    the stub-binary suites still prove every control that does not need FFmpeg.
 *
 *   node scripts/ci-prepare.mjs      writes docs_only, media_tools and scope to $GITHUB_OUTPUT (or prints them)
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** A path whose change cannot affect any code-only check: documentation under `docs/`, or Markdown. */
export function isDocumentationPath(path) {
  if (typeof path !== 'string' || path === '') return false;
  if (path.startsWith('.github/')) return false;
  return path.startsWith('docs/') || path.endsWith('.md');
}

/** True only for a non-empty change set made entirely of documentation paths. */
export function isDocumentationOnly(paths) {
  return Array.isArray(paths) && paths.length > 0 && paths.every(isDocumentationPath);
}

/**
 * The web apps whose own changes leave the scope `affected`. The API and the two workers are not
 * here: every API integration suite spawns the worker build, and the API reaches every domain.
 */
export const AFFECTED_APPS = Object.freeze([
  'homeowner',
  'technician',
  'contractor',
  'operations',
  'management',
]);

/**
 * A path that may leave the scope `affected`: documentation, a file inside one domain package, or a
 * file inside one of the five web apps. A domain's or app's own `package.json` is excluded: a
 * dependency change moves the lockfile too, and the graph it changes is the one `affected` reads.
 */
export function isAffectedScopePath(path) {
  if (isDocumentationPath(path)) return true;
  if (typeof path !== 'string') return false;
  const domain = /^domains\/[a-z0-9-]+\/(.+)$/.exec(path);
  if (domain) return domain[1] !== 'package.json';
  const app = /^apps\/([a-z0-9-]+)\/(.+)$/.exec(path);
  return app !== null && AFFECTED_APPS.includes(app[1]) && app[2] !== 'package.json';
}

/**
 * The suite scope of a change set: `docs`, `affected` or `full`. `undefined` (not a pull request, or
 * an unreadable diff) and an empty change set are `full`: the scope fails toward the full gate.
 */
export function suiteScope(paths) {
  if (!Array.isArray(paths) || paths.length === 0) return 'full';
  if (isDocumentationOnly(paths)) return 'docs';
  return paths.every(isAffectedScopePath) ? 'affected' : 'full';
}

/**
 * The paths a pull request changes against its base, or `undefined` when they cannot be read. With
 * `--no-renames`, a moved file lists both its old and its new path, so a move out of shared code
 * into a domain or into `docs/` cannot narrow the scope.
 */
export function changedPaths(env = process.env, run = execFileSync) {
  const base = env.GITHUB_BASE_REF;
  if (env.GITHUB_EVENT_NAME !== 'pull_request' || typeof base !== 'string' || base === '') {
    return undefined;
  }
  try {
    const out = run('git', ['diff', '--name-only', '--no-renames', `origin/${base}...HEAD`], {
      encoding: 'utf8',
      env: { ...env, LC_ALL: 'C' },
    });
    return out.split('\n').filter((line) => line !== '');
  } catch {
    return undefined;
  }
}

/**
 * A path whose change needs the real FFmpeg suites (FIX-DIAG-009 review m-F): the AI worker as a
 * whole (its media code, composition, orchestration, bootstrap and tests) and the three packages the
 * real-adapter suite runs through (the Diagnosis domain, storage and queues), and the install script.
 */
export function isMediaPath(path) {
  if (typeof path !== 'string') return false;
  return (
    path.startsWith('apps/ai-worker/') ||
    path.startsWith('domains/diagnosis-ai/') ||
    path.startsWith('platform/storage/') ||
    path.startsWith('platform/queues/') ||
    path === 'scripts/ci-media-tools.mjs'
  );
}

/** The paths a push to main changed (its own commit against its first parent), or `undefined`. */
export function pushedPaths(env = process.env, run = execFileSync) {
  if (env.GITHUB_EVENT_NAME !== 'push') return undefined;
  try {
    const out = run('git', ['diff', '--name-only', '--no-renames', 'HEAD^1', 'HEAD'], {
      encoding: 'utf8',
      env: { ...env, LC_ALL: 'C' },
    });
    return out.split('\n').filter((line) => line !== '');
  } catch {
    return undefined;
  }
}

/** A week, in milliseconds: an entry written longer ago than this is removed from the CI task cache. */
export const CACHE_MAX_IDLE_MS = 7 * 24 * 60 * 60 * 1000;

/** Removes cache entries not modified within `maxIdleMs`; a missing directory is nothing to prune. */
export function pruneCache(dir, now = Date.now(), maxIdleMs = CACHE_MAX_IDLE_MS) {
  let removed = 0;
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return 0;
  }
  for (const name of names) {
    const path = join(dir, name);
    try {
      if (now - statSync(path).mtimeMs > maxIdleMs) {
        rmSync(path, { recursive: true, force: true });
        removed += 1;
      }
    } catch {
      // an entry that vanished or cannot be read is left alone; pruning is housekeeping
    }
  }
  return removed;
}

export function main(env = process.env) {
  const pruned = pruneCache(resolve('.turbo/cache'));
  const paths = changedPaths(env);
  const docsOnly = paths !== undefined && isDocumentationOnly(paths);
  const scope = suiteScope(paths);
  const media = paths ?? pushedPaths(env);
  const mediaTools = media !== undefined && media.some(isMediaPath);
  const line = `docs_only=${String(docsOnly)}`;
  const mediaLine = `media_tools=${String(mediaTools)}`;
  const scopeLine = `scope=${scope}`;
  if (typeof env.GITHUB_OUTPUT === 'string' && env.GITHUB_OUTPUT !== '') {
    appendFileSync(env.GITHUB_OUTPUT, `${line}\n${mediaLine}\n${scopeLine}\n`);
  }
  console.log(
    `ci-prepare ${line} ${mediaLine} ${scopeLine} (${paths === undefined ? 'full gate: not a pull request or the diff is unreadable' : `${String(paths.length)} changed paths`}); ${String(pruned)} cache entries older than a week removed`,
  );
  return 0;
}

const invokedDirectly =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) process.exitCode = main();
