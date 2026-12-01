import { createApiClient } from '@fixora/api-client';
import { createDraftStore } from '@fixora/staff-shell';

import type { CommandDeps } from './commands/command-api';
import { scriptedProvider, testServices } from './test-services';

/**
 * Test-only: the real `@fixora/api-client` and the real session controller over a recording `fetch`
 * that answers with the API's envelopes, so a test sees the path, method, body and
 * `Idempotency-Key` the server would receive (FIX-MGMT-002 D-2, FIX-MGMT-003 D-2).
 */
export const KEY = '55555555-5555-4555-8555-555555555555';
const META = { request_id: KEY, correlation_id: KEY };

export interface Seen {
  readonly method: string;
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body: unknown;
}

export const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
export const ok = (data: unknown, status = 200): Response => json(status, { data, meta: META });
export const problem = (
  status: number,
  code: string,
  details: Record<string, unknown> = {},
): Response =>
  json(status, { error: { code, message: 'SERVER PROSE', retryable: false, details } });

export async function setup(responses: Response[]) {
  const parts = testServices(scriptedProvider());
  await parts.session.restore();
  const seen: Seen[] = [];
  const api = createApiClient({
    baseUrl: 'https://api.example.test',
    client: { app: 'management-web', version: 't', buildId: 't' },
    credential: () => 'credential.for.test',
    fetch: (url, init) => {
      seen.push({
        method: init?.method ?? 'GET',
        url: typeof url === 'string' ? url : url instanceof URL ? url.href : url.url,
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
      });
      const next = responses.shift();
      if (next === undefined) throw new Error('no scripted response');
      return Promise.resolve(next);
    },
  });
  const deps: CommandDeps = {
    api,
    session: parts.session,
    drafts: createDraftStore(() => 1),
    sleep: () => Promise.resolve(),
  };
  return { deps, seen, parts };
}

export const keyOf = (seen: Seen | undefined): string | undefined =>
  Object.entries(seen?.headers ?? {}).find(
    ([name]) => name.toLowerCase() === 'idempotency-key',
  )?.[1];
