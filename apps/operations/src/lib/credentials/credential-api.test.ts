import { createApiClient } from '@fixora/api-client';
import { createDraftStore } from '@fixora/staff-shell';
import { describe, expect, it } from 'vitest';

import { scriptedProvider, testServices } from '../test-services';
import {
  type CredentialDeps,
  approveTechnician,
  confirmStep,
  overrideBlock,
  readCredentialEvidence,
  readQueue,
  rejectCredential,
  startVerification,
  workbenchScope,
} from './credential-api';
import {
  BLOCK_ID,
  CONTRACTOR_ID,
  CREDENTIAL_ID,
  EVIDENCE,
  TECHNICIAN_ID,
  block,
  credential,
  technician,
} from './fixtures';
import { readCompanyPage, readWorkbench } from './use-credential-data';

/**
 * The credential review calls through the real `@fixora/api-client` and the real session controller
 * over a recording `fetch` that answers with the API's envelopes (FIX-OPSW-007 D-2, D-5): the path,
 * method, body, bearer and `Idempotency-Key` the server would receive.
 */
const KEY = '55555555-5555-4555-8555-555555555555';
const META = { request_id: KEY, correlation_id: KEY };

interface Seen {
  readonly method: string;
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body: unknown;
}

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const ok = (data: unknown): Response => json(200, { data, meta: META });
const problem = (status: number, code: string): Response =>
  json(status, { error: { code, message: 'SERVER PROSE', retryable: false, details: {} } });

