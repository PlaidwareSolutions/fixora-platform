import { createApiClient } from '@fixora/api-client';
import { createDraftStore } from '@fixora/staff-shell';
import { describe, expect, it } from 'vitest';

import { scriptedProvider, testServices } from '../test-services';
import {
  type ClaimDeps,
  claimScope,
  claimStep,
  decideClaim,
  openClaim,
  readClaim,
  readClaims,
  recordEvidence,
} from './claim-api';
import { CLAIM_ID, INCIDENT_ID, WORK_ORDER_ID, claim, detail } from './fixtures';

/**
 * The claim calls through the real `@fixora/api-client` and session controller over a recording
 * `fetch` (FIX-OPSW-009 D-2, D-5, D-7): the path, method, body, bearer and `Idempotency-Key` the
 * server would receive.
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
const ok = (data: unknown, status = 200): Response => json(status, { data, meta: META });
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
  const deps: ClaimDeps = {
    api,
    session: parts.session,
    drafts: createDraftStore(() => 1),
    sleep: () => Promise.resolve(),
  };
  return { deps, seen };
}

const BASE = 'https://api.example.test/api/v1/manage/claims';
const SCOPE = claimScope(CLAIM_ID);

describe('the reads (D-3)', () => {
  it('the claims of one state; one claim with its evidence and steps', async () => {
    const { deps, seen } = await setup([
      ok({ claims: [claim()], truncated: false }),
      ok(detail({ status: 'REVIEW' })),
    ]);
    const list = await readClaims(deps, 'EVIDENCE_GATHERING');
    expect(list.ok && list.data.claims).toHaveLength(1);
    expect(seen[0]?.url).toBe(`${BASE}?status=EVIDENCE_GATHERING`);
    const one = await readClaim(deps, CLAIM_ID);
    expect(one.ok && one.data.claim.status).toBe('REVIEW');
    expect([seen[1]?.method, seen[1]?.url]).toEqual(['GET', `${BASE}/${CLAIM_ID}`]);
  });
});

describe('the commands send what the contract defines (D-2, D-7)', () => {
  it('open: the work order and the incident or null, a key, the bearer', async () => {
    const { deps, seen } = await setup([ok(claim(), 201), ok(claim(), 201)]);
    expect((await openClaim(deps, WORK_ORDER_ID, '')).ok).toBe(true);
    expect([seen[0]?.method, seen[0]?.url]).toEqual(['POST', BASE]);
    expect(seen[0]?.body).toEqual({ work_order_id: WORK_ORDER_ID, incident_id: null });
    expect(seen[0]?.headers['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
    expect(seen[0]?.headers.authorization).toBe('Bearer credential.for.test');
    await openClaim(deps, WORK_ORDER_ID, INCIDENT_ID);
    expect(seen[1]?.body).toEqual({ work_order_id: WORK_ORDER_ID, incident_id: INCIDENT_ID });
  });

  it('evidence: the kind and the reference only', async () => {
    const { deps, seen } = await setup([
      ok(
        {
          claim: claim({ status: 'EVIDENCE_GATHERING', version: 2 }),
          evidence: {
            evidence_id: KEY,
            kind: 'INCIDENT',
            reference_id: INCIDENT_ID,
            recorded_at: '2026-12-01T10:00:00.000Z',
          },
        },
        201,
      ),
    ]);
    await recordEvidence(deps, SCOPE, CLAIM_ID, 'INCIDENT', INCIDENT_ID);
    expect(seen[0]?.url).toBe(`${BASE}/${CLAIM_ID}/evidence`);
    expect(seen[0]?.body).toEqual({ kind: 'INCIDENT', reference_id: INCIDENT_ID });
  });

  it('each step: its own path and the version read only', async () => {
    const paths = {
      review: 'review',
      remediation: 'remediation',
      close: 'close',
      withdraw: 'withdrawal',
    };
    for (const [step, path] of Object.entries(paths)) {
      const { deps, seen } = await setup([ok(claim())]);
      await claimStep(deps, SCOPE, CLAIM_ID, step as keyof typeof paths, 4);
      expect(seen[0]?.url, step).toBe(`${BASE}/${CLAIM_ID}/${path}`);
      expect(seen[0]?.body, step).toEqual({ expected_version: 4 });
    }
  });

  it('decide: the version and the typed outcome code', async () => {
    const { deps, seen } = await setup([ok(claim({ status: 'DECISION' }))]);
    await decideClaim(deps, SCOPE, CLAIM_ID, 5, 'FIXTURE_OUTCOME');
    expect(seen[0]?.url).toBe(`${BASE}/${CLAIM_ID}/decision`);
    expect(seen[0]?.body).toEqual({ expected_version: 5, outcome_code: 'FIXTURE_OUTCOME' });
  });
});

describe('keys and refusals (D-2, D-8, D-9)', () => {
  it('a retry of the same body reuses the key; an edited body gets a new one', async () => {
    const { deps, seen } = await setup([
      problem(409, 'CLAIM_OUTCOME_NOT_LISTED'),
      problem(409, 'CLAIM_OUTCOME_NOT_LISTED'),
      ok(claim({ status: 'DECISION' })),
    ]);
    const first = await decideClaim(deps, SCOPE, CLAIM_ID, 5, 'FIXTURE_A');
    expect(!first.ok && first.refusal.id).toBe('outcome_not_listed');
    await decideClaim(deps, SCOPE, CLAIM_ID, 5, 'FIXTURE_A');
    await decideClaim(deps, SCOPE, CLAIM_ID, 5, 'FIXTURE_B');
    const keys = seen.map((s) => s.headers['idempotency-key']);
    expect(keys[0]).toBe(keys[1]);
    expect(keys[2]).not.toBe(keys[1]);
  });

  it('the fresh-sign-in refusal is a step-up, not a renewal and a resend', async () => {
    const { deps, seen } = await setup([problem(401, 'AUTH_RECENT_SIGN_IN_REQUIRED')]);
    const result = await claimStep(deps, SCOPE, CLAIM_ID, 'close', 6);
    expect(!result.ok && result.refusal).toMatchObject({
      id: 'recent_sign_in',
      effect: 'step_up',
    });
    expect(seen).toHaveLength(1);
  });
});
