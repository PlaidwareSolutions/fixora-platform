import { randomUUID } from 'node:crypto';

import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { systemActorId } from '@fixora/platform-events';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type DiagnosisActorKind,
  type DiagnosisActors,
  asWorker,
  assignReviewer,
  escalatedCase,
  mediaProcessingCase,
  setUpDiagnosisActors,
  WORKER_ACTOR,
} from './test-support/diagnosis-actors.js';
import {
  type CallResult,
  type IdentityApi,
  startIdentityApi,
} from './test-support/identity-api.js';
import { apiRoutes } from './routes/index.js';
import { stubApiDomains } from './test-support/domains.js';

/**
 * FIX-DIAG-005 AC-01 and AC-02: the Diagnosis authorization matrix, route-table driven, through the
 * real pipeline, PostgreSQL and the composed Customer & Identity `Authorizer` (FIX-ID-005; no test
 * authoriser). Every one of the 30 Diagnosis routes (FIX-DIAG-011 added eight) is called by each of six actors; every cell
 * asserts its status and code, and every non-2xx cell asserts that nothing was written: no
 * `diagnosis` row, audit row or outbox row (and, for a refusal of the pipeline, no idempotency
 * record).
 *
 * Actors: anonymous (no credential); owner and member (household roles that hold the four case keys
 * on the household's property, R20); stranger (a homeowner of another household); reviewer (a
 * `platform_admin` assignment found by permission, Wave 2); staff (platform staff who hold no
 * Diagnosis key). A cell of an authorised actor is the domain's own answer for a deliberately inert
 * request (a stale version, an unknown asset): it proves the request got past authorization and
 * changed nothing.
 *
 * Denial shapes: no credential is 401; a caller without the permission is 403 on a reviewer route
 * (no existence oracle: a known and an unknown review answer the same); a caller who cannot read the
 * case is 404 `DIAGNOSIS_CASE_NOT_FOUND`, the same as for an unknown case.
 */
type Cell = readonly [status: number, code: string | undefined];

interface Context {
  readonly caseId: string;
  readonly unknownCaseId: string;
  readonly unknownReviewId: string;
  readonly unknownAssetId: string;
  readonly propertyId: string;
}

interface MatrixRoute {
  readonly operationId: string;
  readonly method: 'GET' | 'POST';
  readonly path: (c: Context) => string;
  readonly body?: (c: Context) => unknown;
  readonly cells: Readonly<Record<DiagnosisActorKind, Cell>>;
}

const AUTH_REQUIRED: Cell = [401, 'AUTH_REQUIRED'];
const FORBIDDEN: Cell = [403, 'AUTH_FORBIDDEN'];
const NO_CASE: Cell = [404, 'DIAGNOSIS_CASE_NOT_FOUND'];
const STALE = { expected_version: 999 };

/** The four case actors: the household's two (owner, member) get `own`; the rest `hidden`. */
const caseCells = (own: Cell, hidden: Cell = NO_CASE): MatrixRoute['cells'] => ({
  anonymous: AUTH_REQUIRED,
  owner: own,
  member: own,
  stranger: hidden,
  reviewer: hidden,
  staff: hidden,
});
/** A reviewer route: the reviewer gets the domain's answer; everyone else is refused 403. */
const reviewerCells = (answer: Cell): MatrixRoute['cells'] => ({
  anonymous: AUTH_REQUIRED,
  owner: FORBIDDEN,
  member: FORBIDDEN,
  stranger: FORBIDDEN,
  reviewer: answer,
  staff: FORBIDDEN,
});