async function setup(responses: Response[]) {
  const parts = testServices(scriptedProvider());
  await parts.session.restore();
  const seen: Seen[] = [];
  const api = createApiClient({
    baseUrl: 'https://api.example.test',
    client: { app: 'operations-web', version: 't', buildId: 't' },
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
  const deps: CredentialDeps = {
    api,
    session: parts.session,
    drafts: createDraftStore(() => 1),
    sleep: () => Promise.resolve(),
  };
  return { deps, seen, session: parts.session };
}

const BASE = 'https://api.example.test/api/v1';
const SCOPE = workbenchScope(TECHNICIAN_ID);

describe('the commands send what the contract defines (D-2, D-5)', () => {
  it('start verification: the credential version, a key, the bearer', async () => {
    const { deps, seen } = await setup([ok(credential({ status: 'VERIFYING', version: 3 }))]);
    const result = await startVerification(deps, SCOPE, CREDENTIAL_ID, 2);
    expect(result.ok).toBe(true);
    expect([seen[0]?.method, seen[0]?.url]).toEqual([
      'POST',
      `${BASE}/manage/credentials/${CREDENTIAL_ID}/start-verification`,
    ]);
    expect(seen[0]?.body).toEqual({ expected_version: 2 });
    expect(seen[0]?.headers['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
    expect(seen[0]?.headers.authorization).toBe('Bearer credential.for.test');
  });

  it('a step: the step in the path and the technician version only', async () => {
    const { deps, seen } = await setup([ok(technician({ status: 'DOCUMENTS_PENDING' }))]);
    await confirmStep(deps, SCOPE, TECHNICIAN_ID, 'identity', 4);
    expect(seen[0]?.url).toBe(`${BASE}/manage/technicians/${TECHNICIAN_ID}/steps/identity/confirm`);
    expect(seen[0]?.body).toEqual({ expected_version: 4 });
  });

  it('a reasoned decision carries the typed code', async () => {
    const { deps, seen } = await setup([ok(credential({ status: 'REJECTED' }))]);
    await rejectCredential(deps, SCOPE, CREDENTIAL_ID, 2, 'FIXTURE_REASON');
    expect(seen[0]?.url).toBe(`${BASE}/manage/credentials/${CREDENTIAL_ID}/reject`);
    expect(seen[0]?.body).toEqual({ expected_version: 2, reason_code: 'FIXTURE_REASON' });
  });

  it('the clear: the clear reason and the reason text, no version', async () => {
    const { deps, seen } = await setup([
      ok({
        override: {
          manual_override_id: KEY,
          kind: 'ELIGIBILITY_BLOCK_CLEAR',
          subject: { type: 'technician', id: TECHNICIAN_ID },
          eligibility_block_id: BLOCK_ID,
          clear_reason_code: 'MANUAL_STAFF_CLEAR',
          policy_name: 'fixture',
          policy_version: null,
          created_at: '2026-11-21T10:00:00.000Z',
        },
        block: block({ status: 'CLEARED' }),
      }),
    ]);
    await overrideBlock(deps, SCOPE, BLOCK_ID, 'MANUAL_STAFF_CLEAR', 'checked with the company');
    expect(seen[0]?.url).toBe(`${BASE}/manage/eligibility-blocks/${BLOCK_ID}/override`);
    expect(seen[0]?.body).toEqual({
      clear_reason_code: 'MANUAL_STAFF_CLEAR',
      reason: 'checked with the company',
    });
  });
});

describe('one key per submission (D-2)', () => {
  it('a retry of the same body reuses the key; an edited body gets a new one', async () => {
    const { deps, seen } = await setup([
      problem(503, 'DATABASE_UNAVAILABLE'),
      problem(503, 'DATABASE_UNAVAILABLE'),
      problem(503, 'DATABASE_UNAVAILABLE'),
      problem(503, 'DATABASE_UNAVAILABLE'),
      ok(technician({ status: 'APPROVED' })),
    ]);
    const first = await approveTechnician(deps, SCOPE, TECHNICIAN_ID, 4);
    expect(first.ok).toBe(false);
    const keys = new Set(seen.map((s) => s.headers['idempotency-key']));
    expect(keys.size).toBe(1);
    const again = await approveTechnician(deps, SCOPE, TECHNICIAN_ID, 4);
    expect(again.ok).toBe(true);
    expect(seen.at(-1)?.headers['idempotency-key']).toBe([...keys][0]);

    const edited = await setup([
      problem(409, 'VERSION_CONFLICT'),
      ok(technician({ status: 'APPROVED' })),
    ]);
    await approveTechnician(edited.deps, SCOPE, TECHNICIAN_ID, 4);
    await approveTechnician(edited.deps, SCOPE, TECHNICIAN_ID, 5);
    expect(edited.seen[0]?.headers['idempotency-key']).not.toBe(
      edited.seen[1]?.headers['idempotency-key'],
    );
  });

  it('a refusal for a fresh sign-in keeps the key, so the retry after the sign-in is the same request (D-10, F11)', async () => {
    const { deps, seen } = await setup([
      problem(401, 'AUTH_RECENT_SIGN_IN_REQUIRED'),
      ok({ override: {}, block: block({ status: 'CLEARED' }) }),
    ]);
    const refused = await overrideBlock(deps, SCOPE, BLOCK_ID, 'MANUAL_STAFF_CLEAR', 'why');
    expect(refused.ok ? 'ok' : refused.refusal.effect).toBe('step_up');
    await overrideBlock(deps, SCOPE, BLOCK_ID, 'MANUAL_STAFF_CLEAR', 'why');
    expect(seen).toHaveLength(2);
    expect(seen[1]?.headers['idempotency-key']).toBe(seen[0]?.headers['idempotency-key']);
  });
});

describe('the reads (D-3, D-6)', () => {
  it('the queue sends its page and status as the query, with no key', async () => {
    const { deps, seen } = await setup([ok({ items: [], next_after: null })]);
    await readQueue(deps, { after: TECHNICIAN_ID, status: 'REVIEW' });
    const url = new URL(seen[0]?.url ?? '');
    expect(url.pathname).toBe('/api/v1/manage/technician-activation-reviews');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      after: TECHNICIAN_ID,
      status: 'REVIEW',
    });
    expect(seen[0]?.headers['idempotency-key']).toBeUndefined();
  });

  it('the evidence read is one GET of the credential, with no key', async () => {
    const { deps, seen } = await setup([ok(EVIDENCE)]);
    const result = await readCredentialEvidence(deps, CREDENTIAL_ID);
    expect(result.ok).toBe(true);
    expect(seen).toHaveLength(1);
    expect([seen[0]?.method, seen[0]?.url]).toEqual([
      'GET',
      `${BASE}/manage/credentials/${CREDENTIAL_ID}/evidence`,
    ]);
    expect(seen[0]?.headers['idempotency-key']).toBeUndefined();
  });

  it('the workbench reads the technician first, then its credentials, the company, eligibility, blocks and history', async () => {
    const empty = { blocks: [] };
    const none = { overrides: [] };
    const { deps, seen } = await setup([
      ok(technician()),
      ok({ technician_id: TECHNICIAN_ID, credentials: [credential()] }),
      ok({ contractor_id: CONTRACTOR_ID, credentials: [] }),
      ok({
        technician_id: TECHNICIAN_ID,
        eligible: true,
        reason_codes: [],
        policy_name: null,
        policy_version: null,
      }),
      ok(empty),
      ok(empty),
      ok(none),
      ok(none),
    ]);
    const result = await readWorkbench(deps, TECHNICIAN_ID);
    expect(result.ok).toBe(true);
    expect(seen[0]?.url).toBe(`${BASE}/technicians/${TECHNICIAN_ID}`);
    const rest = seen.slice(1).map((s) => {
      const url = new URL(s.url);
      return `${url.pathname}${url.search}`;
    });
    expect(rest.sort()).toEqual(
      [
        `/api/v1/technicians/${TECHNICIAN_ID}/credentials`,
        `/api/v1/contractors/${CONTRACTOR_ID}/credentials`,
        `/api/v1/technicians/${TECHNICIAN_ID}/eligibility`,
        `/api/v1/manage/eligibility-blocks?subject_type=technician&subject_id=${TECHNICIAN_ID}`,
        `/api/v1/manage/eligibility-blocks?subject_type=contractor&subject_id=${CONTRACTOR_ID}`,
        `/api/v1/manage/manual-overrides?subject_type=technician&subject_id=${TECHNICIAN_ID}`,
        `/api/v1/manage/manual-overrides?subject_type=contractor&subject_id=${CONTRACTOR_ID}`,
      ].sort(),
    );
  });

  describe('the company page (G-OPSW-007-7)', () => {
    const rest = () => [
      ok({ contractor_id: CONTRACTOR_ID, credentials: [] }),
      ok({ blocks: [] }),
      ok({ overrides: [] }),
    ];

    it('a company this account may not read is said so, and the rest is read by the identifier', async () => {
      const { deps, seen } = await setup([problem(403, 'AUTH_FORBIDDEN'), ...rest()]);
      const result = await readCompanyPage(deps, CONTRACTOR_ID, true);
      expect(result).toMatchObject({
        ok: true,
        data: { contractorId: CONTRACTOR_ID, company: 'not_permitted', credentials: [] },
      });
      expect(seen).toHaveLength(4);
    });

    it('without the key the company is never asked for', async () => {
      const { deps, seen } = await setup(rest());
      const result = await readCompanyPage(deps, CONTRACTOR_ID, false);
      expect(result.ok ? result.data.company : 'refused').toBe('not_permitted');
      expect(seen).toHaveLength(3);
    });

    it.each([
      ['an unknown company', 404, 'SUPPLY_CONTRACTOR_NOT_FOUND', 'contractor_not_found'],
      ['any other 403', 403, 'API_CORS_ORIGIN_NOT_ALLOWED', undefined],
      ['the second factor', 401, 'AUTH_MULTI_FACTOR_REQUIRED', 'second_factor'],
      ['a server fault', 500, 'INTERNAL_UNEXPECTED', undefined],
    ])('%s still closes the page and reads nothing else', async (_name, status, code, id) => {
      const { deps, seen } = await setup([problem(status, code), ...rest()]);
      const result = await readCompanyPage(deps, CONTRACTOR_ID, true);
      expect(result.ok).toBe(false);
      if (id !== undefined) expect(result.ok ? 'ok' : result.refusal.id).toBe(id);
      expect(seen).toHaveLength(1);
    });

    it('an ended sign-in closes the page: the company is tried once more, and nothing else is read', async () => {
      const ended = () => problem(401, 'AUTH_CREDENTIAL_EXPIRED');
      const { deps, seen } = await setup([ended(), ended(), ...rest()]);
      const result = await readCompanyPage(deps, CONTRACTOR_ID, true);
      expect(result.ok).toBe(false);
      expect(new Set(seen.map((request) => request.url)).size).toBe(1);
      expect(seen).toHaveLength(2);
    });

    it('a company the server does not know, refused on every read as not permitted, closes the page', async () => {
      const refused = () => problem(403, 'AUTH_FORBIDDEN');
      const { deps } = await setup([refused(), refused(), refused(), refused()]);
      const result = await readCompanyPage(deps, CONTRACTOR_ID, true);
      expect(result.ok ? 'ok' : result.refusal.id).toBe('forbidden');
    });

    it('a refusal of any other read still closes the page', async () => {
      const company = () => ok({ id: CONTRACTOR_ID, legal_name: 'FIXTURE COMPANY', version: 1 });
      for (const at of [0, 1, 2]) {
        const answers = rest();
        answers[at] = problem(403, 'AUTH_FORBIDDEN');
        const { deps } = await setup([company(), ...answers]);
        const result = await readCompanyPage(deps, CONTRACTOR_ID, true);
        expect(result.ok ? 'ok' : result.refusal.id).toBe('forbidden');
      }
    });
  });

  it('an unknown technician reads nothing else', async () => {
    const { deps, seen } = await setup([problem(404, 'SUPPLY_TECHNICIAN_NOT_FOUND')]);
    const result = await readWorkbench(deps, TECHNICIAN_ID);
    expect(result.ok ? 'ok' : result.refusal.id).toBe('technician_not_found');
    expect(seen).toHaveLength(1);
  });
});

describe('a submission is bound to the person it was started for (G-CMD-RETRY-PERSON-1; review round item 3)', () => {
  it('a 503, then a sign-out during the wait: ONE request, a refusal, nothing sent after it', async () => {
    const { deps, seen, session } = await setup([
      problem(503, 'AUTH_AUTHORIZER_UNAVAILABLE'),
      ok(technician({ status: 'APPROVED' })),
    ]);
    const result = await approveTechnician(
      { ...deps, sleep: () => session.signOut() },
      SCOPE,
      TECHNICIAN_ID,
      4,
    );
    expect(result.ok).toBe(false);
    expect(seen).toHaveLength(1);
  });

  it('the same person throughout: the retry is sent with the same key and succeeds', async () => {
    const { deps, seen } = await setup([
      problem(503, 'AUTH_AUTHORIZER_UNAVAILABLE'),
      ok(technician({ status: 'APPROVED' })),
    ]);
    const result = await approveTechnician(deps, SCOPE, TECHNICIAN_ID, 4);
    expect(result.ok).toBe(true);
    expect(seen).toHaveLength(2);
    expect(seen[1]?.headers['idempotency-key']).toBe(seen[0]?.headers['idempotency-key']);
  });
});
