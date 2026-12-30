import { randomUUID } from 'node:crypto';

import { systemActorId } from '@fixora/platform-events';
import { createLogger } from '@fixora/platform-observability';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  ALLOW_CHECK,
  DENY_CHECK,
  type DiagnosisActors,
  WORKER_ACTOR,
  UNRESOLVED_POLICY,
  asWorker,
  assignReviewer,
  confirmSafetyStatements,
  escalatedCase,
  mediaProcessingCase,
  registerVersions,
  setUpDiagnosisActors,
} from './test-support/diagnosis-actors.js';
import {
  activeUser,
  type IdentityApi,
  type Principal,
  requestLines,
  startIdentityApi,
} from './test-support/identity-api.js';

/**
 * FIX-DIAG-005, scope addition and audit completeness, over HTTP, the real pipeline, PostgreSQL and
 * the real `Authorizer`. The founder's three decisions of 2026-11-05 are proved here end to end:
 * (1) a named human reviewer closes a safety-escalated case with approved guidance and the close is
 * audited, by a person, never by a system actor; (2) a reviewer may take a case the safety check
 * refused and close it, but cannot clear the refusal or send it to AI analysis; (3) no
 * do-it-yourself outcome exists. The guidance reference is a test reference; no wording exists.
 */
const M = '/api/v1/manage';
const GUIDANCE = { guidance_id: 'TEST_GUIDANCE', guidance_version: 1 };