const D = '/api/v1/diagnostics';
const M = '/api/v1/manage';
const ROUTES: readonly MatrixRoute[] = [
  {
    // FIX-DIAG-013: the household's own equipment; no consent is granted in this suite. The
    // technician's read is under Service Execution's permission (`label-read.integration.test.ts`)
    operationId: 'readEquipmentLabel',
    method: 'POST',
    path: (c) => `/api/v1/properties/${c.propertyId}/equipment-label-reads`,
    body: () => ({ purpose: 'HOMEOWNER_EQUIPMENT', photo_base64: 'AA==' }),
    cells: caseCells([403, 'DIAGNOSIS_MEDIA_CONSENT_REQUIRED'], FORBIDDEN),
  },
  {
    operationId: 'createDiagnosticCase',
    method: 'POST',
    path: () => D,
    body: (c) => ({ property_id: c.propertyId }),
    cells: {
      anonymous: AUTH_REQUIRED,
      owner: [201, undefined],
      member: [201, undefined],
      stranger: FORBIDDEN,
      reviewer: FORBIDDEN,
      staff: FORBIDDEN,
    },
  },
  {
    operationId: 'getDiagnosticCase',
    method: 'GET',
    path: (c) => `${D}/${c.caseId}`,
    cells: caseCells([200, undefined]),
  },
  {
    // FIX-HO-004 (A-17): readable by whoever may read the case, the same 404 for everyone else
    operationId: 'getIntakeQuestions',
    method: 'GET',
    path: (c) => `${D}/${c.caseId}/intake-questions`,
    cells: caseCells([200, undefined]),
  },
  {
    // FIX-HO-005 (A-23): the capture limits and wording, readable like the case
    operationId: 'getCaptureRequirements',
    method: 'GET',
    path: (c) => `${D}/${c.caseId}/capture-requirements`,
    cells: caseCells([200, undefined]),
  },
  {
    // FIX-HO-006 (A-32): the household's step, readable like the case
    operationId: 'getAnalysisStatus',
    method: 'GET',
    path: (c) => `${D}/${c.caseId}/analysis-status`,
    cells: caseCells([200, undefined]),
  },
  {
    // FIX-HO-006 (A-33): the open cases of a property; the resource is the property, so a caller
    // who may not read it is refused 403 (not a missing case)
    operationId: 'listDiagnosticCases',
    method: 'GET',
    path: (c) => `${D}?property_id=${c.propertyId}`,
    cells: caseCells([200, undefined], FORBIDDEN),
  },
  {
    // A-18: the pre-capture safety check; the matrix safety port answers "no active policy" (review)
    operationId: 'checkCaseSafety',
    method: 'POST',
    path: (c) => `${D}/${c.caseId}/safety-check`,
    body: () => ({}),
    cells: caseCells([200, undefined]),
  },
  {
    operationId: 'submitDiagnosticCase',
    method: 'POST',
    path: (c) => `${D}/${c.caseId}/submit`,
    body: () => STALE,
    cells: caseCells([409, 'VERSION_CONFLICT']),
  },
  {
    operationId: 'requestMediaUpload',
    method: 'POST',
    path: (c) => `${D}/${c.caseId}/media/upload-requests`,
    body: () => ({ content_type: 'video/mp4', size_bytes: 500, purpose: 'diagnostic_original' }),
    // the actor has not consented to media capture: the domain refuses after authorization
    cells: caseCells([403, 'DIAGNOSIS_MEDIA_CONSENT_REQUIRED']),
  },
  {
    operationId: 'confirmMediaUpload',
    method: 'POST',
    path: (c) => `${D}/${c.caseId}/media/${c.unknownAssetId}/confirm`,
    body: () => ({}),
    cells: caseCells([404, 'DIAGNOSIS_MEDIA_NOT_FOUND']),
  },
  {
    operationId: 'recordIntakeAnswer',
    method: 'POST',
    path: (c) => `${D}/${c.caseId}/intake-answers`,
    body: () => ({ ...STALE, question_key: 'noise', answer: 'a rattle' }),
    cells: caseCells([409, 'VERSION_CONFLICT']),
  },
  {
    operationId: 'abandonMediaUpload',
    method: 'POST',
    path: (c) => `${D}/${c.caseId}/media/${c.unknownAssetId}/abandon`,
    body: () => ({}),
    cells: caseCells([404, 'DIAGNOSIS_MEDIA_NOT_FOUND']),
  },
  {
    operationId: 'getPreliminaryResult',
    method: 'GET',
    path: (c) => `${D}/${c.caseId}/result`,
    cells: caseCells([409, 'DIAGNOSIS_RESULT_NOT_READY']),
  },
  {
    operationId: 'listHumanReviewQueue',
    method: 'GET',
    path: () => `${M}/diagnostic-reviews`,
    cells: reviewerCells([200, undefined]),
  },
  {
    operationId: 'startHumanReview',
    method: 'POST',
    path: (c) => `${M}/diagnostic-reviews/${c.unknownReviewId}/start`,
    body: () => ({ expected_version: 1 }),
    cells: reviewerCells([404, 'DIAGNOSIS_REVIEW_NOT_FOUND']),
  },
  {
    operationId: 'completeHumanReview',
    method: 'POST',
    path: (c) => `${M}/diagnostic-reviews/${c.unknownReviewId}/complete`,
    body: () => ({ expected_version: 1, outcome: 'RESULT_READY' }),
    cells: reviewerCells([404, 'DIAGNOSIS_REVIEW_NOT_FOUND']),
  },
  {
    operationId: 'closeWithSafetyGuidance',
    method: 'POST',
    path: (c) => `${M}/diagnostic-reviews/${c.unknownReviewId}/close-with-safety-guidance`,
    body: () => ({ expected_version: 1, guidance_id: 'TEST_GUIDANCE', guidance_version: 1 }),
    cells: reviewerCells([404, 'DIAGNOSIS_REVIEW_NOT_FOUND']),
  },
  {
    // FIX-DIAG-007 (A-20): the named reviewer's own result; a household member is refused like any non-reviewer
    operationId: 'concludeHeldCaseWithResult',
    method: 'POST',
    path: (c) => `${M}/diagnostic-reviews/${c.unknownReviewId}/conclude-with-result`,
    body: () => ({ expected_version: 1, recommendation_code: 'TEST_CODE' }),
    cells: reviewerCells([404, 'DIAGNOSIS_REVIEW_NOT_FOUND']),
  },
  {
    // FIX-DIAG-007 (A-22): the reviewer's list of held cases
    operationId: 'listHeldCases',
    method: 'GET',
    path: () => `${M}/diagnostics/held`,
    cells: reviewerCells([200, undefined]),
  },
  {
    operationId: 'routeHeldCaseToReview',
    method: 'POST',
    path: (c) => `${M}/diagnostics/${c.caseId}/route-to-review`,
    body: () => STALE,
    cells: reviewerCells([409, 'VERSION_CONFLICT']),
  },
  {
    operationId: 'getDiagnosticEvidence',
    method: 'GET',
    path: (c) => `${M}/diagnostics/${c.caseId}/evidence`,
    // a reviewer reads evidence only while the case waits for or is under review
    cells: reviewerCells([409, 'DIAGNOSIS_CASE_NOT_UNDER_REVIEW']),
  },
  {
    operationId: 'getSafetyAnswers',
    method: 'GET',
    path: (c) => `${M}/diagnostics/${c.caseId}/safety-answers`,
    cells: reviewerCells([409, 'DIAGNOSIS_CASE_NOT_UNDER_REVIEW']),
  },
  {
    operationId: 'getAITrace',
    method: 'GET',
    path: (c) => `${M}/diagnostics/${c.caseId}/trace`,
    cells: reviewerCells([200, undefined]),
  },
  // FIX-DIAG-011 (OD-W9-17): platform_admin only, which the reviewer fixture is; each authorised
  // cell is an inert request the domain refuses (or a read), so nothing is written. The full
  // flows and the operations agent are diagnosis-ai-rollouts.integration.test.ts
  {
    operationId: 'registerModelVersion',
    method: 'POST',
    path: () => `${M}/ai-versions/models`,
    body: () => ({
      provider_key: 'fixture-provider',
      model_key: 'fixture-model',
      version_label: '1',
      reason: ' ',
    }),
    cells: reviewerCells([422, 'DIAGNOSIS_REASON_REQUIRED']),
  },
  {
    operationId: 'registerPromptVersion',
    method: 'POST',
    path: () => `${M}/ai-versions/prompts`,
    body: () => ({
      prompt_key: 'fixture-prompt',
      version_number: 1,
      content_checksum: 'a'.repeat(64),
      reason: ' ',
    }),
    cells: reviewerCells([422, 'DIAGNOSIS_REASON_REQUIRED']),
  },
  {
    operationId: 'registerRuleVersion',
    method: 'POST',
    path: () => `${M}/ai-versions/rules`,
    body: () => ({
      rule_key: 'fixture-rule',
      version_number: 1,
      content_checksum: 'a'.repeat(64),
      reason: ' ',
    }),
    cells: reviewerCells([422, 'DIAGNOSIS_REASON_REQUIRED']),
  },
  {
    operationId: 'listAiVersions',
    method: 'GET',
    path: () => `${M}/ai-versions`,
    cells: reviewerCells([200, undefined]),
  },
  {
    operationId: 'listAiRollouts',
    method: 'GET',
    path: () => `${M}/ai-rollouts`,
    cells: reviewerCells([200, undefined]),
  },
  // FIX-DIAG-012: the monthly AI cost read, under the same key as the rollout reads
  {
    operationId: 'getAiCost',
    method: 'GET',
    path: () => `${M}/ai-cost`,
    cells: reviewerCells([200, undefined]),
  },
  {
    operationId: 'proposeAiRollout',
    method: 'POST',
    path: () => `${M}/ai-rollouts`,
    body: () => ({
      kind: 'rollout',
      model_version_id: randomUUID(),
      prompt_version_id: randomUUID(),
      rule_version_id: randomUUID(),
      evidence_reference: 'EVAL-1',
      expected_active_rollout_id: null,
      reason: 'matrix',
    }),
    cells: reviewerCells([404, 'DIAGNOSIS_AI_VERSION_NOT_FOUND']),
  },
  {
    operationId: 'approveAiRollout',
    method: 'POST',
    path: (c) => `${M}/ai-rollouts/${c.unknownReviewId}/approve`,
    body: () => ({ expected_version: 1, reason: 'matrix' }),
    cells: reviewerCells([404, 'DIAGNOSIS_AI_ROLLOUT_NOT_FOUND']),
  },
  {
    operationId: 'declineAiRollout',
    method: 'POST',
    path: (c) => `${M}/ai-rollouts/${c.unknownReviewId}/decline`,
    body: () => ({ expected_version: 1, reason: 'matrix' }),
    cells: reviewerCells([404, 'DIAGNOSIS_AI_ROLLOUT_NOT_FOUND']),
  },
];

