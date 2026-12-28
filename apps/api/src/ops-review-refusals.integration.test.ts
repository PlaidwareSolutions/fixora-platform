import { createStaticTradeCatalog } from '@fixora/domain-diagnosis-ai/application';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type DiagnosisActors,
  UNRESOLVED_POLICY,
  WORKER_ACTOR,
  addProcessedMedia,
  asWorker,
  mediaProcessingCase,
  setUpDiagnosisActors,
} from './test-support/diagnosis-actors.js';
import {
  type IdentityApi,
  type StartIdentityApiOptions,
  startIdentityApi,
} from './test-support/identity-api.js';

/**
 * FIX-OPSW-005 AC-18: the refusals of the reviewer's operations that neither the chain
 * (`ops-review-chain`) nor the approved lists (`ops-review-not-approved`) reach, through the real
 * pipeline, PostgreSQL and the real `Authorizer`. `DIAGNOSIS_ANALYSIS_STALE` is not here: only the
 * worker's own command raises it, no route a reviewer can call does.
 */
const M = '/api/v1/manage';
const NOBODY = '00000000-0000-4000-8000-000000000000';

function reviewerOf(options: StartIdentityApiOptions) {
  let api: IdentityApi | undefined;
  let fixtures: DiagnosisActors | undefined;
  beforeAll(async () => {
    api = await startIdentityApi(options);
    fixtures = await setUpDiagnosisActors(api);
  });
  afterAll(async () => {
    await api?.close();
  });
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  const f = (): DiagnosisActors => {
    if (fixtures === undefined) throw new Error('fixtures not set up');
    return fixtures;
  };
  const principalOf = (kind: 'reviewer' | 'owner') => {
    const { principal } = f().actors[kind];
    if (principal === undefined) throw new Error(`no ${kind}`);
    return principal;
  };
  const post = (operationId: string, path: string, body: Record<string, unknown>) =>
    a().call({
      operationId,
      method: 'POST',
      path: `${M}/${path}`,
      principal: principalOf('reviewer'),
      body,
    });
  const route = (caseId: string, expected_version: number) =>
    post('routeHeldCaseToReview', `diagnostics/${caseId}/route-to-review`, { expected_version });
  const start = (reviewId: string, expected_version: number) =>
    post('startHumanReview', `diagnostic-reviews/${reviewId}/start`, { expected_version });
  const sendBack = (reviewId: string, expected_version: number) =>
    post('completeHumanReview', `diagnostic-reviews/${reviewId}/complete`, {
      expected_version,
      outcome: 'MORE_EVIDENCE_REQUIRED',
    });
  const conclude = (
    reviewId: string,
    expected_version: number,
    body: Record<string, unknown> = {},
  ) =>
    post('concludeHeldCaseWithResult', `diagnostic-reviews/${reviewId}/conclude-with-result`, {
      expected_version,
      recommendation_code: 'TEST_CODE',
      ...body,
    });
  const close = (reviewId: string, expected_version: number) =>
    post('closeWithSafetyGuidance', `diagnostic-reviews/${reviewId}/close-with-safety-guidance`, {
      expected_version,
      guidance_id: 'TEST_GUIDANCE',
      guidance_version: 1,
    });
  const evidence = (caseId: string) =>
    a().call({
      operationId: 'getDiagnosticEvidence',
      method: 'GET',
      path: `${M}/diagnostics/${caseId}/evidence`,
      principal: principalOf('reviewer'),
    });

  /** Routed and started by the reviewer, at the version given. */
  async function reviewing(caseId: string, version: number) {
    const routed = await route(caseId, version);
    expect(routed.status).toBe(200);
    const reviewId = String(routed.data.review_id);
    const begun = await start(reviewId, Number(routed.data.version));
    expect(begun.status).toBe(200);
    return { caseId, reviewId, version: Number(begun.data.case_version) };
  }
  async function started() {
    const held = await mediaProcessingCase(a(), f(), UNRESOLVED_POLICY());
    await addProcessedMedia(a(), held.caseId);
    return reviewing(held.caseId, held.version);
  }
  /** Everything a command would have changed. */
  const written = (caseId: string) =>
    a().admin.rows(
      `SELECT c.status, c.version,
              (SELECT json_agg(json_build_array(r.id, r.status, r.version, r.outcome) ORDER BY r.id)
                 FROM diagnosis.human_reviews r WHERE r.diagnostic_case_id = c.id) AS reviews,
              (SELECT count(*)::int FROM diagnosis.recommendations x WHERE x.diagnostic_case_id = c.id) AS results,
              (SELECT count(*)::int FROM platform.outbox_events o WHERE o.aggregate_id = c.id) AS events
         FROM diagnosis.diagnostic_cases c WHERE c.id = $1`,
      [caseId],
    );
  return {
    a,
    principalOf,
    route,
    start,
    sendBack,
    conclude,
    close,
    evidence,
    reviewing,
    started,
    written,
  };
}

