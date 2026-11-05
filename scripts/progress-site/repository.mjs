/**
 * The one place the progress site names its GitHub repository (governance tooling, see
 * README.md). Every link the page or the live layer emits is built here from validated parts,
 * and the output guard allows an absolute URL only when it starts with this repository's URL.
 * The value is a literal: nothing here reads git, the environment or the network.
 */

export const REPOSITORY_OWNER = 'PlaidwareSolutions';
export const REPOSITORY_NAME = 'fixora-platform';
export const REPOSITORY_URL = `https://github.com/${REPOSITORY_OWNER}/${REPOSITORY_NAME}`;
export const REPOSITORY_URL_PREFIX = `${REPOSITORY_URL}/`;
export const DEFAULT_BRANCH = 'main';

const PULL_NUMBER = /^[1-9]\d{0,8}$/;
const RUN_ID = /^[1-9]\d{0,17}$/;
const COMMIT_SHA = /^[0-9a-f]{40}$/;
const BRANCH_SEGMENT = /^[A-Za-z0-9._-]+$/;
const REQUIREMENT_ID = /^FIX-[A-Z]+-\d+[A-Z]?$/;
const WAVE = /^\d{1,2}$/;
/** Characters a path, query or fragment under the repository URL may use. */
const REPOSITORY_PATH = /^[A-Za-z0-9/_.\-#?=&]*$/;

function validated(pattern, value, what) {
  const text = String(value);
  if (!pattern.test(text)) throw new TypeError(`${what} is not valid`);
  return text;
}

function validatedBranch(name) {
  if (typeof name !== 'string') throw new TypeError('branch name is not valid');
  const text = name;
  const segments = text.split('/');
  const ok =
    text.length > 0 &&
    text.length <= 200 &&
    segments.every(
      (segment) => BRANCH_SEGMENT.test(segment) && segment !== '.' && segment !== '..',
    );
  if (!ok) throw new TypeError('branch name is not valid');
  return text;
}

/** True only for the repository URL itself or a well-formed path beneath it. */
export function isRepositoryUrl(url) {
  if (typeof url !== 'string') return false;
  if (url === REPOSITORY_URL) return true;
  if (!url.startsWith(REPOSITORY_URL_PREFIX)) return false;
  const rest = url.slice(REPOSITORY_URL_PREFIX.length);
  return (
    REPOSITORY_PATH.test(rest) && !/^\/|\/\//.test(rest) && !/(?:^|\/)\.\.?(?:\/|$)/.test(rest)
  );
}

export function pullRequestUrl(number) {
  return `${REPOSITORY_URL}/pull/${validated(PULL_NUMBER, number, 'pull request number')}`;
}

export function commitUrl(sha) {
  return `${REPOSITORY_URL}/commit/${validated(COMMIT_SHA, sha, 'commit SHA')}`;
}

export function runUrl(id) {
  return `${REPOSITORY_URL}/actions/runs/${validated(RUN_ID, id, 'workflow run id')}`;
}

export function branchUrl(name) {
  return `${REPOSITORY_URL}/tree/${validatedBranch(name)}`;
}

export function compareUrl(baseSha, head = DEFAULT_BRANCH) {
  return `${REPOSITORY_URL}/compare/${validated(COMMIT_SHA, baseSha, 'commit SHA')}...${validatedBranch(head)}`;
}

export function requirementDocUrl(wave, id) {
  const waveNumber = validated(WAVE, wave, 'wave number');
  const requirement = validated(REQUIREMENT_ID, id, 'requirement id');
  return `${REPOSITORY_URL}/blob/${DEFAULT_BRANCH}/docs/requirements/wave-${waveNumber}/${requirement}.md`;
}