const ACTOR_KINDS: readonly DiagnosisActorKind[] = [
  'anonymous',
  'owner',
  'member',
  'stranger',
  'reviewer',
  'staff',
];

/** Every row a refused request must leave as it was: all `diagnosis` tables, audit and outbox. */
async function diagnosisCounts(api: IdentityApi): Promise<Record<string, number>> {
  const tables = await api.admin.rows<{ name: string }>(
    "SELECT format('%I.%I', schemaname, relname) AS name FROM pg_stat_user_tables WHERE schemaname = 'diagnosis' ORDER BY relname COLLATE \"C\"",
  );
  const out: Record<string, number> = {};
  for (const table of tables) {
    const [row] = await api.admin.rows<{ n: string }>(
      `SELECT count(*)::text AS n FROM ${table.name}`,
    );
    out[table.name] = Number(row?.n ?? '0');
  }
  for (const name of ['platform.audit_events', 'platform.outbox_events']) {
    const [row] = await api.admin.rows<{ n: string }>(`SELECT count(*)::text AS n FROM ${name}`);
    out[name] = Number(row?.n ?? '0');
  }
  return out;
}

describe('FIX-DIAG-005: the Diagnosis authorization matrix on the real Authorizer', () => {
  let api: IdentityApi | undefined;
  let fixtures: DiagnosisActors | undefined;
  let context: Context | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  const f = (): DiagnosisActors => {
    if (fixtures === undefined) throw new Error('fixtures not set up');
    return fixtures;
  };
  const c = (): Context => {
    if (context === undefined) throw new Error('context not set up');
    return context;
  };

  const counts = (): Promise<Record<string, number>> => diagnosisCounts(a());
  const idempotencyCount = async (): Promise<number> =>
    Number(
      (
        await a().admin.rows<{ n: string }>(
          'SELECT count(*)::text AS n FROM platform.idempotency_records',
        )
      )[0]?.n,
    );

  beforeAll(async () => {
    api = await startIdentityApi({});
    fixtures = await setUpDiagnosisActors(a());
    const owner = f().actors.owner.principal;
    if (owner === undefined) throw new Error('no owner');
    const made = await a().call({
      operationId: 'createDiagnosticCase',
      method: 'POST',
      path: D,
      principal: owner,
      body: { property_id: f().propertyId },
    });
    expect(made.status).toBe(201);
    context = {
      caseId: String(made.data.diagnostic_case_id),
      unknownCaseId: randomUUID(),
      unknownReviewId: randomUUID(),
      unknownAssetId: randomUUID(),
      propertyId: f().propertyId,
    };
  });
  afterAll(async () => {
    await api?.close();
  });

  const call = (route: MatrixRoute, kind: DiagnosisActorKind): Promise<CallResult> => {
    const principal = f().actors[kind].principal;
    return a().call({
      operationId: route.operationId,
      method: route.method,
      path: route.path(c()),
      ...(principal === undefined ? {} : { principal }),
      ...(route.body === undefined ? {} : { body: route.body(c()) }),
    });
  };

  test('the matrix names every Diagnosis route of the running API and nothing else', () => {
    const running = apiRoutes(
      { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
      { checks: [], checkTimeoutMs: 100, draining: () => false },
      stubApiDomains(),
    )
      .filter((route) => route.access?.permission.owner === 'diagnosis-ai')
      .map((route) => route.operationId)
      .sort();
    expect(ROUTES.map((r) => r.operationId).sort()).toEqual(running);
    expect(running).toHaveLength(33);
    // every cell is defined for every actor
    for (const route of ROUTES)
      expect(Object.keys(route.cells).sort()).toEqual([...ACTOR_KINDS].sort());
  });

  for (const route of ROUTES) {
    test(`${route.operationId}: each actor gets its cell, and a refusal writes nothing`, async () => {
      for (const kind of ACTOR_KINDS) {
        const [status, code] = route.cells[kind];
        const before = await counts();
        const idempotencyBefore = await idempotencyCount();
        const result = await call(route, kind);
        const label = `${route.operationId} as ${kind}`;
        expect([result.status, result.code], label).toEqual([status, code]);
        if (status >= 400) {
          expect(await counts(), `${label} wrote nothing`).toEqual(before);
          // a refusal of the pipeline (401, 403, 404 before the handler) records no idempotency key
          if ([401, 403].includes(status) || code === 'DIAGNOSIS_CASE_NOT_FOUND') {
            expect(await idempotencyCount(), `${label} kept no idempotency record`).toBe(
              idempotencyBefore,
            );
          }
        }
      }
    });
  }

  test('no existence oracle: a hidden case answers exactly as an unknown case, a known review exactly as an unknown one', async () => {
    const stranger = f().actors.stranger.principal;
    const reviewer = f().actors.reviewer.principal;
    const owner = f().actors.owner.principal;
    if (stranger === undefined || reviewer === undefined || owner === undefined) {
      throw new Error('actors missing');
    }
    // the whole envelope minus the identifiers that differ per request (review MINOR 3)
    const strip = (value: unknown): unknown =>
      Array.isArray(value)
        ? value.map(strip)
        : typeof value === 'object' && value !== null
          ? Object.fromEntries(
              Object.entries(value)
                .filter(([key]) => !['correlation_id', 'request_id'].includes(key))
                .map(([key, inner]) => [key, strip(inner)]),
            )
          : value;
    const shape = (r: CallResult) => [r.status, r.code, strip(r.body)];
    for (const path of [(id: string) => `${D}/${id}`, (id: string) => `${D}/${id}/result`]) {
      const real = await a().call({
        operationId: path('x').endsWith('result') ? 'getPreliminaryResult' : 'getDiagnosticCase',
        method: 'GET',
        path: path(c().caseId),
        principal: stranger,
      });
      const unknown = await a().call({
        operationId: path('x').endsWith('result') ? 'getPreliminaryResult' : 'getDiagnosticCase',
        method: 'GET',
        path: path(c().unknownCaseId),
        principal: stranger,
      });
      expect(shape(real)).toEqual(shape(unknown));
      expect(real.status).toBe(404);
    }
    // a non-reviewer cannot tell a real review from an unknown one (existing L2): both 403
    const held = await escalatedReview();
    const known = await a().call({
      operationId: 'startHumanReview',
      method: 'POST',
      path: `${M}/diagnostic-reviews/${held}/start`,
      principal: owner,
      body: { expected_version: 1 },
    });
    const unknown = await a().call({
      operationId: 'startHumanReview',
      method: 'POST',
      path: `${M}/diagnostic-reviews/${randomUUID()}/start`,
      principal: owner,
      body: { expected_version: 1 },
    });
    expect(shape(known)).toEqual(shape(unknown));
    expect(known.status).toBe(403);
  });

  async function escalatedReview(): Promise<string> {
    const { escalatedCase } = await import('./test-support/diagnosis-actors.js');
    return (await escalatedCase(a(), f())).reviewId;
  }

  test('the matrix can fail: removing the reviewer permission turns its 2xx cell into a refusal', async () => {
    const reviewerUserId = f().actors.reviewer.userId;
    if (reviewerUserId === undefined) throw new Error('no reviewer');
    const queue = MATRIX_QUEUE();
    const before = await call(queue, 'reviewer');
    expect([before.status]).toEqual([200]);
    await a().admin.rows(
      'UPDATE identity.role_assignments SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL RETURNING id',
      [reviewerUserId],
    );
    const after = await call(queue, 'reviewer');
    expect([after.status, after.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    // the cell the matrix expects for a reviewer is 200: with the permission gone, it would fail
    expect([after.status, after.code]).not.toEqual(queue.cells.reviewer);
    await assignReviewer(a(), reviewerUserId);
    expect((await call(queue, 'reviewer')).status).toBe(200);
  });
  const MATRIX_QUEUE = (): MatrixRoute => {
    const route = ROUTES.find((r) => r.operationId === 'listHumanReviewQueue');
    if (route === undefined) throw new Error('queue route missing');
    return route;
  };

  test('the authorizer failing closes every route: 503, nothing written', async () => {
    const owner = f().actors.owner.principal;
    if (owner === undefined) throw new Error('no owner');
    const before = await counts();
    a().authorizer.fail(new Error('authorizer down'));
    try {
      for (const route of ROUTES) {
        const result = await call(route, 'owner');
        expect([result.status, result.code], route.operationId).toEqual([
          503,
          'AUTH_AUTHORIZER_UNAVAILABLE',
        ]);
      }
    } finally {
      a().authorizer.useReal();
    }
    expect(await counts()).toEqual(before);
  });

  test('a malformed answer from the authorizer is refused the same way (fail closed)', async () => {
    const before = await counts();
    a().authorizer.use({ name: 'bad', decide: () => Promise.resolve('yes' as never) });
    try {
      const result = await call(MATRIX_QUEUE(), 'reviewer');
      expect([result.status, result.code]).toEqual([503, 'AUTH_AUTHORIZER_UNAVAILABLE']);
    } finally {
      a().authorizer.useReal();
    }
    expect(await counts()).toEqual(before);
  });
});

describe('FIX-DIAG-005: the worker-driven commands accept only the registered AI worker', () => {
  let api: IdentityApi | undefined;
  let fixtures: DiagnosisActors | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  beforeAll(async () => {
    api = await startIdentityApi({});
    fixtures = await setUpDiagnosisActors(a());
  });
  afterAll(async () => {
    await api?.close();
  });

  type Run = (actor: unknown, held: { caseId: string; version: number }) => Promise<unknown>;

  test('every worker command and the plan read refuse every other actor with a TypeError, on a real case, and write nothing; the worker gets past the actor check', async () => {
    const owner = fixtures?.actors.owner.userId;
    const reviewer = fixtures?.actors.reviewer.userId;
    if (fixtures === undefined || owner === undefined || reviewer === undefined) {
      throw new Error('actors missing');
    }
    const held = await mediaProcessingCase(a(), fixtures);
    const c = a().diagnosis.application.commands;
    const q = a().diagnosis.application.queries;
    const asset = randomUUID();
    const base = (actor: unknown, h: { caseId: string; version: number }) => ({
      actor: actor as never,
      operationId: randomUUID(),
      caseId: h.caseId,
      expectedVersion: h.version + 100, // stale on purpose: the worker is refused later, by version
    });
    const media = (actor: unknown, h: { caseId: string }) => ({
      actor: actor as never,
      operationId: randomUUID(),
      caseId: h.caseId,
      assetId: asset,
    });
    const inTx = (work: (tx: Transaction) => Promise<unknown>) => asWorker(a(), work);
    const commands: Record<string, Run> = {
      startMediaProcessing: (actor, h) => inTx((tx) => c.startMediaProcessing(tx, base(actor, h))),
      startAnalysis: (actor, h) => inTx((tx) => c.startAnalysis(tx, base(actor, h))),
      recordAIAnalysis: (actor, h) =>
        inTx((tx) =>
          c.recordAIAnalysis(tx, {
            ...base(actor, h),
            analysis: { kind: 'failure', reason: 'TIMEOUT' },
          }),
        ),
      escalateSafety: (actor, h) =>
        inTx((tx) =>
          c.escalateSafety(tx, {
            ...base(actor, h),
            analysis: { kind: 'failure', reason: 'TIMEOUT' },
          }),
        ),
      requestHumanReview: (actor, h) =>
        inTx((tx) =>
          c.requestHumanReview(tx, {
            ...base(actor, h),
            analysis: { kind: 'failure', reason: 'TIMEOUT' },
          }),
        ),
      publishPreliminaryResult: (actor, h) =>
        inTx((tx) =>
          c.publishPreliminaryResult(tx, { ...base(actor, h), recommendationCode: 'X' }),
        ),
      createEstimateVersion: (actor, h) =>
        inTx((tx) => c.createEstimateVersion(tx, { ...base(actor, h), scopeContent: {} } as never)),
      recordMediaDerivatives: (actor, h) =>
        inTx((tx) =>
          c.recordMediaDerivatives(tx, { ...media(actor, h), step: 'frames', outputs: [] }),
        ),
      recordTranscript: (actor, h) =>
        inTx((tx) =>
          c.recordTranscript(tx, {
            ...media(actor, h),
            audioAssetId: asset,
            modelVersionId: randomUUID(),
            text: 'x',
            confidence: null,
          }),
        ),
      completeMediaProcessing: (actor, h) =>
        inTx((tx) =>
          c.completeMediaProcessing(tx, {
            ...media(actor, h),
            result: { status: 'processed' } as never,
          }),
        ),
      getMediaProcessingPlan: (actor, h) => q.getMediaProcessingPlan(media(actor, h)),
    };
    const consumer = { type: 'system', id: systemActorId('diagnosis.media-uploaded') };
    const impostors: readonly [string, unknown][] = [
      ['an owner', { type: 'user', userId: owner }],
      ['a reviewer', { type: 'user', userId: reviewer }],
      ['an unregistered system actor', { type: 'system', id: randomUUID() }],
      ['the media consumer, registered but not the worker', consumer],
      ['an anonymous actor', { type: 'anonymous' }],
      ['no actor', undefined],
    ];
    const before = await diagnosisCounts(a());
    for (const [name, run] of Object.entries(commands)) {
      for (const [label, actor] of impostors) {
        const failure = await run(actor, held).then(
          () => new Error('accepted'),
          (error: unknown) => error,
        );
        // the actor rule, not a missing case or a stale version: a TypeError, never an AppError
        expect(failure, `${name} as ${label}`).toBeInstanceOf(TypeError);
        expect(failure, `${name} as ${label}`).not.toBeInstanceOf(AppError);
      }
      // the registered worker passes the actor check and meets the domain's own refusal
      const accepted = await run(WORKER_ACTOR, held).then(
        () => new Error('unexpectedly succeeded'),
        (error: unknown) => error,
      );
      expect(accepted, `${name} as the worker`).toBeInstanceOf(AppError);
    }
    expect(await diagnosisCounts(a())).toEqual(before);

    // the orchestrator's snapshot is the worker's alone: every impostor is a TypeError, the worker reads
    for (const [label, actor] of impostors) {
      const failure = await q.getOrchestrationPlan({ actor, caseId: held.caseId }).then(
        () => new Error('accepted'),
        (error: unknown) => error,
      );
      expect(failure, `getOrchestrationPlan as ${label}`).toBeInstanceOf(TypeError);
    }
    expect(
      (await q.getOrchestrationPlan({ actor: WORKER_ACTOR, caseId: held.caseId })).status,
    ).toBe('MEDIA_PROCESSING');
    expect(await diagnosisCounts(a())).toEqual(before);

    // BeginMediaProcessing is the consumer's alone: the worker is the impostor there
    const begin = (actor: unknown) => inTx((tx) => c.beginMediaProcessing(tx, media(actor, held)));
    for (const [label, actor] of [...impostors, ['the AI worker', WORKER_ACTOR] as const]) {
      if (label === 'the media consumer, registered but not the worker') continue;
      const failure = await begin(actor).then(
        () => new Error('accepted'),
        (error: unknown) => error,
      );
      expect(failure, `beginMediaProcessing as ${label}`).toBeInstanceOf(TypeError);
    }
    expect(await begin(consumer).catch((e: unknown) => e)).toBeInstanceOf(AppError);
    expect(await diagnosisCounts(a())).toEqual(before);

    // RequestHumanReview answers a case already waiting from an early read: the actor rule is first
    const already = await escalatedCase(a(), fixtures);
    const ask = commands.requestHumanReview;
    if (ask === undefined) throw new Error('requestHumanReview missing from the table');
    const waiting = await diagnosisCounts(a());
    for (const [label, actor] of impostors) {
      const failure = await ask(actor, already).then(
        () => new Error('accepted'),
        (error: unknown) => error,
      );
      expect(failure, `requestHumanReview on a waiting case as ${label}`).toBeInstanceOf(TypeError);
    }
    expect(await diagnosisCounts(a())).toEqual(waiting);
  });

  test('the routing command accepts a user (a reviewer) or the worker, and nothing else', async () => {
    if (fixtures === undefined) throw new Error('fixtures missing');
    const held = await mediaProcessingCase(a(), fixtures);
    const c = a().diagnosis.application.commands;
    const before = await diagnosisCounts(a());
    const route = (actor: unknown) =>
      asWorker(a(), (tx) =>
        c.routeHeldCaseToReview(tx, {
          actor: actor as never,
          operationId: randomUUID(),
          caseId: held.caseId,
          body: { expected_version: held.version + 100 },
        }),
      ).then(
        () => new Error('accepted'),
        (error: unknown) => error,
      );
    for (const actor of [
      undefined,
      { type: 'system', id: randomUUID() },
      { type: 'system', id: systemActorId('diagnosis.media-uploaded') },
      { type: 'anonymous' },
    ]) {
      expect(await route(actor)).toBeInstanceOf(TypeError);
    }
    // the worker and a user get as far as the version check
    for (const actor of [WORKER_ACTOR, { type: 'user', userId: randomUUID() }]) {
      const error = await route(actor);
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).code).toBe('VERSION_CONFLICT');
    }
    expect(await diagnosisCounts(a())).toEqual(before);
  });
});