describe('FIX-OPSW-005 AC-18: the remaining refusals, over HTTP', () => {
  const s = reviewerOf({});

  test('a trade Supply does not know refuses the result, and nothing is written', async () => {
    const c = await s.started();
    const before = await s.written(c.caseId);
    expect(before).toHaveLength(1);
    const refused = await s.conclude(c.reviewId, c.version, { trade_code: 'NOT_A_TRADE' });
    expect([refused.status, refused.code]).toEqual([422, 'DIAGNOSIS_TRADE_UNKNOWN']);
    expect(await s.written(c.caseId)).toEqual(before);
    expect((await s.conclude(c.reviewId, c.version)).status).toBe(200);
  });

  test('a review that is started, or ended, cannot be started or ended in a state that has passed', async () => {
    const c = await s.started();
    const before = await s.written(c.caseId);
    const twice = await s.start(c.reviewId, c.version);
    expect([twice.status, twice.code]).toEqual([409, 'DIAGNOSIS_INVALID_STATE_TRANSITION']);
    expect(await s.written(c.caseId)).toEqual(before);
    const done = await s.conclude(c.reviewId, c.version);
    expect(done.status).toBe(200);
    const again = await s.conclude(c.reviewId, Number(done.data.version));
    expect([again.status, again.code]).toEqual([409, 'DIAGNOSIS_INVALID_STATE_TRANSITION']);
  });

  test('the earlier, completed review of a case that is under review again ends nothing', async () => {
    const first = await s.started();
    expect((await s.sendBack(first.reviewId, first.version)).status).toBe(200);
    // the household sends it again, and it is held, routed and started once more
    const draft = await s
      .a()
      .admin.rows<{ version: number }>(
        'SELECT version FROM diagnosis.diagnostic_cases WHERE id = $1',
        [first.caseId],
      );
    s.a().diagnosis.safety.script(UNRESOLVED_POLICY());
    const submitted = await s.a().call({
      operationId: 'submitDiagnosticCase',
      method: 'POST',
      path: `/api/v1/diagnostics/${first.caseId}/submit`,
      principal: s.principalOf('owner'),
      body: { expected_version: draft[0]?.version },
    });
    expect(submitted.status).toBe(202);
    const media = await asWorker(s.a(), (tx) =>
      s.a().diagnosis.application.commands.startMediaProcessing(tx, {
        actor: WORKER_ACTOR,
        operationId: crypto.randomUUID(),
        caseId: first.caseId,
        expectedVersion: Number(submitted.data.version),
      }),
    );
    const second = await s.reviewing(first.caseId, media.data.version);
    expect(second.reviewId).not.toBe(first.reviewId);
    const before = await s.written(first.caseId);
    for (const end of [s.conclude, s.sendBack]) {
      const refused = await end(first.reviewId, second.version);
      expect([refused.status, refused.code], end.name).toEqual([409, 'DIAGNOSIS_REVIEW_COMPLETED']);
    }
    expect(await s.written(first.caseId)).toEqual(before);
  });

  test('a case or a review that does not exist is not found by any of the operations', async () => {
    for (const answer of [await s.route(NOBODY, 1), await s.evidence(NOBODY)]) {
      expect([answer.status, answer.code]).toEqual([404, 'DIAGNOSIS_CASE_NOT_FOUND']);
    }
    for (const act of [s.start, s.sendBack, s.conclude, s.close]) {
      const answer = await act(NOBODY, 1);
      expect([answer.status, answer.code], act.name).toEqual([404, 'DIAGNOSIS_REVIEW_NOT_FOUND']);
    }
  });
});

describe('FIX-OPSW-005 AC-18: when something Diagnosis needs is not there', () => {
  const trades = createStaticTradeCatalog(['HVAC']);
  const s = reviewerOf({ diagnosisTradeCatalog: trades, diagnosisWithoutStore: true });

  test('trades that cannot be read refuse a result with a trade; once readable it is accepted', async () => {
    const c = await s.started();
    const before = await s.written(c.caseId);
    trades.fail(new Error('the catalogue is away'));
    const refused = await s.conclude(c.reviewId, c.version, { trade_code: 'HVAC' });
    expect([refused.status, refused.code]).toEqual([503, 'DIAGNOSIS_TRADE_CATALOG_UNAVAILABLE']);
    expect(await s.written(c.caseId)).toEqual(before);
    trades.fail(undefined);
    const done = await s.conclude(c.reviewId, c.version, { trade_code: 'HVAC' });
    expect([done.status, done.data.status]).toEqual([200, 'CUSTOMER_DECISION']);
  });

  test('without a file store the evidence is refused, no link is given and no read is recorded', async () => {
    const c = await s.started();
    const refused = await s.evidence(c.caseId);
    expect([refused.status, refused.code]).toEqual([503, 'DIAGNOSIS_STORAGE_UNAVAILABLE']);
    expect(JSON.stringify(refused.body)).not.toContain('read_url');
    expect(
      await s
        .a()
        .admin.rows(
          "SELECT action FROM platform.audit_events WHERE action = 'diagnostic-evidence.read' AND resource_id = $1",
          [c.caseId],
        ),
    ).toEqual([]);
  });
});
