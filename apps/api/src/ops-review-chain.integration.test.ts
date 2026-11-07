import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  ALLOW_CHECK,
  DENY_CHECK,
  WORKER_ACTOR,
  asWorker,
  registerVersions,
  type DiagnosisActors,
  UNRESOLVED_POLICY,
  addProcessedMedia,
  assignReviewer,
  escalatedCase,
  mediaProcessingCase,
  setUpDiagnosisActors,
} from './test-support/diagnosis-actors.js';
import {
  activeUser,
  type IdentityApi,
  type Principal,
  startIdentityApi,
} from './test-support/identity-api.js';

/**
 * FIX-OPSW-005 AC-18: the chain the Operations screens send, through the real pipeline, PostgreSQL
 * and the real `Authorizer`. The requests are the screens' (the same paths, bodies and idempotency
 * keys; `apps/operations/src/lib/review/bodies.ts` builds the bodies), in the order a reviewer takes
 * them: who am I, the queue and the held list, route, start, evidence, then the ending the queue
 * entry allows. The actions the screens do not offer are sent too: the server must refuse each, so
 * the screens' offering is never the only guard. The queue entry's three fields (amendment A-40) are
 * the inputs of the offering and are checked against what the server then does.
 */
const M = '/api/v1/manage';

describe('FIX-OPSW-005: the reviewer chain of the Operations screens over HTTP', () => {
  let api: IdentityApi | undefined;
  let fixtures: DiagnosisActors | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  const f = (): DiagnosisActors => {
    if (fixtures === undefined) throw new Error('fixtures not set up');
    return fixtures;
  };
  const who = (kind: 'owner' | 'reviewer' | 'member' | 'stranger' | 'staff'): Principal => {
    const principal = f().actors[kind].principal;
    if (principal === undefined) throw new Error(`no ${kind}`);
    return principal;
  };
  const reviewerId = (): string => {
    const id = f().actors.reviewer.userId;
    if (id === undefined) throw new Error('no reviewer id');
    return id;
  };

  beforeAll(async () => {
    api = await startIdentityApi({});
    fixtures = await setUpDiagnosisActors(a());
  });
  afterAll(async () => {
    await api?.close();
  });

  // the eight reviewer operations and /me, exactly as the screens call them
  const me = (principal: Principal) =>
    a().call({
      operationId: 'getCurrentUserContext',
      method: 'GET',
      path: '/api/v1/me',
      principal,
    });
  const queue = (principal: Principal) =>
    a().call({
      operationId: 'listHumanReviewQueue',
      method: 'GET',
      path: `${M}/diagnostic-reviews`,
      principal,
    });
  const held = (principal: Principal | undefined) =>
    a().call({
      operationId: 'listHeldCases',
      method: 'GET',
      path: `${M}/diagnostics/held`,
      ...(principal === undefined ? {} : { principal }),
    });
  const evidence = (caseId: string, principal: Principal) =>
    a().call({
      operationId: 'getDiagnosticEvidence',
      method: 'GET',
      path: `${M}/diagnostics/${caseId}/evidence`,
      principal,
    });
  const post = (
    operationId: string,
    path: string,
    principal: Principal,
    body: Record<string, unknown>,
    key?: string,
  ) =>
    a().call({
      operationId,
      method: 'POST',
      path,
      principal,
      body,
      ...(key === undefined ? {} : { key }),
    });
  const route = (caseId: string, principal: Principal, expected_version: number) =>
    post('routeHeldCaseToReview', `${M}/diagnostics/${caseId}/route-to-review`, principal, {
      expected_version,
    });
  const start = (reviewId: string, principal: Principal, expected_version: number) =>
    post('startHumanReview', `${M}/diagnostic-reviews/${reviewId}/start`, principal, {
      expected_version,
    });
  const complete = (reviewId: string, principal: Principal, body: Record<string, unknown>) =>
    post('completeHumanReview', `${M}/diagnostic-reviews/${reviewId}/complete`, principal, body);
  const close = (
    reviewId: string,
    principal: Principal,
    body: Record<string, unknown>,
    key?: string,
  ) =>
    post(
      'closeWithSafetyGuidance',
      `${M}/diagnostic-reviews/${reviewId}/close-with-safety-guidance`,
      principal,
      body,
      key,
    );
  const conclude = (
    reviewId: string,
    principal: Principal,
    body: Record<string, unknown>,
    key?: string,
  ) =>
    post(
      'concludeHeldCaseWithResult',
      `${M}/diagnostic-reviews/${reviewId}/conclude-with-result`,
      principal,
      body,
      key,
    );

  interface Entry {
    review_id: string;
    diagnostic_case_id: string;
    status: string;
    case_version: number;
    hold_reasons: string[];
    usable_media_count: number;
    uploads_in_progress_count: number;
    reviewer_user_id: string | null;
    safety_escalation_recorded: boolean;
    evidence_returns_used: number;
  }
  const entryOf = async (reviewId: string): Promise<Entry> => {
    const read = await queue(who('reviewer'));
    expect(read.status).toBe(200);
    const found = (read.data.reviews as Entry[]).find((r) => r.review_id === reviewId);
    if (found === undefined) throw new Error('the review is not in the queue');
    return found;
  };
  const caseStatus = async (caseId: string): Promise<string | undefined> =>
    (
      await a().admin.rows<{ status: string }>(
        'SELECT status FROM diagnosis.diagnostic_cases WHERE id = $1',
        [caseId],
      )
    )[0]?.status;

  /** A held case found in the held list, routed at the listed version and started: the screens' first three steps. */
  async function heldAndStarted(
    policy: Parameters<typeof mediaProcessingCase>[2],
    options: { media: boolean } = { media: true },
  ) {
    const created = await mediaProcessingCase(a(), f(), policy);
    if (options.media) await addProcessedMedia(a(), created.caseId);
    const listed = await held(who('reviewer'));
    const row = (listed.data.cases as { diagnostic_case_id: string; version: number }[]).find(
      (x) => x.diagnostic_case_id === created.caseId,
    );
    expect(row?.version).toBe(created.version);
    const routed = await route(created.caseId, who('reviewer'), Number(row?.version));
    expect([routed.status, routed.data.status]).toEqual([200, 'REVIEW_REQUIRED']);
    const reviewId = String(routed.data.review_id);
    // the screen reads the queue, then starts at the case version the entry carried
    const before = await entryOf(reviewId);
    expect(before).toMatchObject({ status: 'REQUESTED', reviewer_user_id: null });
    const started = await start(reviewId, who('reviewer'), before.case_version);
    expect([started.status, started.data.status]).toEqual([200, 'IN_PROGRESS']);
    return { caseId: created.caseId, reviewId, before, entry: await entryOf(reviewId) };
  }

  test('only a reviewer reads or acts: every operation the screens call refuses everyone else, and /me names the reviewer the queue will name', async () => {
    const created = await heldAndStarted(UNRESOLVED_POLICY());
    const body = { expected_version: created.entry.case_version };
    for (const kind of ['owner', 'member', 'stranger', 'staff'] as const) {
      const p = who(kind);
      const calls = {
        queue: await queue(p),
        held: await held(p),
        evidence: await evidence(created.caseId, p),
        route: await route(created.caseId, p, 1),
        start: await start(created.reviewId, p, created.entry.case_version),
        complete: await complete(created.reviewId, p, {
          ...body,
          outcome: 'MORE_EVIDENCE_REQUIRED',
        }),
        close: await close(created.reviewId, p, {
          ...body,
          guidance_id: 'TEST_GUIDANCE',
          guidance_version: 1,
        }),
        conclude: await conclude(created.reviewId, p, {
          ...body,
          recommendation_code: 'TEST_CODE',
        }),
      };
      for (const [name, result] of Object.entries(calls)) {
        expect([result.status, result.code], `${kind} ${name}`).toEqual([403, 'AUTH_FORBIDDEN']);
      }
    }
    expect((await held(undefined)).status).toBe(401);
    // the entry permission the gate checks and the user id "mine" is compared with
    const context = await me(who('reviewer'));
    expect(context.status).toBe(200);
    expect(context.data.permissions).toEqual(
      expect.arrayContaining([
        'diagnostic.review.read',
        'diagnostic.review.complete',
        'diagnostic.evidence.read',
      ]),
    );
    expect(context.data.user_id).toBe(reviewerId());
    expect(created.entry.reviewer_user_id).toBe(context.data.user_id);
    // the household's owner is not admitted to the Operations application
    expect((await me(who('owner'))).data.permissions).not.toContain('diagnostic.review.read');
  });

  test('a case held for a person: the entry the offering reads, the evidence, the refusals the screens show, then the written result', async () => {
    const c = await heldAndStarted(UNRESOLVED_POLICY());
    expect(c.entry).toMatchObject({
      hold_reasons: ['NO_ACTIVE_SAFETY_POLICY'],
      usable_media_count: 1,
      uploads_in_progress_count: 0,
      safety_escalation_recorded: false,
      evidence_returns_used: 0,
      reviewer_user_id: reviewerId(),
    });
    const reviewer = who('reviewer');

    // evidence: read on request, audited per read, a link per verified item
    const first = await evidence(c.caseId, reviewer);
    expect(first.status).toBe(200);
    const assets = first.data.assets as {
      asset_id: string;
      content_type: string;
      read_url: string;
      expires_at: string;
    }[];
    expect(assets).toHaveLength(1);
    expect(Object.keys(assets[0] ?? {}).sort()).toEqual([
      'asset_id',
      'content_type',
      'expires_at',
      'read_url',
    ]);
    await evidence(c.caseId, reviewer);
    const audits = await a().admin.rows<{ n: string }>(
      "SELECT count(*) AS n FROM platform.audit_events WHERE action = 'diagnostic-evidence.read' AND resource_id = $1",
      [c.caseId],
    );
    expect(Number(audits[0]?.n)).toBe(2);

    // another administrator is not the named reviewer (the screen shows that review read only)
    const second = await activeUser(a());
    await assignReviewer(a(), second.userId);
    const conclusion = { expected_version: c.entry.case_version, recommendation_code: 'TEST_CODE' };
    const impostor = await conclude(c.reviewId, second.principal, conclusion);
    expect([impostor.status, impostor.code]).toEqual([403, 'DIAGNOSIS_ACTOR_NOT_PERMITTED']);
    const impostorClose = await close(c.reviewId, second.principal, {
      expected_version: c.entry.case_version,
      guidance_id: 'TEST_GUIDANCE',
      guidance_version: 1,
    });
    expect([impostorClose.status, impostorClose.code]).toEqual([
      403,
      'DIAGNOSIS_ACTOR_NOT_PERMITTED',
    ]);

    // the refusals the result form shows; each writes nothing
    const before = await caseStatus(c.caseId);
    const refusals: [Record<string, unknown>, string][] = [
      [{ recommendation_code: 'PRICE_450' }, 'DIAGNOSIS_ESTIMATE_FIGURE_REFUSED'],
      [{ scope_content: { summary: 'about $200' } }, 'DIAGNOSIS_ESTIMATE_FIGURE_REFUSED'],
      [{ recommendation_code: 'DIY_RESOLVED' }, 'DIAGNOSIS_DIY_OUTCOME_REFUSED'],
      [{ scope_content: { summary: 'do it yourself' } }, 'DIAGNOSIS_DIY_OUTCOME_REFUSED'],
      [{ expected_version: 999 }, 'VERSION_CONFLICT'],
      [{ recommendation_code: 'lower case' }, 'DIAGNOSIS_REQUEST_INVALID'],
    ];
    for (const [change, code] of refusals) {
      const refused = await conclude(c.reviewId, reviewer, { ...conclusion, ...change });
      expect(refused.code, JSON.stringify(change)).toBe(code);
    }
    expect(await caseStatus(c.caseId)).toBe(before);
    expect((await entryOf(c.reviewId)).status).toBe('IN_PROGRESS');
    // the household still has no result
    const early = await a().call({
      operationId: 'getPreliminaryResult',
      method: 'GET',
      path: `/api/v1/diagnostics/${c.caseId}/result`,
      principal: who('owner'),
    });
    expect([early.status, early.code]).toEqual([409, 'DIAGNOSIS_RESULT_NOT_READY']);

    // the written result, with the screen's body (scope under `summary`, a private note), and its replay
    const body = {
      ...conclusion,
      scope_content: { summary: 'inspect the blower' },
      notes: 'private',
    };
    const key = randomUUID();
    const done = await conclude(c.reviewId, reviewer, body, key);
    expect([done.status, done.data.status]).toEqual([200, 'CUSTOMER_DECISION']);
    const replay = await conclude(c.reviewId, reviewer, body, key);
    expect([replay.status, replay.data.version]).toEqual([200, done.data.version]);
    const reused = await conclude(
      c.reviewId,
      reviewer,
      { ...body, recommendation_code: 'OTHER_CODE' },
      key,
    );
    expect([reused.status, reused.code]).toEqual([409, 'IDEMPOTENCY_KEY_REUSED']);
    // the review has left the queue, and the evidence is no longer readable for it
    expect((await queue(reviewer)).data.reviews as Entry[]).not.toContainEqual(
      expect.objectContaining({ review_id: c.reviewId }),
    );
    const late = await evidence(c.caseId, reviewer);
    expect([late.status, late.code]).toEqual([409, 'DIAGNOSIS_CASE_NOT_UNDER_REVIEW']);
    const read = await a().call({
      operationId: 'getPreliminaryResult',
      method: 'GET',
      path: `/api/v1/diagnostics/${c.caseId}/result`,
      principal: who('owner'),
    });
    expect(read.data).toMatchObject({
      label: 'PRELIMINARY',
      recommendations: [{ recommendation_code: 'TEST_CODE', source_type: 'HUMAN_REVIEWED' }],
    });
    expect(JSON.stringify(read.data)).not.toContain('private');
  });

  test('the floor: without a usable upload the result is refused with its stable reason, and the case can go back for more evidence once (the governed limit)', async () => {
    const c = await heldAndStarted(UNRESOLVED_POLICY(), { media: false });
    const reviewer = who('reviewer');
    expect(c.entry).toMatchObject({ usable_media_count: 0, uploads_in_progress_count: 0 });
    const body = { expected_version: c.entry.case_version, recommendation_code: 'TEST_CODE' };
    const none = await conclude(c.reviewId, reviewer, body);
    expect([none.status, none.code]).toEqual([422, 'DIAGNOSIS_RESULT_EVIDENCE_INSUFFICIENT']);
    expect((none.body.error as { details?: unknown }).details).toEqual({
      reason: 'NO_USABLE_MEDIA',
    });
    // an upload still arriving, beside a usable one
    await addProcessedMedia(a(), c.caseId);
    const arriving = randomUUID();
    await a().admin.rows(
      `INSERT INTO diagnosis.media_assets
         (id, owner_entity_id, bucket, object_key, content_type, size_bytes, retention_policy,
          uploaded_by, uploaded_at, processing_status)
       VALUES ($1, $2, 'test-bucket', $3, 'video/mp4', 500, 'DIAGNOSTIC_RAW_MEDIA', $4, now(), 'PENDING_UPLOAD')
       RETURNING id`,
      [arriving, c.caseId, `diagnostics/${c.caseId}/original/${arriving}`, randomUUID()],
    );
    const entry = await entryOf(c.reviewId);
    expect(entry).toMatchObject({ usable_media_count: 1, uploads_in_progress_count: 1 });
    const wait = await conclude(c.reviewId, reviewer, {
      ...body,
      expected_version: entry.case_version,
    });
    expect(wait.code).toBe('DIAGNOSIS_RESULT_EVIDENCE_INSUFFICIENT');
    expect((wait.body.error as { details?: unknown }).details).toEqual({
      reason: 'UPLOAD_IN_PROGRESS',
    });
    // send back for more evidence: the screen's body (the outcome, no notes when none were typed)
    const back = await complete(c.reviewId, reviewer, {
      expected_version: entry.case_version,
      outcome: 'MORE_EVIDENCE_REQUIRED',
    });
    expect([back.status, back.data.status]).toEqual([200, 'COMPLETED']);
    expect(await caseStatus(c.caseId)).toBe('DRAFT');
  });

  test('the real return limit: a case sent back once (the governed limit here is one) is counted in the queue entry and refused a second return', async () => {
    const reviewer = who('reviewer');
    const first = await heldAndStarted(UNRESOLVED_POLICY());
    expect(first.entry.evidence_returns_used).toBe(0);
    const back = await complete(first.reviewId, reviewer, {
      expected_version: first.entry.case_version,
      outcome: 'MORE_EVIDENCE_REQUIRED',
    });
    expect([back.status, back.data.status]).toEqual([200, 'COMPLETED']);
    // the household sends it again: submitted, media processing, held, routed, started
    const draft = await a().admin.rows<{ version: number }>(
      'SELECT version FROM diagnosis.diagnostic_cases WHERE id = $1',
      [first.caseId],
    );
    a().diagnosis.safety.script(UNRESOLVED_POLICY());
    const submitted = await a().call({
      operationId: 'submitDiagnosticCase',
      method: 'POST',
      path: `/api/v1/diagnostics/${first.caseId}/submit`,
      principal: who('owner'),
      body: { expected_version: draft[0]?.version },
    });
    expect(submitted.status).toBe(202);
    const media = await asWorker(a(), (tx) =>
      a().diagnosis.application.commands.startMediaProcessing(tx, {
        actor: WORKER_ACTOR,
        operationId: randomUUID(),
        caseId: first.caseId,
        expectedVersion: Number(submitted.data.version),
      }),
    );
    const listed = await held(who('reviewer'));
    const row = (listed.data.cases as { diagnostic_case_id: string; version: number }[]).find(
      (x) => x.diagnostic_case_id === first.caseId,
    );
    expect(row?.version).toBe(media.data.version);
    const routed = await route(first.caseId, reviewer, Number(row?.version));
    expect(routed.status).toBe(200);
    const reviewId = String(routed.data.review_id);
    const waiting = await entryOf(reviewId);
    expect(waiting.evidence_returns_used).toBe(1);
    expect((await start(reviewId, reviewer, waiting.case_version)).status).toBe(200);
    const entry = await entryOf(reviewId);
    expect(entry.evidence_returns_used).toBe(1);
    // the screen cannot know the limit; the server refuses the second return, and nothing changes
    const second = await complete(reviewId, reviewer, {
      expected_version: entry.case_version,
      outcome: 'MORE_EVIDENCE_REQUIRED',
    });
    expect([second.status, second.code]).toEqual([422, 'DIAGNOSIS_REVIEW_OUTCOME_UNROUTABLE']);
    expect((await entryOf(reviewId)).status).toBe('IN_PROGRESS');
    expect(await caseStatus(first.caseId)).toBe('REVIEWING');
    // nothing usable beside it? the media is still there, so a written result is allowed instead
    expect(entry).toMatchObject({ usable_media_count: 1 });
  });

  test('routing a case whose check allowed is refused with its own code, and writes nothing', async () => {
    const created = await mediaProcessingCase(a(), f(), ALLOW_CHECK);
    const refused = await route(created.caseId, who('reviewer'), created.version);
    expect([refused.status, refused.code]).toEqual([409, 'DIAGNOSIS_CASE_NOT_HELD']);
    expect(await caseStatus(created.caseId)).toBe('MEDIA_PROCESSING');
  });

  test('the not-approved code and scope refusals are not reachable here: this composition is the internal alpha (release false); they are proved in the domain (R-16) and the browser stub', async () => {
    const c = await heldAndStarted(UNRESOLVED_POLICY());
    // in the alpha any code of the right shape is accepted: the refusal does not exist to send
    const accepted = await conclude(c.reviewId, who('reviewer'), {
      expected_version: c.entry.case_version,
      recommendation_code: 'NOT_ON_ANY_LIST',
    });
    expect([accepted.status, accepted.data.status]).toEqual([200, 'CUSTOMER_DECISION']);
  });

  test('a refused case ends only in a safety close: the entry says so, every other ending is refused, the close takes a reference and no text', async () => {
    const c = await heldAndStarted(DENY_CHECK);
    const reviewer = who('reviewer');
    expect(c.entry).toMatchObject({
      hold_reasons: ['SAFETY_CHECK_REFUSED'],
      safety_escalation_recorded: false,
      reviewer_user_id: reviewerId(),
    });
    const v = { expected_version: c.entry.case_version };
    for (const [name, result] of Object.entries({
      conclude: await conclude(c.reviewId, reviewer, { ...v, recommendation_code: 'TEST_CODE' }),
      sendBack: await complete(c.reviewId, reviewer, { ...v, outcome: 'MORE_EVIDENCE_REQUIRED' }),
      resultReady: await complete(c.reviewId, reviewer, { ...v, outcome: 'RESULT_READY' }),
    })) {
      expect([result.status, result.code], name).toEqual([422, 'DIAGNOSIS_CASE_HELD']);
    }
    expect(await caseStatus(c.caseId)).toBe('REVIEWING');
    // the unapproved reference is refused and closes nothing
    const unapproved = await close(c.reviewId, reviewer, {
      ...v,
      guidance_id: 'NOT_APPROVED',
      guidance_version: 1,
    });
    expect([unapproved.status, unapproved.code]).toEqual([
      422,
      'DIAGNOSIS_SAFETY_GUIDANCE_NOT_APPROVED',
    ]);
    // a body with text is not the contract's shape
    const withText = await close(c.reviewId, reviewer, {
      ...v,
      guidance_id: 'TEST_GUIDANCE',
      guidance_version: 1,
      text: 'words',
    });
    expect(withText.code).toBe('DIAGNOSIS_REQUEST_INVALID');
    expect(await caseStatus(c.caseId)).toBe('REVIEWING');
    const closed = await close(c.reviewId, reviewer, {
      ...v,
      guidance_id: 'TEST_GUIDANCE',
      guidance_version: 1,
    });
    expect([closed.status, closed.data.status]).toEqual([200, 'CLOSED']);
    const read = await a().call({
      operationId: 'getPreliminaryResult',
      method: 'GET',
      path: `/api/v1/diagnostics/${c.caseId}/result`,
      principal: who('owner'),
    });
    expect(read.code).toBe('DIAGNOSIS_RESULT_NOT_READY');
  });

  test('an escalated case: the entry flags it, a result and a send-back are refused, and the safety close ends it', async () => {
    const esc = await escalatedCase(a(), f());
    const reviewer = who('reviewer');
    const listed = await entryOf(esc.reviewId);
    expect(listed).toMatchObject({
      status: 'REQUESTED',
      safety_escalation_recorded: true,
      reviewer_user_id: null,
    });
    const started = await start(esc.reviewId, reviewer, listed.case_version);
    expect(started.status).toBe(200);
    const entry = await entryOf(esc.reviewId);
    expect(entry).toMatchObject({
      safety_escalation_recorded: true,
      reviewer_user_id: reviewerId(),
    });
    const v = { expected_version: entry.case_version };
    const result = await complete(esc.reviewId, reviewer, { ...v, outcome: 'RESULT_READY' });
    const back = await complete(esc.reviewId, reviewer, {
      ...v,
      outcome: 'MORE_EVIDENCE_REQUIRED',
    });
    const written = await conclude(esc.reviewId, reviewer, {
      ...v,
      recommendation_code: 'TEST_CODE',
    });
    for (const [name, r] of Object.entries({ result, back, written })) {
      expect([r.status, r.code], name).toEqual([422, 'DIAGNOSIS_SAFETY_ESCALATION_ACTIVE']);
    }
    const closed = await close(esc.reviewId, reviewer, {
      ...v,
      guidance_id: 'TEST_GUIDANCE',
      guidance_version: 1,
    });
    expect([closed.status, closed.data.status]).toEqual([200, 'CLOSED']);
  });

  test('an ordinary review (the check allowed, the AI asked for a person) is completed as result ready; the safety close is refused it', async () => {
    const held = await mediaProcessingCase(a(), f(), ALLOW_CHECK);
    const versions = await registerVersions(a());
    const analyzing = await asWorker(a(), (tx) =>
      a().diagnosis.application.commands.startAnalysis(tx, {
        actor: WORKER_ACTOR,
        operationId: randomUUID(),
        caseId: held.caseId,
        expectedVersion: held.version,
      }),
    );
    const recorded = await asWorker(a(), (tx) =>
      a().diagnosis.application.commands.requestHumanReview(tx, {
        actor: WORKER_ACTOR,
        operationId: randomUUID(),
        caseId: held.caseId,
        expectedVersion: analyzing.data.version,
        analysis: {
          kind: 'output',
          output: {
            outcome: 'HUMAN_REVIEW_REQUIRED',
            providerKey: versions.providerKey,
            modelVersionId: versions.modelVersionId,
            promptVersionId: versions.promptVersionId,
            ruleVersionId: versions.ruleVersionId,
            inputReferences: [{ kind: 'intake_answer', id: randomUUID() }],
            propertyContextVersion: 99,
          },
        },
      }),
    );
    const reviewId = String(recorded.data.review_id);
    const reviewer = who('reviewer');
    const waiting = await entryOf(reviewId);
    expect(waiting).toMatchObject({
      status: 'REQUESTED',
      hold_reasons: [],
      safety_escalation_recorded: false,
      evidence_returns_used: 0,
    });
    expect((await start(reviewId, reviewer, waiting.case_version)).status).toBe(200);
    const entry = await entryOf(reviewId);
    const v = { expected_version: entry.case_version };
    // not a safety case: the close the screen does not offer is refused
    const notSafety = await close(reviewId, reviewer, {
      ...v,
      guidance_id: 'TEST_GUIDANCE',
      guidance_version: 1,
    });
    expect([notSafety.status, notSafety.code]).toEqual([422, 'DIAGNOSIS_NOT_SAFETY_CASE']);
    // an outcome the state machine cannot route is refused
    const unroutable = await complete(reviewId, reviewer, { ...v, outcome: 'UNSUPPORTED' });
    expect([unroutable.status, unroutable.code]).toEqual([
      422,
      'DIAGNOSIS_REVIEW_OUTCOME_UNROUTABLE',
    ]);
    // a written result is for a case held for a person only
    const written = await conclude(reviewId, reviewer, { ...v, recommendation_code: 'TEST_CODE' });
    expect([written.status, written.code]).toEqual([422, 'DIAGNOSIS_NOT_HELD_FOR_PERSON']);
    // the screen's two actions
    const done = await complete(reviewId, reviewer, { ...v, outcome: 'RESULT_READY' });
    expect([done.status, done.data.status]).toEqual([200, 'COMPLETED']);
    expect(await caseStatus(held.caseId)).toBe('PRELIMINARY_RESULT_READY');
  });

  test('current behaviour pinned (plan M-10, H-13e): completeHumanReview does not check the named reviewer, so another administrator can complete an ordinary review', async () => {
    const held = await mediaProcessingCase(a(), f(), ALLOW_CHECK);
    const versions = await registerVersions(a());
    const analyzing = await asWorker(a(), (tx) =>
      a().diagnosis.application.commands.startAnalysis(tx, {
        actor: WORKER_ACTOR,
        operationId: randomUUID(),
        caseId: held.caseId,
        expectedVersion: held.version,
      }),
    );
    const recorded = await asWorker(a(), (tx) =>
      a().diagnosis.application.commands.requestHumanReview(tx, {
        actor: WORKER_ACTOR,
        operationId: randomUUID(),
        caseId: held.caseId,
        expectedVersion: analyzing.data.version,
        analysis: {
          kind: 'output',
          output: {
            outcome: 'HUMAN_REVIEW_REQUIRED',
            providerKey: versions.providerKey,
            modelVersionId: versions.modelVersionId,
            promptVersionId: versions.promptVersionId,
            ruleVersionId: versions.ruleVersionId,
            inputReferences: [{ kind: 'intake_answer', id: randomUUID() }],
            propertyContextVersion: 99,
          },
        },
      }),
    );
    const reviewId = String(recorded.data.review_id);
    const named = who('reviewer');
    const waiting = await entryOf(reviewId);
    expect((await start(reviewId, named, waiting.case_version)).status).toBe(200);
    const entry = await entryOf(reviewId);
    expect(entry.reviewer_user_id).toBe(reviewerId());
    const other = await activeUser(a());
    await assignReviewer(a(), other.userId);
    // the screens show this review read only to the second administrator; the server, today, allows it
    const done = await complete(reviewId, other.principal, {
      expected_version: entry.case_version,
      outcome: 'RESULT_READY',
    });
    expect([done.status, done.data.status]).toEqual([200, 'COMPLETED']);
    // while the two commands that name the reviewer do refuse (pinned in the held-case test above)
  });

  test('KNOWN GAP (plan M-8, H-13f, OD-OPSW-005-03): the safety close of a case held for a person is available, and today it gives the household the safety-stop notice and records a safety escalation', async () => {
    const reviewer = who('reviewer');
    const heldCase = await heldAndStarted(UNRESOLVED_POLICY(), { media: false });
    const guidance = { guidance_id: 'TEST_GUIDANCE', guidance_version: 1 };
    const closed = await close(heldCase.reviewId, reviewer, {
      expected_version: heldCase.entry.case_version,
      ...guidance,
    });
    // available: A-20, A-27, runbook step 5; `safetyCheckRefused` is true for any check that did not
    // allow a result, a `review` outcome included
    expect([closed.status, closed.data.status]).toEqual([200, 'CLOSED']);
    const statusOf = (caseId: string) =>
      a().call({
        operationId: 'getAnalysisStatus',
        method: 'GET',
        path: `/api/v1/diagnostics/${caseId}/analysis-status`,
        principal: who('owner'),
      });
    const noticeOfHeld = await statusOf(heldCase.caseId);
    // what the household reads: the stop, with the notice of a deny, although no deny is stored
    expect(noticeOfHeld.data).toMatchObject({ step: 'STOPPED', status: 'CLOSED' });
    const stored = await a().admin.rows<{ outcome: string }>(
      'SELECT outcome FROM diagnosis.safety_checks WHERE diagnostic_case_id = $1 ORDER BY evaluated_at DESC LIMIT 1',
      [heldCase.caseId],
    );
    expect(stored[0]?.outcome).toBe('review');
    // what is recorded: the review ends with the outcome SAFETY_ESCALATION, and the event is published
    const reviews = await a().admin.rows<{ outcome: string }>(
      'SELECT outcome FROM diagnosis.human_reviews WHERE id = $1',
      [heldCase.reviewId],
    );
    expect(reviews[0]?.outcome).toBe('SAFETY_ESCALATION');
    const events = await a().admin.rows<{ event_type: string }>(
      'SELECT event_type FROM platform.outbox_events WHERE aggregate_id = $1',
      [heldCase.caseId],
    );
    expect(events.map((e) => e.event_type)).toContain(
      'fixora.diagnosis_ai.diagnostic_case_safety_closed',
    );
    // the same notice a truly refused case gets: the household cannot tell the two apart
    const refusedCase = await heldAndStarted(DENY_CHECK);
    expect(
      (
        await close(refusedCase.reviewId, reviewer, {
          expected_version: refusedCase.entry.case_version,
          ...guidance,
        })
      ).status,
    ).toBe(200);
    expect((await statusOf(refusedCase.caseId)).data.safety_notice).toBe(
      noticeOfHeld.data.safety_notice,
    );
  });

  test('a stale case version is a conflict that carries the current version, and writes nothing', async () => {
    const c = await heldAndStarted(UNRESOLVED_POLICY());
    const reviewer = who('reviewer');
    const stale = await conclude(c.reviewId, reviewer, {
      expected_version: c.entry.case_version - 1,
      recommendation_code: 'TEST_CODE',
    });
    expect([stale.status, stale.code]).toEqual([409, 'VERSION_CONFLICT']);
    expect(
      (stale.body.error as { details?: { current_version?: number } }).details?.current_version,
    ).toBe(c.entry.case_version);
    expect((await entryOf(c.reviewId)).status).toBe('IN_PROGRESS');
  });
});
