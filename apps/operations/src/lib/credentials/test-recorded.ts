import { createApiClient } from '@fixora/api-client';
import { createDraftStore } from '@fixora/staff-shell';

import { scriptedProvider, testServices } from '../test-services';
import type { CredentialDeps } from './credential-api';

/** Test support: the real client and session over a `fetch` that records and answers as scripted. */
export interface Seen {
  readonly method: string;
  readonly path: string;
  readonly headers: Record<string, string>;
  readonly body: unknown;
}

const ID = '55555555-5555-4555-8555-555555555555';
const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

export const ok = (data: unknown, status = 200, headers?: Record<string, string>): Response =>
  json(status, { data, meta: { request_id: ID, correlation_id: ID } }, headers);
export const replay = (data: unknown): Response =>
  ok(data, 201, { 'idempotency-replayed': 'true' });
export const problem = (
  status: number,
  code: string,
  details: Record<string, unknown> = {},
): Response =>
  json(status, { error: { code, message: 'SERVER PROSE', retryable: false, details } });

export async function recordedDeps(responses: Response[]) {
  const parts = testServices(scriptedProvider());
  await parts.session.restore();
  const seen: Seen[] = [];
  const api = createApiClient({
    baseUrl: 'https://api.example.test',
    client: { app: 'operations-web', version: 't', buildId: 't' },
    credential: () => 'credential.for.test',
    fetch: (url, init) => {
      const at = new URL(typeof url === 'string' ? url : url instanceof URL ? url.href : url.url);
      seen.push({
        method: init?.method ?? 'GET',
        path: `${at.pathname}${at.search}`,
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
      });
      const next = responses.shift();
      if (next === undefined) throw new Error('no scripted response');
      return Promise.resolve(next);
    },
  });
  const deps: CredentialDeps = {
    api,
    session: parts.session,
    drafts: createDraftStore(() => 1),
    sleep: () => Promise.resolve(),
  };
  return { deps, seen, session: parts.session };
}
