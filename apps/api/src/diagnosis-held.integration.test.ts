import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  DENY_CHECK,
  type DiagnosisActors,
  UNRESOLVED_POLICY,
  addProcessedMedia,
  assignReviewer,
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
 * FIX-DIAG-007 (amendments A-20 and A-22; founder decision of round 4, decision 2) over HTTP, the
 * real pipeline, PostgreSQL and the real `Authorizer`: a reviewer finds a held case and its
 * version, routes it, starts the review and concludes a case with no active policy with a result
 * they write; the household reads it labelled preliminary and without a figure. A real deny is still
 * only a safety close. Every refusal is followed by a check that nothing was written.
 */
const M = '/api/v1/manage';

describe('FIX-DIAG-007: held cases and the reviewer-written result over HTTP', () => {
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

  beforeAll(async () => {
    api = await startIdentityApi({});
    fixtures = await setUpDiagnosisActors(a());
  });
  afterAll(async () => {
    await api?.close();
  });

  const listHeld = (principal: Principal | undefined) =>
    a().call({
      operationId: 'listHeldCases',
      method: 'GET',
      path: `${M}/diagnostics/held`,
      ...(principal === undefined ? {} : { principal }),
    });
  const route = (caseId: string, principal: Principal, version: number) =>
    a().call({
      operationId: 'routeHeldCaseToReview',
      method: 'POST',
      path: `${M}/diagnostics/${caseId}/route-to-review`,
      principal,
      body: { expected_version: version },
    });
  const start = (reviewId: string, principal: Principal, version: number) =>
    a().call({
      operationId: 'startHumanReview',
      method: 'POST',
      path: `${M}/diagnostic-reviews/${reviewId}/start`,
      principal,
      body: { expected_version: version },
    });
  const conclude = (
    reviewId: string,
    principal: Principal,
    body: Record<string, unknown>,
    key?: string | null,
  ) =>
    a().call({
      operationId: 'concludeHeldCaseWithResult',
      method: 'POST',
      path: `${M}/diagnostic-reviews/${reviewId}/conclude-with-result`,
      principal,
      ...(key === undefined ? {} : { key }),
      body,
    });
  const result = (caseId: string, principal: Principal) =>
    a().call({
      operationId: 'getPreliminaryResult',
      method: 'GET',
      path: `/api/v1/diagnostics/${caseId}/result`,
      principal,
    });
  const caseRow = async (caseId: string) =>
    (
      await a().admin.rows<{ status: string; version: number }>(
        'SELECT status, version FROM diagnosis.diagnostic_cases WHERE id = $1',
        [caseId],
      )
    )[0];
  const rowsFor = async (caseId: string, reviewId: string) => ({
    case: await caseRow(caseId),
    recommendations: Number(
      (
        await a().admin.rows<{ n: string }>(
          'SELECT count(*)::text AS n FROM diagnosis.recommendations WHERE diagnostic_case_id = $1',
          [caseId],
        )
      )[0]?.n,
    ),
    checks: await a().admin.rows<{ id: string; outcome: string }>(
      'SELECT id, outcome FROM diagnosis.safety_checks WHERE diagnostic_case_id = $1 ORDER BY evaluated_at, id',
      [caseId],
    ),
    audits: Number(
      (
        await a().admin.rows<{ n: string }>(
          'SELECT count(*)::text AS n FROM platform.audit_events WHERE resource_id = ANY($1)',
          [[caseId, reviewId]],
        )
      )[0]?.n,
    ),
    events: Number(
      (
        await a().admin.rows<{ n: string }>(
          'SELECT count(*)::text AS n FROM platform.outbox_events WHERE aggregate_id = $1',
          [caseId],
        )
      )[0]?.n,
    ),
  });

  /** A held case found, routed and started over HTTP; the reviewer is the named reviewer. */
  async function startedReview(
    policy: Parameters<typeof mediaProcessingCase>[2],
    withMedia = true,
  ) {
    const held = await mediaProcessingCase(a(), f(), policy);
    // the floor of a written result (A-27): one verified, processed upload
    if (withMedia) await addProcessedMedia(a(), held.caseId);
    const reviewer = who('reviewer');
    const listed = await listHeld(reviewer);
    expect(listed.status).toBe(200);
    const found = (listed.data.cases as { diagnostic_case_id: string; version: number }[]).find(
      (x) => x.diagnostic_case_id === held.caseId,
    );
    // the version a reviewer reads from the list is the one the routing needs
    expect(found?.version).toBe(held.version);
    const routed = await route(held.caseId, reviewer, Number(found?.version));
    expect([routed.status, routed.data.status]).toEqual([200, 'REVIEW_REQUIRED']);
    const reviewId = String(routed.data.review_id);
    const started = await start(reviewId, reviewer, Number(routed.data.version));
    expect([started.status, started.data.status]).toEqual([200, 'IN_PROGRESS']);
    return { caseId: held.caseId, reviewId, version: Number(started.data.case_version) };
  }

  test('only a reviewer lists held cases; the list carries the case, its version and closed reasons, nothing else', async () => {
    const held = await mediaProcessingCase(a(), f(), UNRESOLVED_POLICY());
    for (const kind of ['owner', 'member', 'stranger', 'staff'] as const) {
      const denied = await listHeld(who(kind));
      expect([denied.status, denied.code], kind).toEqual([403, 'AUTH_FORBIDDEN']);
    }
    expect((await listHeld(undefined)).status).toBe(401);
    const listed = await listHeld(who('reviewer'));
    const entry = (listed.data.cases as Record<string, unknown>[]).find(
      (x) => x.diagnostic_case_id === held.caseId,
    );
    expect(entry).toMatchObject({
      version: held.version,
      status: 'MEDIA_PROCESSING',
      hold_reasons: ['NO_ACTIVE_SAFETY_POLICY'],
    });
    expect(Object.keys(entry ?? {}).sort()).toEqual([
      'diagnostic_case_id',
      'hold_reasons',
      'status',
      'updated_at',
      'uploads_in_progress_count',
      'usable_media_count',
      'version',
    ]);
  });

  test('a case with no active policy: found, routed, started and concluded by its named reviewer; the household reads a preliminary result a person wrote', async () => {
    const c = await startedReview(UNRESOLVED_POLICY());
    const reviewer = who('reviewer');
    const before = await rowsFor(c.caseId, c.reviewId);
    expect(before.checks).toHaveLength(1);
    const body = {
      expected_version: c.version,
      recommendation_code: 'TEST_INSPECT_BLOWER',
      scope_content: { summary: 'inspect the blower assembly' },
      notes: 'private reviewer note',
    };

    // the household cannot conclude its own case; another administrator is not the named reviewer
    const owner = await conclude(c.reviewId, who('owner'), body);
    expect([owner.status, owner.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    const second = await activeUser(a());
    await assignReviewer(a(), second.userId);
    const impostor = await conclude(c.reviewId, second.principal, body);
    expect([impostor.status, impostor.code]).toEqual([403, 'DIAGNOSIS_ACTOR_NOT_PERMITTED']);
    // a figure is refused, in the code and in the scope
    for (const bad of [
      { recommendation_code: 'REPLACE_PART_450' },
      { scope_content: { note: 'about $200' } },
      { scope_content: { total: 'low' } },
      // review B1: keys, other digits, plurals and informal amounts
      { scope_content: { $500: true } },
      { scope_content: { note: 'about $５００' } },
      { scope_content: { note: '٥٠٠ dollars' } },
      { scope_content: { note: 'several hundreds of dollars' } },
      { scope_content: { note: 'a few grand' } },
      { recommendation_code: 'PRICE_LOW' },
      { recommendation_code: 'FIVEHUNDRED_DOLLARS' },
    ]) {
      const refused = await conclude(c.reviewId, reviewer, { ...body, ...bad });
      expect([refused.status, refused.code], JSON.stringify(bad)).toEqual([
        422,
        'DIAGNOSIS_ESTIMATE_FIGURE_REFUSED',
      ]);
    }
    // review B2: a do-it-yourself outcome is refused, and says so
    for (const code of ['DIY_RESOLVED', 'DO_IT_YOURSELF']) {
      const diy = await conclude(c.reviewId, reviewer, { ...body, recommendation_code: code });
      expect([diy.status, diy.code], code).toEqual([422, 'DIAGNOSIS_DIY_OUTCOME_REFUSED']);
    }
    // a body outside the closed shape, and a missing key, are refused by the pipeline or the command
    expect((await conclude(c.reviewId, reviewer, { ...body, surprise: 1 })).code).toBe(
      'DIAGNOSIS_REQUEST_INVALID',
    );
    expect((await conclude(c.reviewId, reviewer, body, null)).code).toBe(
      'IDEMPOTENCY_KEY_REQUIRED',
    );
    expect((await conclude(c.reviewId, reviewer, { ...body, expected_version: 999 })).code).toBe(
      'VERSION_CONFLICT',
    );
    // none of those wrote anything, and the household still has no result
    expect(await rowsFor(c.caseId, c.reviewId)).toEqual({
      ...before,
      case: before.case,
    });
    const notYet = await result(c.caseId, who('owner'));
    expect([notYet.status, notYet.code]).toEqual([409, 'DIAGNOSIS_RESULT_NOT_READY']);

    // the ordinary completion cannot give a no-policy case a result: one way only
    const complete = await a().call({
      operationId: 'completeHumanReview',
      method: 'POST',
      path: `${M}/diagnostic-reviews/${c.reviewId}/complete`,
      principal: reviewer,
      body: { expected_version: c.version, outcome: 'RESULT_READY' },
    });
    expect([complete.status, complete.code]).toEqual([422, 'DIAGNOSIS_CASE_HELD']);

    const done = await conclude(c.reviewId, reviewer, body, 'conclude-key-1');
    expect([done.status, done.data.status]).toEqual([200, 'CUSTOMER_DECISION']);
    // the same key and body replays the stored answer: nothing is written twice
    const written = await rowsFor(c.caseId, c.reviewId);
    const replay = await conclude(c.reviewId, reviewer, body, 'conclude-key-1');
    expect([replay.status, replay.data.version]).toEqual([200, done.data.version]);
    expect(await rowsFor(c.caseId, c.reviewId)).toEqual(written);
    expect(written.recommendations).toBe(1);
    // no check was stored or changed
    expect(written.checks).toEqual(before.checks);

    // the household reads it: preliminary, written by a person, not confirmed, no figure
    const read = await result(c.caseId, who('owner'));
    expect(read.status).toBe(200);
    expect(read.data).toMatchObject({
      label: 'PRELIMINARY',
      technician_confirmed: false,
      status: 'CUSTOMER_DECISION',
      recommendations: [
        { recommendation_code: 'TEST_INSPECT_BLOWER', source_type: 'HUMAN_REVIEWED' },
      ],
      scope: { content: { summary: 'inspect the blower assembly' } },
    });
    expect(JSON.stringify(read.data)).not.toMatch(/\$|price|estimate/i);
    // a person of another household does not
    expect((await result(c.caseId, who('stranger'))).status).toBe(404);
    // the note never leaves the review
    expect(JSON.stringify(read.body)).not.toContain('private reviewer note');

    // one audit row, identifiers only; the events carry no code, scope or note
    const audits = await a().admin.rows<{ action: string; after_summary: unknown }>(
      "SELECT action, after_summary FROM platform.audit_events WHERE resource_id = $1 AND action = 'diagnostic-review.conclude-with-result'",
      [c.reviewId],
    );
    expect(audits).toHaveLength(1);
    expect(JSON.stringify(audits)).not.toMatch(/TEST_INSPECT_BLOWER|blower|private reviewer note/);
    const events = await a().admin.rows<{ event_type: string; payload_json: unknown }>(
      'SELECT event_type, payload_json FROM platform.outbox_events WHERE aggregate_id = $1',
      [c.caseId],
    );
    expect(events.map((e) => e.event_type.replace('fixora.diagnosis_ai.', ''))).toEqual(
      expect.arrayContaining([
        'human_review_requested',
        'human_review_completed',
        'diagnostic_result_ready',
        'preliminary_scope_created',
      ]),
    );
    expect(JSON.stringify(events)).not.toMatch(/TEST_INSPECT_BLOWER|blower|private reviewer note/);
  });

  test('a real deny stays refused: it cannot be concluded with a result, and ends only in a safety close', async () => {
    const c = await startedReview(DENY_CHECK);
    const reviewer = who('reviewer');
    const before = await rowsFor(c.caseId, c.reviewId);
    const refused = await conclude(c.reviewId, reviewer, {
      expected_version: c.version,
      recommendation_code: 'TEST_INSPECT_BLOWER',
    });
    expect([refused.status, refused.code]).toEqual([422, 'DIAGNOSIS_CASE_HELD']);
    expect(await rowsFor(c.caseId, c.reviewId)).toEqual(before);
    expect((await result(c.caseId, who('owner'))).code).toBe('DIAGNOSIS_RESULT_NOT_READY');
    // the safety close is still the way out
    const closed = await a().call({
      operationId: 'closeWithSafetyGuidance',
      method: 'POST',
      path: `${M}/diagnostic-reviews/${c.reviewId}/close-with-safety-guidance`,
      principal: reviewer,
      body: { expected_version: c.version, guidance_id: 'TEST_GUIDANCE', guidance_version: 1 },
    });
    expect([closed.status, closed.data.status]).toEqual([200, 'CLOSED']);
  });

  test('a case whose check allowed is not held for a person: the route answers its own refusal and writes nothing', async () => {
    const held = await mediaProcessingCase(a(), f());
    const reviewer = who('reviewer');
    expect((await route(held.caseId, reviewer, held.version)).code).toBe('DIAGNOSIS_CASE_NOT_HELD');
    const listed = await listHeld(reviewer);
    expect(
      (listed.data.cases as { diagnostic_case_id: string }[]).some(
        (x) => x.diagnostic_case_id === held.caseId,
      ),
    ).toBe(false);
  });

  test('round 5 over HTTP: a policy review is concluded like no policy; no media is refused with a stable code; a held case goes back for more evidence; a deny does not', async () => {
    const reviewer = who('reviewer');
    const body = { recommendation_code: 'TEST_INSPECT_BLOWER' };
    // A-25: a policy that asks for review (named, outcome review) is held for a person
    const policyReview = {
      policyName: 'diagnosis.safety-check',
      policyVersion: 'v3',
      outcome: 'review',
      reasonCodes: ['HUMAN_REVIEW_REQUIRED_BY_VERSION'],
    } as const;
    const pr = await startedReview(policyReview);
    const listedReason = await listHeld(reviewer);
    expect(listedReason.status).toBe(200);
    const done = await conclude(pr.reviewId, reviewer, { expected_version: pr.version, ...body });
    expect([done.status, done.data.status]).toEqual([200, 'CUSTOMER_DECISION']);

    // A-27: nothing usable is refused with the stable code and reason, and nothing is written
    const bare = await startedReview(UNRESOLVED_POLICY(), false);
    const before = await rowsFor(bare.caseId, bare.reviewId);
    const refused = await conclude(bare.reviewId, reviewer, {
      expected_version: bare.version,
      ...body,
    });
    expect([refused.status, refused.code]).toEqual([422, 'DIAGNOSIS_RESULT_EVIDENCE_INSUFFICIENT']);
    expect((refused.body.error as { details?: unknown }).details).toEqual({
      reason: 'NO_USABLE_MEDIA',
    });
    expect(await rowsFor(bare.caseId, bare.reviewId)).toEqual(before);
    // the review queue shows the reviewer why and what evidence there is
    const queue = await a().call({
      operationId: 'listHumanReviewQueue',
      method: 'GET',
      path: `${M}/diagnostic-reviews`,
      principal: reviewer,
    });
    const entry = (queue.data.reviews as Record<string, unknown>[]).find(
      (x) => x.review_id === bare.reviewId,
    );
    expect(entry).toMatchObject({
      hold_reasons: ['NO_ACTIVE_SAFETY_POLICY'],
      usable_media_count: 0,
      uploads_in_progress_count: 0,
    });

    // A-26: it goes back for more evidence (the governed return limit allows one)
    const back = await a().call({
      operationId: 'completeHumanReview',
      method: 'POST',
      path: `${M}/diagnostic-reviews/${bare.reviewId}/complete`,
      principal: reviewer,
      body: { expected_version: bare.version, outcome: 'MORE_EVIDENCE_REQUIRED' },
    });
    expect([back.status, back.data.status]).toEqual([200, 'COMPLETED']);
    expect((await caseRow(bare.caseId))?.status).toBe('DRAFT');
    expect((await rowsFor(bare.caseId, bare.reviewId)).checks).toEqual(before.checks);

    // a real deny cannot go back, and is not concluded
    const denied = await startedReview(DENY_CHECK);
    const goBack = await a().call({
      operationId: 'completeHumanReview',
      method: 'POST',
      path: `${M}/diagnostic-reviews/${denied.reviewId}/complete`,
      principal: reviewer,
      body: { expected_version: denied.version, outcome: 'MORE_EVIDENCE_REQUIRED' },
    });
    expect([goBack.status, goBack.code]).toEqual([422, 'DIAGNOSIS_CASE_HELD']);
    expect((await caseRow(denied.caseId))?.status).toBe('REVIEWING');
  });
});
