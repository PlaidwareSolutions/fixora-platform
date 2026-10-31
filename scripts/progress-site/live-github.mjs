/**
 * GitHub REST client and snapshot fetcher for the live-activity layer (Worker only; see
 * README.md). Reads a handful of read-only endpoints of the Fixora repository with the token the
 * deployment holds as a secret. Every failure becomes a stable LIVE_* code; response bodies and
 * the token never travel further than this module. No clock here: the caller stamps the time.
 */
import { DEFAULT_BRANCH, REPOSITORY_NAME, REPOSITORY_OWNER } from './repository.mjs';

export const GITHUB_API = 'https://api.github.com';
export const GITHUB_API_VERSION = '2022-11-28';
export const USER_AGENT = 'fixora-progress-site';
/** Open pull requests that get a per-request detail lookup (last commit, reviews). */
export const DEFAULT_PULL_DETAILS = 5;

const REPOSITORY_PATH = `/repos/${REPOSITORY_OWNER}/${REPOSITORY_NAME}`;
const COMMIT_SHA = /^[0-9a-f]{40}$/;

export class LiveError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'LiveError';
    this.code = code;
  }
}

/** The stable code for any thrown value; unknown failures are LIVE_INTERNAL. */
export function codeOf(error) {
  return error instanceof LiveError ? error.code : 'LIVE_INTERNAL';
}

/**
 * Creates a minimal client. `fetchImpl` is injected so tests never touch the network; the token
 * is required and is only ever placed in the Authorization header.
 */
export function createGitHubClient({ fetchImpl, token, timeoutMs = 4000 }) {
  if (typeof fetchImpl !== 'function') throw new LiveError('LIVE_INTERNAL', 'fetch is required');
  if (typeof token !== 'string' || token.trim() === '') {
    throw new LiveError('LIVE_TOKEN_MISSING', 'GITHUB_TOKEN is not configured');
  }
  const headers = {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token.trim()}`,
    'X-GitHub-Api-Version': GITHUB_API_VERSION,
    'User-Agent': USER_AGENT,
  };
  return {
    async getJson(path) {
      let response;
      try {
        response = await fetchImpl(`${GITHUB_API}${REPOSITORY_PATH}${path}`, {
          method: 'GET',
          headers,
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError';
        throw new LiveError(
          timedOut ? 'LIVE_GITHUB_TIMEOUT' : 'LIVE_GITHUB_NETWORK',
          timedOut ? 'GitHub did not answer in time' : 'GitHub could not be reached',
        );
      }
      if (!response.ok) {
        const remaining = response.headers?.get?.('x-ratelimit-remaining');
        if ((response.status === 403 || response.status === 429) && remaining === '0') {
          throw new LiveError('LIVE_GITHUB_RATE_LIMITED', 'GitHub rate limit exhausted');
        }
        throw new LiveError(
          `LIVE_GITHUB_HTTP_${response.status}`,
          `GitHub answered with status ${response.status}`,
        );
      }
      try {
        return await response.json();
      } catch {
        throw new LiveError('LIVE_GITHUB_INVALID_JSON', 'GitHub answered with invalid JSON');
      }
    },
  };
}

/**
 * Reads everything the live section needs in two parallel waves and at most
 * 5 + 2 * DEFAULT_PULL_DETAILS requests. Each source is `{ data }` or `{ error: code }`; the
 * function itself never throws for a GitHub failure.
 */
export async function fetchLiveSnapshot(
  client,
  { evidenceSha, maxPullDetails = DEFAULT_PULL_DETAILS } = {},
) {
  const attempt = async (path) => {
    try {
      return { data: await client.getJson(path) };
    } catch (error) {
      return { error: codeOf(error) };
    }
  };

  const [commits, compare, openPulls, closedPulls, runs] = await Promise.all([
    attempt(`/commits?sha=${DEFAULT_BRANCH}&per_page=15`),
    COMMIT_SHA.test(evidenceSha ?? '')
      ? attempt(`/compare/${evidenceSha}...${DEFAULT_BRANCH}`)
      : Promise.resolve({ error: 'LIVE_EVIDENCE_SHA_INVALID' }),
    attempt('/pulls?state=open&sort=updated&direction=desc&per_page=10'),
    attempt('/pulls?state=closed&sort=updated&direction=desc&per_page=10'),
    attempt('/actions/runs?per_page=20&exclude_pull_requests=true'),
  ]);
  if (compare.error === 'LIVE_GITHUB_HTTP_404') compare.error = 'LIVE_EVIDENCE_SHA_UNKNOWN';

  const details = {};
  const detailed = Array.isArray(openPulls.data)
    ? openPulls.data.filter((pull) => Number.isInteger(pull?.number)).slice(0, maxPullDetails)
    : [];
  await Promise.all(
    detailed.map(async (pull) => {
      const sha = pull.head?.sha;
      const [headCommit, reviews] = await Promise.all([
        COMMIT_SHA.test(sha ?? '')
          ? attempt(`/commits/${sha}`)
          : Promise.resolve({ error: 'LIVE_GITHUB_SHAPE' }),
        attempt(`/pulls/${pull.number}/reviews?per_page=20`),
      ]);
      details[pull.number] = { headCommit, reviews };
    }),
  );

  return { commits, compare, openPulls, closedPulls, runs, details };
}