describe('FIX-DIAG-005: the safety close and the held case over HTTP', () => {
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
  const who = (kind: 'owner' | 'reviewer' | 'member' | 'stranger'): Principal => {
    const principal = f().actors[kind].principal;
    if (principal === undefined) throw new Error(`no ${kind}`);
    return principal;
  };
  const reviewerId = (): string => f().actors.reviewer.userId ?? '';

  beforeAll(async () => {
    api = await startIdentityApi({});
    fixtures = await setUpDiagnosisActors(a());
  });
  afterAll(async () => {
    await api?.close();
  });

  const review = (
    op: 'start' | 'complete' | 'close-with-safety-guidance',
    reviewId: string,
    principal: Principal | undefined,
    body: unknown,
    key?: string,
  ) =>
    a().call({
      operationId:
        op === 'start'
          ? 'startHumanReview'
          : op === 'complete'
            ? 'completeHumanReview'
            : 'closeWithSafetyGuidance',
      method: 'POST',
      path: `${M}/diagnostic-reviews/${reviewId}/${op}`,
      ...(principal === undefined ? {} : { principal }),
      ...(key === undefined ? {} : { key }),
      body,
    });
  const route = (caseId: string, principal: Principal, version: number) =>
    a().call({
      operationId: 'routeHeldCaseToReview',
      method: 'POST',
      path: `${M}/diagnostics/${caseId}/route-to-review`,
      principal,
      body: { expected_version: version },
    });
  const caseRow = async (caseId: string) =>
    (
      await a().admin.rows<{ status: string; version: number }>(
        'SELECT status, version FROM diagnosis.diagnostic_cases WHERE id = $1',
        [caseId],
      )
    )[0];
  const auditActions = async (resourceId: string): Promise<string[]> =>
    (
      await a().admin.rows<{ action: string }>(
        'SELECT action FROM platform.audit_events WHERE resource_id = $1 ORDER BY occurred_at, audit_id',
        [resourceId],
      )
    ).map((r) => r.action);
  const events = async (caseId: string): Promise<string[]> =>
    (
      await a().admin.rows<{ event_type: string }>(
        'SELECT event_type FROM platform.outbox_events WHERE aggregate_id = $1',
        [caseId],
      )
    ).map((r) => r.event_type.replace('fixora.diagnosis_ai.', ''));

  test('decision 1: a homeowner cannot run any review command; the named reviewer closes the escalated case; it is audited and not a result', async () => {
    const held = await escalatedCase(a(), f());
    const owner = who('owner');
    const reviewer = who('reviewer');

    // every command of the review path is refused to the homeowner and the member: nothing written
    const before = {
      row: await caseRow(held.caseId),
      audits: await auditActions(held.reviewId),
      events: await events(held.caseId),
    };
    for (const principal of [owner, who('member'), who('stranger')]) {
      for (const op of ['start', 'complete', 'close-with-safety-guidance'] as const) {
        const denied = await review(op, held.reviewId, principal, {
          expected_version: held.version,
          outcome: 'RESULT_READY',
          ...GUIDANCE,
        });
        expect([denied.status, denied.code], op).toEqual([403, 'AUTH_FORBIDDEN']);
      }
    }
    expect(await route(held.caseId, owner, held.version)).toMatchObject({ status: 403 });
    expect({
      row: await caseRow(held.caseId),
      audits: await auditActions(held.reviewId),
      events: await events(held.caseId),
    }).toEqual(before);

    // the reviewer starts the review and closes it
    const started = await review('start', held.reviewId, reviewer, {
      expected_version: held.version,
    });
    expect([started.status, started.data.status]).toEqual([200, 'IN_PROGRESS']);
    const version = Number(started.data.case_version);

    // a second reviewer is a platform_admin too, but is not the named reviewer
    const second = await activeUser(a());
    await assignReviewer(a(), second.userId);
    const impostor = await review('close-with-safety-guidance', held.reviewId, second.principal, {
      expected_version: version,
      ...GUIDANCE,
    });
    expect([impostor.status, impostor.code]).toEqual([403, 'DIAGNOSIS_ACTOR_NOT_PERMITTED']);
    // an unapproved reference is refused, without the key the pipeline refuses first
    const unapproved = await review('close-with-safety-guidance', held.reviewId, reviewer, {
      expected_version: version,
      guidance_id: 'NOT_APPROVED',
      guidance_version: 1,
    });
    expect([unapproved.status, unapproved.code]).toEqual([
      422,
      'DIAGNOSIS_SAFETY_GUIDANCE_NOT_APPROVED',
    ]);
    const noKey = await a().call({
      operationId: 'closeWithSafetyGuidance',
      method: 'POST',
      path: `${M}/diagnostic-reviews/${held.reviewId}/close-with-safety-guidance`,
      principal: reviewer,
      key: null,
      body: { expected_version: version, ...GUIDANCE },
    });
    expect([noKey.status, noKey.code]).toEqual([400, 'IDEMPOTENCY_KEY_REQUIRED']);
    // a result cannot end it
    for (const outcome of ['RESULT_READY', 'MORE_EVIDENCE_REQUIRED']) {
      const refused = await review('complete', held.reviewId, reviewer, {
        expected_version: version,
        outcome,
      });
      expect([refused.status, refused.code], outcome).toEqual([
        422,
        'DIAGNOSIS_SAFETY_ESCALATION_ACTIVE',
      ]);
    }
    expect(await caseRow(held.caseId)).toMatchObject({ status: 'REVIEWING' });

    const closed = await review(
      'close-with-safety-guidance',
      held.reviewId,
      reviewer,
      { expected_version: version, ...GUIDANCE },
      'close-key-1',
    );
    expect([closed.status, closed.data.status]).toEqual([200, 'CLOSED']);
    // the same key and body replays the stored answer
    const replay = await review(
      'close-with-safety-guidance',
      held.reviewId,
      reviewer,
      { expected_version: version, ...GUIDANCE },
      'close-key-1',
    );
    expect(replay.data).toEqual(closed.data);

    // audited once, by the reviewer's internal id, the person; not a system actor
    const audit = await a().admin.rows<{ actor_type: string; actor_id: string }>(
      "SELECT actor_type, actor_id FROM platform.audit_events WHERE resource_id = $1 AND action = 'diagnostic-review.close-with-safety-guidance'",
      [held.reviewId],
    );
    expect(audit).toEqual([{ actor_type: 'user', actor_id: reviewerId() }]);
    const published = await events(held.caseId);
    expect(published.filter((t) => t === 'diagnostic_case_safety_closed')).toHaveLength(1);
    expect(published).not.toContain('diagnostic_result_ready');
    expect(published).not.toContain('human_review_completed');

    // the household sees a closed case and no result, and no guidance text or reference
    const read = await a().call({
      operationId: 'getDiagnosticCase',
      method: 'GET',
      path: `/api/v1/diagnostics/${held.caseId}`,
      principal: owner,
    });
    expect([read.status, read.data.status]).toEqual([200, 'CLOSED']);
    expect(JSON.stringify(read.body)).not.toMatch(/guidance|TEST_GUIDANCE/i);
    const result = await a().call({
      operationId: 'getPreliminaryResult',
      method: 'GET',
      path: `/api/v1/diagnostics/${held.caseId}/result`,
      principal: owner,
    });
    expect([result.status, result.code]).toEqual([409, 'DIAGNOSIS_RESULT_NOT_READY']);
    const results = await a().admin.rows<{ n: string }>(
      'SELECT ((SELECT count(*) FROM diagnosis.recommendations WHERE diagnostic_case_id = $1) + (SELECT count(*) FROM diagnosis.preliminary_scopes WHERE diagnostic_case_id = $1))::text AS n',
      [held.caseId],
    );
    expect(results[0]?.n).toBe('0');
  });

  test('decision 1: a system actor cannot close a case, even the AI worker', async () => {
    const held = await escalatedCase(a(), f());
    const started = await review('start', held.reviewId, who('reviewer'), {
      expected_version: held.version,
    });
    const version = Number(started.data.case_version);
    for (const actor of [WORKER_ACTOR, { type: 'system', id: randomUUID() }]) {
      await expect(
        asWorker(a(), (tx) =>
          a().diagnosis.application.commands.closeWithSafetyGuidance(tx, {
            actor: actor as never,
            operationId: randomUUID(),
            reviewId: held.reviewId,
            body: { expected_version: version, ...GUIDANCE },
          }),
        ),
      ).rejects.toMatchObject({ code: 'DIAGNOSIS_ACTOR_NOT_PERMITTED' });
    }
    expect(await caseRow(held.caseId)).toMatchObject({ status: 'REVIEWING' });
  });

  test('decision 2: a refused case is routed to a reviewer, who cannot clear the refusal or send it to analysis, and can close it', async () => {
    const reviewer = who('reviewer');
    // round 5 (A-25, A-26): a case with no active policy is held for a person, who may send it back
    // for more evidence (FIX-DIAG-007 covers that); the ordinary completion still cannot give it a
    // result. A real deny can do neither.
    const cases = [
      [DENY_CHECK, ['RESULT_READY', 'MORE_EVIDENCE_REQUIRED']],
      [UNRESOLVED_POLICY(), ['RESULT_READY']],
    ] as const;
    for (const [policy, refusedOutcomes] of cases) {
      const held = await mediaProcessingCase(a(), f(), policy);
      // the AI worker is refused analysis of the refused case
      const refusedAnalysis = (expectedVersion = held.version) =>
        asWorker(a(), (tx) =>
          a().diagnosis.application.commands.startAnalysis(tx, {
            actor: WORKER_ACTOR,
            operationId: randomUUID(),
            caseId: held.caseId,
            expectedVersion,
          }),
        );
      await expect(refusedAnalysis()).rejects.toMatchObject({
        code: 'DIAGNOSIS_SAFETY_CHECK_NOT_ALLOWED',
      });

      // the homeowner cannot route it; the reviewer can
      expect((await route(held.caseId, who('owner'), held.version)).status).toBe(403);
      const routed = await route(held.caseId, reviewer, held.version);
      expect([routed.status, routed.data.status]).toEqual([200, 'REVIEW_REQUIRED']);
      const reviewId = String(routed.data.review_id);
      await expect(refusedAnalysis(Number(routed.data.version))).rejects.toMatchObject({
        code: 'DIAGNOSIS_INVALID_STATE_TRANSITION',
      });

      // evidence of the held case is readable by the reviewer, and the read is audited
      const evidence = await a().call({
        operationId: 'getDiagnosticEvidence',
        method: 'GET',
        path: `${M}/diagnostics/${held.caseId}/evidence`,
        principal: reviewer,
      });
      expect(evidence.status).toBe(200);

      const started = await review('start', reviewId, reviewer, {
        expected_version: Number(routed.data.version),
      });
      const version = Number(started.data.case_version);
      const checksBefore = await a().admin.rows(
        'SELECT id, outcome, allows_result FROM diagnosis.safety_checks WHERE diagnostic_case_id = $1',
        [held.caseId],
      );
      for (const outcome of refusedOutcomes) {
        const refused = await review('complete', reviewId, reviewer, {
          expected_version: version,
          outcome,
        });
        expect([refused.status, refused.code], outcome).toEqual([422, 'DIAGNOSIS_CASE_HELD']);
      }
      expect(await caseRow(held.caseId)).toMatchObject({ status: 'REVIEWING' });
      expect(
        await a().admin.rows(
          'SELECT id, outcome, allows_result FROM diagnosis.safety_checks WHERE diagnostic_case_id = $1',
          [held.caseId],
        ),
      ).toEqual(checksBefore);
      const types = await events(held.caseId);
      expect(types).not.toContain('ai_analysis_started');
      expect(types).not.toContain('diagnostic_result_ready');

      const closed = await review('close-with-safety-guidance', reviewId, reviewer, {
        expected_version: version,
        ...GUIDANCE,
      });
      expect([closed.status, closed.data.status]).toEqual([200, 'CLOSED']);
      expect(
        (await auditActions(held.caseId)).filter((x) => x === 'diagnostic-case.route-to-review'),
      ).toHaveLength(1);
    }
  });

  test('routing is refused for a case that is not held, and for a case in another state', async () => {
    const healthy = await mediaProcessingCase(a(), f(), ALLOW_CHECK);
    const refused = await route(healthy.caseId, who('reviewer'), healthy.version);
    expect([refused.status, refused.code]).toEqual([409, 'DIAGNOSIS_CASE_NOT_HELD']);
    expect(await caseRow(healthy.caseId)).toMatchObject({ status: 'MEDIA_PROCESSING' });
    const unknown = await route(randomUUID(), who('reviewer'), 1);
    expect([unknown.status, unknown.code]).toEqual([404, 'DIAGNOSIS_CASE_NOT_FOUND']);
  });

  test('decision 3: no do-it-yourself outcome is reachable or published', async () => {
    const diy = /diy|do.?it.?yourself/i;
    const outcomes = await a().admin.rows<{ outcome: string }>(
      'SELECT DISTINCT outcome FROM diagnosis.human_reviews WHERE outcome IS NOT NULL',
    );
    expect(outcomes.map((o) => o.outcome).filter((o) => diy.test(o))).toEqual([]);
    const statuses = await a().admin.rows<{ status: string }>(
      'SELECT DISTINCT status FROM diagnosis.diagnostic_cases',
    );
    expect(statuses.map((s) => s.status).filter((s) => diy.test(s))).toEqual([]);
    // the contract the clients are generated from names no such value
    const contract = JSON.stringify(a().contract);
    expect(contract).not.toMatch(/DIY_RESOLVED/);
    // and the completion route refuses it as an invalid outcome
    const held = await escalatedCase(a(), f());
    const started = await review('start', held.reviewId, who('reviewer'), {
      expected_version: held.version,
    });
    const attempt = await review('complete', held.reviewId, who('reviewer'), {
      expected_version: Number(started.data.case_version),
      outcome: 'DIY_RESOLVED',
    });
    expect([attempt.status, attempt.code]).toEqual([400, 'DIAGNOSIS_REQUEST_INVALID']);
  });

  test('AC-03, AC-04: each sensitive action writes one audit row naming the actor by internal id and no content; own-case reads write none', async () => {
    const versions = await registerVersions(a());
    expect(versions.modelVersionId).toBeDefined();
    const reviewer = who('reviewer');
    const owner = who('owner');
    const held = await escalatedCase(a(), f());
    // safety escalation by the AI worker: one row, system actor
    const esc = await a().admin.rows<{
      actor_type: string;
      actor_id: string;
      after_summary: unknown;
    }>(
      "SELECT actor_type, actor_id, after_summary FROM platform.audit_events WHERE resource_id = $1 AND action = 'diagnostic-case.escalate-safety'",
      [held.caseId],
    );
    expect(esc).toHaveLength(1);
    expect(esc[0]?.actor_type).toBe('system');

    // a homeowner reading their own case is not audited
    const before = (await auditActions(held.caseId)).length;
    await a().call({
      operationId: 'getDiagnosticCase',
      method: 'GET',
      path: `/api/v1/diagnostics/${held.caseId}`,
      principal: owner,
    });
    await a().call({
      operationId: 'getPreliminaryResult',
      method: 'GET',
      path: `/api/v1/diagnostics/${held.caseId}/result`,
      principal: owner,
    });
    expect((await auditActions(held.caseId)).length).toBe(before);

    // a reviewer evidence read is audited, once per read, by the reviewer
    for (let read = 1; read <= 2; read += 1) {
      const evidence = await a().call({
        operationId: 'getDiagnosticEvidence',
        method: 'GET',
        path: `${M}/diagnostics/${held.caseId}/evidence`,
        principal: reviewer,
      });
      expect(evidence.status).toBe(200);
      const reads = await a().admin.rows<{
        actor_type: string;
        actor_id: string;
        after_summary: unknown;
      }>(
        "SELECT actor_type, actor_id, after_summary FROM platform.audit_events WHERE resource_id = $1 AND action = 'diagnostic-evidence.read'",
        [held.caseId],
      );
      expect(reads).toHaveLength(read);
      expect(reads[0]).toMatchObject({ actor_type: 'user', actor_id: reviewerId() });
      expect(reads[0]?.after_summary).toEqual({ asset_count: 0 });
    }
    // review start and the close: one row each
    const started = await review('start', held.reviewId, reviewer, {
      expected_version: held.version,
    });
    await review('close-with-safety-guidance', held.reviewId, reviewer, {
      expected_version: Number(started.data.case_version),
      ...GUIDANCE,
    });
    expect(await auditActions(held.reviewId)).toEqual([
      'diagnostic-review.start',
      'diagnostic-review.close-with-safety-guidance',
    ]);

    // a completion by the reviewer (a case that is not sticky): one row, no notes
    const plain = await mediaProcessingCase(a(), f(), ALLOW_CHECK);
    const analyzing = await asWorker(a(), (tx) =>
      a().diagnosis.application.commands.startAnalysis(tx, {
        actor: WORKER_ACTOR,
        operationId: randomUUID(),
        caseId: plain.caseId,
        expectedVersion: plain.version,
      }),
    );
    const requested = await asWorker(a(), (tx) =>
      a().diagnosis.application.commands.requestHumanReview(tx, {
        actor: WORKER_ACTOR,
        operationId: randomUUID(),
        caseId: plain.caseId,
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
    const reviewId = String(requested.data.review_id);
    const s2 = await review('start', reviewId, reviewer, {
      expected_version: requested.data.version,
    });
    const NEEDLE = 'needle-reviewer-notes-private';
    const done = await review('complete', reviewId, reviewer, {
      expected_version: Number(s2.data.case_version),
      outcome: 'RESULT_READY',
      notes: NEEDLE,
    });
    expect(done.status).toBe(200);
    const rows = await a().admin.rows<Record<string, unknown>>(
      'SELECT * FROM platform.audit_events WHERE resource_id = ANY($1::text[])',
      [[plain.caseId, reviewId, held.caseId, held.reviewId]],
    );
    expect(JSON.stringify(rows)).not.toContain(NEEDLE);
    expect(
      rows.filter((r) => r.action === 'diagnostic-review.complete' && r.resource_id === reviewId),
    ).toHaveLength(1);
    // the audit of every action names the actor by internal id (a uuid), never a name or an email
    for (const row of rows) expect(String(row.actor_id)).toMatch(/^[0-9a-f-]{36}$/);
  });

  test('S-12: a fault after the close, its audit row and its event and before the commit leaves nothing; the retry then closes', async () => {
    const held = await escalatedCase(a(), f());
    const reviewer = who('reviewer');
    const started = await review('start', held.reviewId, reviewer, {
      expected_version: held.version,
    });
    const version = Number(started.data.case_version);
    const before = {
      row: await caseRow(held.caseId),
      audits: await auditActions(held.reviewId),
      events: await events(held.caseId),
    };
    a().faults.beforeCommit(() => {
      throw new Error('commit never happens');
    });
    let faulted;
    try {
      faulted = await review(
        'close-with-safety-guidance',
        held.reviewId,
        reviewer,
        { expected_version: version, ...GUIDANCE },
        'fault-key-1',
      );
    } finally {
      a().faults.beforeCommit(undefined);
    }
    expect(faulted.status).toBeGreaterThanOrEqual(500);
    expect({
      row: await caseRow(held.caseId),
      audits: await auditActions(held.reviewId),
      events: await events(held.caseId),
    }).toEqual(before);
    const retry = await review(
      'close-with-safety-guidance',
      held.reviewId,
      reviewer,
      { expected_version: version, ...GUIDANCE },
      'fault-key-1',
    );
    expect([retry.status, retry.data.status]).toEqual([200, 'CLOSED']);
    expect(
      (await events(held.caseId)).filter((t) => t === 'diagnostic_case_safety_closed'),
    ).toHaveLength(1);
  });

  test('no signed link can be obtained for a verified asset of another household, and none is issued', async () => {
    const d = a().diagnosis;
    const owner = who('owner');
    const stranger = who('stranger');
    d.consent.grant(f().actors.owner.userId ?? '');
    d.safety.script(ALLOW_CHECK);
    const made = await a().call({
      operationId: 'createDiagnosticCase',
      method: 'POST',
      path: '/api/v1/diagnostics',
      principal: owner,
      body: { property_id: f().propertyId },
    });
    const caseId = String(made.data.diagnostic_case_id);
    const asked = await a().call({
      operationId: 'requestMediaUpload',
      method: 'POST',
      path: `/api/v1/diagnostics/${caseId}/media/upload-requests`,
      principal: owner,
      body: { content_type: 'video/mp4', size_bytes: 500, purpose: 'diagnostic_original' },
    });
    const assetId = String(asked.data.asset_id);
    d.store.put(`diagnostics/${caseId}/original/${assetId}`, {
      contentType: 'video/mp4',
      sizeBytes: 500,
    });
    const confirmed = await a().call({
      operationId: 'confirmMediaUpload',
      method: 'POST',
      path: `/api/v1/diagnostics/${caseId}/media/${assetId}/confirm`,
      principal: owner,
      body: {},
    });
    expect(confirmed.data.verified).toBe(true);
    const issued = d.store.issued().length;
    const attempts = [
      await a().call({
        operationId: 'requestMediaUpload',
        method: 'POST',
        path: `/api/v1/diagnostics/${caseId}/media/upload-requests`,
        principal: stranger,
        body: { content_type: 'video/mp4', size_bytes: 500, purpose: 'diagnostic_original' },
      }),
      await a().call({
        operationId: 'confirmMediaUpload',
        method: 'POST',
        path: `/api/v1/diagnostics/${caseId}/media/${assetId}/confirm`,
        principal: stranger,
        body: {},
      }),
      await a().call({
        operationId: 'getDiagnosticEvidence',
        method: 'GET',
        path: `${M}/diagnostics/${caseId}/evidence`,
        principal: stranger,
      }),
      // even the owner has no evidence route: only a reviewer reads evidence, and only under review
      await a().call({
        operationId: 'getDiagnosticEvidence',
        method: 'GET',
        path: `${M}/diagnostics/${caseId}/evidence`,
        principal: owner,
      }),
      await a().call({
        operationId: 'getDiagnosticEvidence',
        method: 'GET',
        path: `${M}/diagnostics/${caseId}/evidence`,
        principal: who('reviewer'),
      }),
    ];
    expect(attempts.map((r) => r.status)).toEqual([404, 404, 403, 403, 409]);
    expect(d.store.issued().length).toBe(issued);
    for (const r of attempts)
      expect(JSON.stringify(r.body)).not.toMatch(/memory:\/\/|diagnostics\//);
  });

  test('M5: handler and resource refusals are counted by operation and stable code, with no identifier in a label; a pipeline denial is logged with its code', async () => {
    const held = await escalatedCase(a(), f());
    const reviewer = who('reviewer');
    const started = await review('start', held.reviewId, reviewer, {
      expected_version: held.version,
    });
    const version = Number(started.data.case_version);
    a().sink.clear();
    const mark = a().metrics.length;
    // the refusal of a user who is not the named reviewer (the command counts it too)
    const second = await activeUser(a());
    await assignReviewer(a(), second.userId);
    const impostor = await review('close-with-safety-guidance', held.reviewId, second.principal, {
      expected_version: version,
      ...GUIDANCE,
    });
    expect(impostor.code).toBe('DIAGNOSIS_ACTOR_NOT_PERMITTED');
    // a case the caller cannot see: refused by the resource function
    const hidden = await a().call({
      operationId: 'getDiagnosticCase',
      method: 'GET',
      path: `/api/v1/diagnostics/${held.caseId}`,
      principal: who('stranger'),
    });
    expect(hidden.code).toBe('DIAGNOSIS_CASE_NOT_FOUND');
    // a denial by the authoriser itself: logged by the pipeline with its code and the operation
    const denied = await review('start', held.reviewId, who('owner'), {
      expected_version: version,
    });
    expect([denied.status, denied.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    const refusals = a()
      .metrics.slice(mark)
      .filter((r) => r.kind === 'metric' && r.name === 'diagnosis.route.refused');
    const pairs = refusals.map((r) =>
      r.kind === 'metric' ? `${String(r.labels.operation)}:${String(r.labels.error_code)}` : '',
    );
    expect(pairs).toContain('closeWithSafetyGuidance:DIAGNOSIS_ACTOR_NOT_PERMITTED');
    expect(pairs).toContain('getDiagnosticCase:DIAGNOSIS_CASE_NOT_FOUND');
    for (const r of refusals) {
      if (r.kind !== 'metric') continue;
      expect(Object.keys(r.labels).sort()).toEqual(['error_code', 'operation']);
      expect(JSON.stringify(r.labels)).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
    }
    const line = requestLines(a().sink).find(
      (l) => l.operation_id === 'startHumanReview' && l.status === 403,
    );
    expect(line).toMatchObject({ error_code: 'AUTH_FORBIDDEN' });
    // and counted by its code: the status class alone cannot tell a 403 from a 409
    const conflict = await review('start', held.reviewId, reviewer, {
      expected_version: version + 100,
    });
    expect(conflict.status).toBeGreaterThanOrEqual(400);
    expect(conflict.status).not.toBe(403);
    const denials = a()
      .metrics.slice(mark)
      .flatMap((r) => (r.kind === 'metric' && r.name === 'http.server.denied' ? [r.labels] : []));
    expect(denials).toContainEqual({ operation: 'startHumanReview', error_code: 'AUTH_FORBIDDEN' });
    expect(denials.filter((l) => l.operation === 'startHumanReview')).toHaveLength(1);
  });

  test('AC-06: a flow with a verified asset, a stored transcript, a real evidence read and reviewer notes leaves no key, link, transcript, answer, note or guidance reference in a log line or an error body', async () => {
    const NOTES = 'needle-reviewer-notes-private';
    const TRANSCRIPT = 'needle-transcript-my-furnace-is-making-a-noise';
    const ANSWER = 'needle-intake-answer-leaking-pipe';
    const d = a().diagnosis;
    const owner = who('owner');
    const reviewer = who('reviewer');
    const ownerId = f().actors.owner.userId ?? '';
    d.consent.grant(ownerId, { audioNarration: true });
    d.safety.script(ALLOW_CHECK);
    const bodies: string[] = [];
    const made = await a().call({
      operationId: 'createDiagnosticCase',
      method: 'POST',
      path: '/api/v1/diagnostics',
      principal: owner,
      body: { property_id: f().propertyId },
    });
    const caseId = String(made.data.diagnostic_case_id);
    await confirmSafetyStatements(a(), caseId);
    await a().call({
      operationId: 'recordIntakeAnswer',
      method: 'POST',
      path: `/api/v1/diagnostics/${caseId}/intake-answers`,
      principal: owner,
      body: {
        expected_version: made.data.version,
        question_key: 'placeholder_issue_description',
        answer: ANSWER,
      },
    });
    const asked = await a().call({
      operationId: 'requestMediaUpload',
      method: 'POST',
      path: `/api/v1/diagnostics/${caseId}/media/upload-requests`,
      principal: owner,
      body: { content_type: 'audio/mp4', size_bytes: 500, purpose: 'diagnostic_audio' },
    });
    expect(asked.status).toBe(201);
    const assetId = String(asked.data.asset_id);
    const key = `diagnostics/${caseId}/audio/${assetId}`;
    const uploadLink = String(asked.data.upload_url);
    d.store.put(key, { contentType: 'audio/mp4', sizeBytes: 500 });
    const confirmed = await a().call({
      operationId: 'confirmMediaUpload',
      method: 'POST',
      path: `/api/v1/diagnostics/${caseId}/media/${assetId}/confirm`,
      principal: owner,
      body: {},
    });
    expect(confirmed.data.verified).toBe(true);
    // a stored transcript: the consumer admits the asset, the worker stores the text
    const versions = await registerVersions(a());
    const consumer = { type: 'system', id: systemActorId('diagnosis.media-uploaded') } as const;
    await asWorker(a(), (tx) =>
      d.application.commands.beginMediaProcessing(tx, {
        actor: consumer,
        operationId: randomUUID(),
        caseId,
        assetId,
      }),
    );
    await asWorker(a(), (tx) =>
      d.application.commands.recordTranscript(tx, {
        actor: WORKER_ACTOR,
        operationId: randomUUID(),
        caseId,
        assetId,
        audioAssetId: assetId,
        modelVersionId: String(versions.modelVersionId),
        text: TRANSCRIPT,
        confidence: null,
      }),
    );
    const stored = await a().admin.rows<{ n: string }>(
      'SELECT count(*)::text AS n FROM diagnosis.transcripts WHERE media_asset_id = $1',
      [assetId],
    );
    expect(stored[0]?.n).toBe('1');
    const fresh = await a().call({
      operationId: 'getDiagnosticCase',
      method: 'GET',
      path: `/api/v1/diagnostics/${caseId}`,
      principal: owner,
    });
    const submitted = await a().call({
      operationId: 'submitDiagnosticCase',
      method: 'POST',
      path: `/api/v1/diagnostics/${caseId}/submit`,
      principal: owner,
      body: { expected_version: fresh.data.version },
    });
    expect(submitted.status).toBe(202);
    const media = await asWorker(a(), (tx) =>
      d.application.commands.startMediaProcessing(tx, {
        actor: WORKER_ACTOR,
        operationId: randomUUID(),
        caseId,
        expectedVersion: Number(submitted.data.version),
      }),
    );
    const analyzing = await asWorker(a(), (tx) =>
      d.application.commands.startAnalysis(tx, {
        actor: WORKER_ACTOR,
        operationId: randomUUID(),
        caseId,
        expectedVersion: media.data.version,
      }),
    );
    const escalated = await asWorker(a(), (tx) =>
      d.application.commands.escalateSafety(tx, {
        actor: WORKER_ACTOR,
        operationId: randomUUID(),
        caseId,
        expectedVersion: analyzing.data.version,
        analysis: {
          kind: 'output',
          output: {
            outcome: 'SAFETY_ESCALATION',
            providerKey: versions.providerKey,
            modelVersionId: versions.modelVersionId,
            promptVersionId: versions.promptVersionId,
            ruleVersionId: versions.ruleVersionId,
            inputReferences: [{ kind: 'media_asset', id: assetId }],
            propertyContextVersion: 99,
          },
        },
      }),
    );
    // a real evidence read: a signed link comes back to the reviewer, and nowhere else
    const evidence = await a().call({
      operationId: 'getDiagnosticEvidence',
      method: 'GET',
      path: `${M}/diagnostics/${caseId}/evidence`,
      principal: reviewer,
    });
    expect(evidence.status).toBe(200);
    const assets = evidence.data.assets as { read_url: string }[];
    expect(assets).toHaveLength(1);
    const readLink = String(assets[0]?.read_url);
    expect(readLink.length).toBeGreaterThan(0);
    // refusals of every kind, with the notes and the answer in the request
    const reviewId = String(escalated.data.review_id);
    const startedReview = await review('start', reviewId, reviewer, {
      expected_version: escalated.data.version,
    });
    const v = Number(startedReview.data.case_version);
    const refusals = [
      await review('complete', reviewId, reviewer, {
        expected_version: v,
        outcome: 'RESULT_READY',
        notes: NOTES,
      }),
      await review('complete', reviewId, reviewer, {
        expected_version: 999,
        outcome: 'RESULT_READY',
        notes: NOTES,
      }),
      await review('close-with-safety-guidance', reviewId, reviewer, {
        expected_version: v,
        guidance_id: 'NOT_APPROVED',
        guidance_version: 1,
      }),
      await review('close-with-safety-guidance', reviewId, who('owner'), {
        expected_version: v,
        ...GUIDANCE,
      }),
      await a().call({
        operationId: 'getPreliminaryResult',
        method: 'GET',
        path: `/api/v1/diagnostics/${caseId}/result`,
        principal: owner,
      }),
      await a().call({
        operationId: 'getDiagnosticCase',
        method: 'GET',
        path: `/api/v1/diagnostics/${caseId}`,
        principal: who('stranger'),
      }),
      await a().call({
        operationId: 'confirmMediaUpload',
        method: 'POST',
        path: `/api/v1/diagnostics/${caseId}/media/${randomUUID()}/confirm`,
        principal: owner,
        body: {},
      }),
    ];
    for (const r of refusals) {
      expect(r.status).toBeGreaterThanOrEqual(400);
      bodies.push(JSON.stringify(r.body));
    }
    const closed = await review('close-with-safety-guidance', reviewId, reviewer, {
      expected_version: v,
      ...GUIDANCE,
    });
    expect(closed.status).toBe(200);

    const forbidden = [key, uploadLink, readLink, NOTES, TRANSCRIPT, ANSWER, 'TEST_GUIDANCE'];
    const logged = JSON.stringify(a().sink.records);
    expect(logged.length).toBeGreaterThan(0);
    for (const value of forbidden) {
      expect(logged, `log contains ${value.slice(0, 24)}`).not.toContain(value);
      // every error body of the flow (a success reply may carry the household's own answer or a link on purpose)
      for (const body of bodies) expect(body).not.toContain(value);
    }
    expect(logged).not.toMatch(/diagnostics\/[0-9a-f-]{36}\/(original|frames|audio|processed)\//);
    expect(logged).not.toMatch(/memory:\/\//);

    // positive controls: each forbidden value, sent through the real logger onto this very sink,
    // is found by the same scan, so a scan that cannot see a leak cannot pass
    const probe = createLogger({
      identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
      sink: a().sink,
      level: 'debug',
    });
    for (const value of forbidden) probe.info('positive control', { detail: value });
    const afterProbe = JSON.stringify(a().sink.records);
    for (const value of forbidden) expect(afterProbe).toContain(value);
  });
});
