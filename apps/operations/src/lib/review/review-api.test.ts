import { createApiClient } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { createDraftStore } from '@fixora/staff-shell';
import { scriptedProvider, testServices } from '../test-services';
import { CASE_ID, REVIEW_ID } from './fixtures';
import {
  type ReviewDeps,
  closeReview,
  completeReview,
  concludeReview,
  readBookableTrades,
  readEvidence,
  readQueue,
  routeHeldCase,
  startReview,
} from './review-api';

/**
 * The review calls through the real `@fixora/api-client` and the real session controller over a
 * recording `fetch` that answers with the API's envelopes (FIX-OPSW-005 D6; AC-02, AC-03, AC-10,
 * AC-13): the path, method, body, bearer and `Idempotency-Key` the server would receive.
 */
const KEY = '55555555-5555-4555-8555-555555555555';
const META = { request_id: KEY, correlation_id: KEY };
const CREDENTIAL = 'credential.for.test';

interface Seen {
  readonly method: string;
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body: unknown;
}

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
const ok = (data: unknown): Response => json(200, { data, meta: META });
const problem = (status: number, code: string, details: Record<string, unknown> = {}): Response =>
  json(status, { error: { code, message: 'SERVER PROSE', retryable: false, details } });

async function setup(responses: (Response | Error)[], restoreCalls: { n: number } = { n: 0 }) {
  const parts = testServices(
    scriptedProvider({
      restore: () => {
        restoreCalls.n += 1;
        return Promise.resolve('signed_in');
      },
    }),
  );
  await parts.session.restore();
  restoreCalls.n = 0;
  const seen: Seen[] = [];
  const api = createApiClient({
    baseUrl: 'https://api.example.test',
    client: { app: 'operations-web', version: 't', buildId: 't' },
    credential: () => CREDENTIAL,
    fetch: (url, init) => {
      seen.push({
        method: init?.method ?? 'GET',
        url: typeof url === 'string' ? url : url instanceof URL ? url.href : url.url,
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
      });
      const next = responses.shift();
      if (next === undefined) throw new Error('no scripted response');
      return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
    },
  });
  const drafts = createDraftStore(() => 1);
  const deps: ReviewDeps = {
    api,
    session: parts.session,
    drafts,
    sleep: () => Promise.resolve(),
  };
  return { deps, seen, drafts, session: parts.session, restoreCalls };
}

const BASE = 'https://api.example.test/api/v1/manage';
const TRANSITION = {
  diagnostic_case_id: CASE_ID,
  status: 'CLOSED',
  version: 8,
  review_id: REVIEW_ID,
};
const REVIEW = {
  review_id: REVIEW_ID,
  diagnostic_case_id: CASE_ID,
  status: 'IN_PROGRESS',
  outcome: null,
  version: 2,
  case_version: 8,
  requested_at: '2026-11-06T10:00:00.000Z',
};

describe('the commands send what the contract defines (AC-02, AC-03, AC-10)', () => {
  it('route: the version the list showed, to the case, with a key and the bearer', async () => {
    const { deps, seen } = await setup([ok({ ...TRANSITION, status: 'REVIEW_REQUIRED' })]);
    const result = await routeHeldCase(deps, CASE_ID, 3);
    expect(result.ok).toBe(true);
    expect(seen).toHaveLength(1);
    expect([seen[0]?.method, seen[0]?.url]).toEqual([
      'POST',
      `${BASE}/diagnostics/${CASE_ID}/route-to-review`,
    ]);
    expect(seen[0]?.body).toEqual({ expected_version: 3 });
    expect(seen[0]?.headers.authorization).toBe(`Bearer ${CREDENTIAL}`);
    expect(seen[0]?.headers['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
    expect(seen[0]?.url).not.toContain(CREDENTIAL);
  });

  it('start: the case version, nothing else', async () => {
    const { deps, seen } = await setup([ok(REVIEW)]);
    await startReview(deps, REVIEW_ID, 7);
    expect([seen[0]?.method, seen[0]?.url]).toEqual([
      'POST',
      `${BASE}/diagnostic-reviews/${REVIEW_ID}/start`,
    ]);
    expect(seen[0]?.body).toEqual({ expected_version: 7 });
  });

  it('complete: the outcome, the notes only when typed', async () => {
    const { deps, seen } = await setup([ok(REVIEW), ok(REVIEW)]);
    await completeReview(deps, REVIEW_ID, {
      expectedVersion: 7,
      outcome: 'MORE_EVIDENCE_REQUIRED',
      notes: '',
    });
    await completeReview(deps, REVIEW_ID, {
      expectedVersion: 7,
      outcome: 'RESULT_READY',
      notes: 'private',
    });
    expect(seen[0]?.url).toBe(`${BASE}/diagnostic-reviews/${REVIEW_ID}/complete`);
    expect(seen[0]?.body).toEqual({ expected_version: 7, outcome: 'MORE_EVIDENCE_REQUIRED' });
    expect(seen[1]?.body).toEqual({
      expected_version: 7,
      outcome: 'RESULT_READY',
      notes: 'private',
    });
  });

  it('safety close: a reference and a version, never text', async () => {
    const { deps, seen } = await setup([ok(TRANSITION)]);
    await closeReview(deps, REVIEW_ID, {
      expectedVersion: 7,
      guidanceId: 'GUIDE_ONE',
      guidanceVersion: 2,
    });
    expect(seen[0]?.url).toBe(`${BASE}/diagnostic-reviews/${REVIEW_ID}/close-with-safety-guidance`);
    expect(seen[0]?.body).toEqual({
      expected_version: 7,
      guidance_id: 'GUIDE_ONE',
      guidance_version: 2,
    });
  });

  it('conclude: the code, the trade unless none fits, the scope only when typed, no figure field, notes only when typed', async () => {
    const { deps, seen } = await setup([ok(TRANSITION), ok(TRANSITION)]);
    await concludeReview(deps, REVIEW_ID, {
      expectedVersion: 7,
      code: 'CODE_ONE',
      trade: 'none',
      scopeSummary: '',
      notes: '',
    });
    await concludeReview(deps, REVIEW_ID, {
      expectedVersion: 7,
      code: 'CODE_ONE',
      trade: 'PLUMBING',
      scopeSummary: 'words',
      notes: 'private',
    });
    expect(seen[0]?.url).toBe(`${BASE}/diagnostic-reviews/${REVIEW_ID}/conclude-with-result`);
    expect(seen[0]?.body).toEqual({ expected_version: 7, recommendation_code: 'CODE_ONE' });
    expect(seen[1]?.body).toEqual({
      expected_version: 7,
      recommendation_code: 'CODE_ONE',
      trade_code: 'PLUMBING',
      scope_content: { summary: 'words' },
      notes: 'private',
    });
    for (const request of seen) {
      expect(Object.keys(request.body as object).join(',')).not.toMatch(
        /price|estimate|amount|cost|figure/,
      );
    }
  });

  it('the trades to choose from are the ones not retired', async () => {
    const trade = (trade_code: string, retired_at: string | null) => ({
      id: KEY,
      trade_code,
      retired_at,
      skills: [],
    });
    const { deps } = await setup([
      ok({ trades: [trade('HVAC', null), trade('OLD', '2026-11-01T00:00:00.000Z')] }),
    ]);
    expect(await readBookableTrades(deps)).toMatchObject({ ok: true, data: ['HVAC'] });
  });

  it('reads send no body and no key; the evidence read is by case', async () => {
    const { deps, seen } = await setup([
      ok({ reviews: [] }),
      ok({ diagnostic_case_id: CASE_ID, assets: [] }),
    ]);
    await readQueue(deps);
    await readEvidence(deps, CASE_ID);
    expect(seen.map((s) => `${s.method} ${s.url}`)).toEqual([
      `GET ${BASE}/diagnostic-reviews`,
      `GET ${BASE}/diagnostics/${CASE_ID}/evidence`,
    ]);
    for (const request of seen) {
      expect(request.body).toBeUndefined();
      expect(request.headers['idempotency-key']).toBeUndefined();
    }
  });
});

describe('one key per submission (AC-10; breaks B8, B9)', () => {
  it('a retry after a 503 reuses the key and the answer is one success', async () => {
    const { deps, seen } = await setup([
      problem(503, 'AUTH_AUTHORIZER_UNAVAILABLE'),
      ok(TRANSITION),
    ]);
    const result = await closeReview(deps, REVIEW_ID, {
      expectedVersion: 7,
      guidanceId: 'G',
      guidanceVersion: 1,
    });
    expect(result.ok).toBe(true);
    expect(seen).toHaveLength(2);
    expect(seen[0]?.headers['idempotency-key']).toBe(seen[1]?.headers['idempotency-key']);
  });

  it('a second press of the same body after a failure reuses the key; an edited body gets a new one', async () => {
    const { deps, seen } = await setup([
      problem(422, 'DIAGNOSIS_RECOMMENDATION_CODE_NOT_APPROVED'),
      problem(422, 'DIAGNOSIS_RECOMMENDATION_CODE_NOT_APPROVED'),
      problem(422, 'DIAGNOSIS_RECOMMENDATION_CODE_NOT_APPROVED'),
    ]);
    const send = (code: string) =>
      concludeReview(deps, REVIEW_ID, {
        expectedVersion: 7,
        code,
        trade: 'none',
        scopeSummary: '',
        notes: '',
      });
    await send('CODE_ONE');
    await send('CODE_ONE');
    await send('CODE_TWO');
    const keys = seen.map((s) => s.headers['idempotency-key']);
    expect(keys[0]).toBe(keys[1]);
    expect(keys[2]).not.toBe(keys[0]);
  });

  it('a new case version is a new submission (after a conflict and a re-read)', async () => {
    const { deps, seen } = await setup([
      problem(409, 'VERSION_CONFLICT', { current_version: 9 }),
      ok(TRANSITION),
    ]);
    const first = await closeReview(deps, REVIEW_ID, {
      expectedVersion: 7,
      guidanceId: 'G',
      guidanceVersion: 1,
    });
    expect(first).toMatchObject({ ok: false, refusal: { id: 'conflict', effect: 'refetch' } });
    expect(seen).toHaveLength(1); // a conflict is not retried
    await closeReview(deps, REVIEW_ID, { expectedVersion: 9, guidanceId: 'G', guidanceVersion: 1 });
    expect(seen[1]?.headers['idempotency-key']).not.toBe(seen[0]?.headers['idempotency-key']);
  });

  it('a success forgets the key, so the next submission starts clean', async () => {
    const { deps, seen } = await setup([ok(TRANSITION), ok(TRANSITION)]);
    const send = () =>
      closeReview(deps, REVIEW_ID, { expectedVersion: 7, guidanceId: 'G', guidanceVersion: 1 });
    await send();
    await send();
    expect(seen[1]?.headers['idempotency-key']).not.toBe(seen[0]?.headers['idempotency-key']);
  });

  it('a replayed answer is a success marked replayed', async () => {
    const replay = new Response(JSON.stringify({ data: TRANSITION, meta: META }), {
      status: 200,
      headers: { 'content-type': 'application/json', 'idempotency-replayed': 'true' },
    });
    const { deps } = await setup([replay]);
    const result = await closeReview(deps, REVIEW_ID, {
      expectedVersion: 7,
      guidanceId: 'G',
      guidanceVersion: 1,
    });
    expect(result).toMatchObject({ ok: true, replayed: true });
  });
});

describe('refusals reach the screens as codes, never as server prose (AC-09, AC-13)', () => {
  it('a refusal carries the closed id and the reference, not the message', async () => {
    const { deps } = await setup([problem(422, 'DIAGNOSIS_ESTIMATE_FIGURE_REFUSED')]);
    const result = await concludeReview(deps, REVIEW_ID, {
      expectedVersion: 7,
      code: 'CODE_ONE',
      trade: 'none',
      scopeSummary: '',
      notes: '',
    });
    expect(result).toMatchObject({ ok: false, refusal: { id: 'figure_refused', effect: 'keep' } });
    expect(JSON.stringify(result)).not.toContain('SERVER PROSE');
  });

  it('the missing second factor is its own refusal: one request, no renewal, still signed in (B14)', async () => {
    const restoreCalls = { n: 0 };
    const { deps, seen, session } = await setup(
      [problem(401, 'AUTH_MULTI_FACTOR_REQUIRED')],
      restoreCalls,
    );
    const result = await readQueue(deps);
    expect(result).toMatchObject({
      ok: false,
      refusal: { id: 'second_factor', effect: 'second_factor' },
    });
    expect(seen).toHaveLength(1);
    expect(restoreCalls.n).toBe(0);
    expect(session.getState().status).toBe('signed_in');
  });

  it('a refused credential is renewed once and then the session is marked ended, and the typed text is not touched', async () => {
    const { deps, seen, session, drafts } = await setup([
      problem(401, 'AUTH_CREDENTIAL_EXPIRED'),
      problem(401, 'AUTH_CREDENTIAL_EXPIRED'),
    ]);
    drafts.set('review-x:note', 'kept words');
    const result = await startReview(deps, REVIEW_ID, 7);
    expect(result).toMatchObject({ ok: false, refusal: { id: 'session_ended' } });
    expect(seen).toHaveLength(2);
    expect(session.getState().status).toBe('session_expired');
    expect(drafts.get('review-x:note')).toBe('kept words');
  });

  it('a network failure is retried with the same key and ends as offline', async () => {
    const { deps, seen } = await setup([new Error('x'), new Error('x'), new Error('x')]);
    const result = await startReview(deps, REVIEW_ID, 7);
    expect(result).toMatchObject({ ok: false, refusal: { id: 'offline' } });
    expect(seen).toHaveLength(3);
    expect(new Set(seen.map((s) => s.headers['idempotency-key'])).size).toBe(1);
  });
});

describe('a submission is bound to the reviewer it was started for (G-CMD-RETRY-PERSON-1)', () => {
  it('a 503, then a sign-out during the wait: ONE request, the refusal, nothing sent after it', async () => {
    const { deps, seen, session } = await setup([
      problem(503, 'AUTH_AUTHORIZER_UNAVAILABLE'),
      ok(TRANSITION),
    ]);
    const result = await closeReview({ ...deps, sleep: () => session.signOut() }, REVIEW_ID, {
      expectedVersion: 7,
      guidanceId: 'G',
      guidanceVersion: 1,
    });
    expect(result.ok).toBe(false);
    expect(seen).toHaveLength(1);
  });

  it('a 503 with the same reviewer throughout is retried as before (one success)', async () => {
    const { deps, seen } = await setup([
      problem(503, 'AUTH_AUTHORIZER_UNAVAILABLE'),
      ok(TRANSITION),
    ]);
    const result = await closeReview(deps, REVIEW_ID, {
      expectedVersion: 7,
      guidanceId: 'G',
      guidanceVersion: 1,
    });
    expect(result.ok).toBe(true);
    expect(seen).toHaveLength(2);
  });
});
