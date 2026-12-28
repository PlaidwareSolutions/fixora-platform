import { randomUUID } from 'node:crypto';

import { systemActorId } from '@fixora/platform-events';
import { runWithContext } from '@fixora/platform-observability';
import type { Transaction } from '@fixora/platform-database';
import { noActiveVersionError } from '@fixora/platform-policy';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { confirmSafetyStatements } from './test-support/diagnosis-actors.js';
import { createPropertyCall, grantHousehold, homeowner } from './test-support/home-api.js';
import {
  type IdentityApi,
  type Principal,
  activeUser,
  startIdentityApi,
} from './test-support/identity-api.js';

/**
 * FIX-DIAG-002 through the real pipeline, PostgreSQL and the composed Customer & Identity
 * `Authorizer` (no fake authoriser): AC-02 (anonymous 401, no permission 403 with nothing written,
 * someone else's case 404), AC-03 and AC-04 over HTTP, AC-05 and AC-07 (the exact retry replays; a
 * new request evaluates the policy again), AC-08 and AC-10 (the reviewer evidence read is audited).
 * The reviewer is a platform assignment found by the permission it holds, never by role key (R10).
 */
async function assignReviewer(api: IdentityApi, userId: string): Promise<void> {
  await api.admin.rows(
    `INSERT INTO identity.role_assignments (user_id, role_id, scope_type)
     SELECT $1, r.id, 'platform' FROM identity.roles r
       JOIN identity.role_permissions rp ON rp.role_id = r.id
       JOIN identity.permissions p ON p.id = rp.permission_id
      WHERE p.key = 'diagnostic.review.complete' AND r.kind = 'staff' AND r.scope_type = 'platform'
     RETURNING id`,
    [userId],
  );
}

describe('FIX-DIAG-002: diagnosis routes with the real Authorizer', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let owner: { principal: Principal; userId: string; householdId: string };
  let stranger: Principal;
  let reviewer: Principal;
  let propertyId = '';

  const rowCount = async (): Promise<number> =>
    Number(
      (
        await a().admin.rows<{ n: string }>('SELECT count(*) AS n FROM diagnosis.diagnostic_cases')
      )[0]?.n,
    );

  beforeAll(async () => {
    api = await startIdentityApi({});
    a().authorizer.useReal();
    owner = await homeowner(a());
    stranger = (await activeUser(a())).principal;
    const reviewerUser = await activeUser(a());
    reviewer = reviewerUser.principal;
    await assignReviewer(a(), reviewerUser.userId);
    const created = await createPropertyCall(a(), owner.principal, owner.householdId);
    expect(created.status).toBe(201);
    propertyId = String(created.data.property_id);
    await grantHousehold(a(), propertyId, owner.householdId);
  });
  afterAll(async () => {
    await api?.close();
  });

  const create = (principal?: Principal, key?: string) =>
    a().call({
      operationId: 'createDiagnosticCase',
      method: 'POST',
      path: '/api/v1/diagnostics',
      ...(principal === undefined ? {} : { principal }),
      ...(key === undefined ? {} : { key }),
      body: { property_id: propertyId },
    });

  test('AC-02: anonymous is 401, a stranger 403 with nothing written, a stranger reading is 404', async () => {
    const before = await rowCount();
    expect((await create()).status).toBe(401);
    const refused = await create(stranger);
    expect(refused.status).toBe(403);
    expect(await rowCount()).toBe(before);

    const made = await create(owner.principal);
    expect(made.status).toBe(201);
    const caseId = String(made.data.diagnostic_case_id);
    const read = (principal: Principal, id: string) =>
      a().call({
        operationId: 'getDiagnosticCase',
        method: 'GET',
        path: `/api/v1/diagnostics/${id}`,
        principal,
      });
    expect((await read(owner.principal, caseId)).status).toBe(200);
    const hidden = await read(stranger, caseId);
    const unknown = await read(stranger, randomUUID());
    expect([hidden.status, hidden.code]).toEqual([404, 'DIAGNOSIS_CASE_NOT_FOUND']);
    expect([unknown.status, unknown.code]).toEqual([hidden.status, hidden.code]);
  });

  test('media over HTTP, submit with no policy, replay and re-evaluation, reviewer evidence audit', async () => {
    const d = a().diagnosis;
    const made = await create(owner.principal);
    const caseId = String(made.data.diagnostic_case_id);
    const upload = (body: unknown) =>
      a().call({
        operationId: 'requestMediaUpload',
        method: 'POST',
        path: `/api/v1/diagnostics/${caseId}/media/upload-requests`,
        principal: owner.principal,
        body,
      });
    const video = { content_type: 'video/mp4', size_bytes: 500, purpose: 'diagnostic_original' };
    const noConsent = await upload(video);
    expect([noConsent.status, noConsent.code]).toEqual([403, 'DIAGNOSIS_MEDIA_CONSENT_REQUIRED']);
    d.consent.grant(owner.userId);
    const asked = await upload(video);
    expect(asked.status).toBe(201);
    const assetId = String(asked.data.asset_id);
    const confirm = () =>
      a().call({
        operationId: 'confirmMediaUpload',
        method: 'POST',
        path: `/api/v1/diagnostics/${caseId}/media/${assetId}/confirm`,
        principal: owner.principal,
        body: {},
      });
    expect((await confirm()).code).toBe('DIAGNOSIS_MEDIA_NOT_UPLOADED');
    d.store.put(`diagnostics/${caseId}/original/${assetId}`, {
      contentType: 'video/mp4',
      sizeBytes: 500,
    });
    const confirmed = await confirm();
    expect([confirmed.status, confirmed.data.verified]).toEqual([200, true]);
    expect(JSON.stringify(confirmed.body)).not.toContain(`diagnostics/${caseId}`);

    d.safety.script(noActiveVersionError());
    const fresh = await a().call({
      operationId: 'getDiagnosticCase',
      method: 'GET',
      path: `/api/v1/diagnostics/${caseId}`,
      principal: owner.principal,
    });
    const submit = (key: string) =>
      a().call({
        operationId: 'submitDiagnosticCase',
        method: 'POST',
        path: `/api/v1/diagnostics/${caseId}/submit`,
        principal: owner.principal,
        key,
        body: { expected_version: fresh.data.version },
      });
    const evaluations = d.safety.requests.length;
    const first = await submit('submit-1');
    expect(first.status).toBe(202);
    expect(first.data).toMatchObject({
      status: 'SUBMITTED',
      safety_check: { outcome: 'review', allows_result: false },
    });
    expect(String(first.data.status_url)).toBe(`/api/v1/diagnostics/${caseId}`);
    const replay = await submit('submit-1');
    expect(replay.data).toEqual(first.data);
    expect(d.safety.requests.length).toBe(evaluations + 1);
    // FIX-DIAG-004 AC-01: each route committed its event with its change, and the replay added none
    const published = await a().admin.rows<{ event_type: string }>(
      'SELECT event_type FROM platform.outbox_events WHERE aggregate_id = $1',
      [caseId],
    );
    expect(
      published.map((row) => row.event_type.replace('fixora.diagnosis_ai.', '')).sort(),
    ).toEqual([
      'diagnostic_case_created',
      'diagnostic_case_submitted',
      'media_upload_authorized',
      'media_uploaded',
    ]);

    const result = await a().call({
      operationId: 'getPreliminaryResult',
      method: 'GET',
      path: `/api/v1/diagnostics/${caseId}/result`,
      principal: owner.principal,
    });
    expect([result.status, result.code]).toEqual([409, 'DIAGNOSIS_RESULT_NOT_READY']);

    const queue = (principal: Principal) =>
      a().call({
        operationId: 'listHumanReviewQueue',
        method: 'GET',
        path: '/api/v1/manage/diagnostic-reviews',
        principal,
      });
    expect((await queue(owner.principal)).status).toBe(403);
    expect((await queue(reviewer)).status).toBe(200);

    const evidenceFor = (principal: Principal) =>
      a().call({
        operationId: 'getDiagnosticEvidence',
        method: 'GET',
        path: `/api/v1/manage/diagnostics/${caseId}/evidence`,
        principal,
      });
    expect((await evidenceFor(owner.principal)).status).toBe(403);
    // L4: a reviewer reads evidence only while the case waits for or is under review
    const early = await evidenceFor(reviewer);
    expect([early.status, early.code]).toEqual([409, 'DIAGNOSIS_CASE_NOT_UNDER_REVIEW']);
  });

  test('review routes on the real Authorizer: case_version, start, complete, trace, and no existence oracle (F3, F4, L2)', async () => {
    const d = a().diagnosis;
    d.safety.script({
      policyName: 'diagnosis.safety-check',
      policyVersion: 'v1',
      outcome: 'allow',
      reasonCodes: ['NO_REVIEW_REQUIRED_BY_VERSION'],
    });
    const made = await create(owner.principal);
    const caseId = String(made.data.diagnostic_case_id);
    await confirmSafetyStatements(a(), caseId);
    d.consent.grant(owner.userId);
    const asked = await a().call({
      operationId: 'requestMediaUpload',
      method: 'POST',
      path: `/api/v1/diagnostics/${caseId}/media/upload-requests`,
      principal: owner.principal,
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
      principal: owner.principal,
      body: {},
    });
    expect(confirmed.data.verified).toBe(true);
    const current = await a().call({
      operationId: 'getDiagnosticCase',
      method: 'GET',
      path: `/api/v1/diagnostics/${caseId}`,
      principal: owner.principal,
    });
    const submitted = await a().call({
      operationId: 'submitDiagnosticCase',
      method: 'POST',
      path: `/api/v1/diagnostics/${caseId}/submit`,
      principal: owner.principal,
      body: { expected_version: current.data.version },
    });
    expect(submitted.status).toBe(202);
    // the worker side has no route in Wave 2: it runs the application as the registered actor
    const worker = { type: 'system', id: systemActorId('diagnosis.ai-worker') } as const;
    const run = <T>(work: (tx: Transaction) => Promise<T>) =>
      runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
        a().faults.transaction(work),
      );
    const media = await run((tx) =>
      d.application.commands.startMediaProcessing(tx, {
        actor: worker,
        operationId: randomUUID(),
        caseId,
        expectedVersion: Number(submitted.data.version),
      }),
    );
    const analyzing = await run((tx) =>
      d.application.commands.startAnalysis(tx, {
        actor: worker,
        operationId: randomUUID(),
        caseId,
        expectedVersion: media.data.version,
      }),
    );
    const suffix = randomUUID().slice(0, 8);
    const [model] = await a().admin.rows<{ id: string }>(
      "INSERT INTO diagnosis.model_versions (provider_key, model_key, version_label) VALUES ($1, $2, '1') RETURNING id",
      [`fixture-provider-${suffix}`, `fixture-model-${suffix}`],
    );
    const [prompt] = await a().admin.rows<{ id: string }>(
      "INSERT INTO diagnosis.prompt_versions (prompt_key, version_number, content_checksum) VALUES ($1, 1, repeat('a', 64)) RETURNING id",
      [`fixture-prompt-${suffix}`],
    );
    const [rule] = await a().admin.rows<{ id: string }>(
      "INSERT INTO diagnosis.rule_versions (rule_key, version_number, content_checksum) VALUES ($1, 1, repeat('a', 64)) RETURNING id",
      [`fixture-rule-${suffix}`],
    );
    const recorded = await run((tx) =>
      d.application.commands.requestHumanReview(tx, {
        actor: worker,
        operationId: randomUUID(),
        caseId,
        expectedVersion: analyzing.data.version,
        analysis: {
          kind: 'output',
          output: {
            outcome: 'HUMAN_REVIEW_REQUIRED',
            providerKey: `fixture-provider-${suffix}`,
            modelVersionId: model?.id,
            promptVersionId: prompt?.id,
            ruleVersionId: rule?.id,
            inputReferences: [{ kind: 'media_asset', id: assetId }],
            propertyContextVersion: 99,
          },
        },
      }),
    );
    expect(recorded.data.status).toBe('REVIEW_REQUIRED');
    const reviewId = String(recorded.data.review_id);

    const queue = await a().call({
      operationId: 'listHumanReviewQueue',
      method: 'GET',
      path: '/api/v1/manage/diagnostic-reviews',
      principal: reviewer,
    });
    const queued = (queue.data.reviews as { review_id: string; case_version: number }[]).find(
      (r) => r.review_id === reviewId,
    );
    expect(queued?.case_version).toBe(recorded.data.version);

    const evidence = await a().call({
      operationId: 'getDiagnosticEvidence',
      method: 'GET',
      path: `/api/v1/manage/diagnostics/${caseId}/evidence`,
      principal: reviewer,
    });
    expect([evidence.status, (evidence.data.assets as unknown[]).length]).toEqual([200, 1]);
    const audited = await a().admin.rows<{ n: string }>(
      "SELECT count(*) AS n FROM platform.audit_events WHERE action = 'diagnostic-evidence.read' AND resource_id = $1",
      [caseId],
    );
    expect(Number(audited[0]?.n)).toBe(1);

    const review = (op: 'start' | 'complete', id: string, principal: Principal, body: unknown) =>
      a().call({
        operationId: op === 'start' ? 'startHumanReview' : 'completeHumanReview',
        method: 'POST',
        path: `/api/v1/manage/diagnostic-reviews/${id}/${op}`,
        principal,
        body,
      });
    // L2: a caller without the permission cannot tell a known review from an unknown one
    const known = await review('start', reviewId, owner.principal, { expected_version: 1 });
    const unknown = await review('start', randomUUID(), owner.principal, { expected_version: 1 });
    expect([known.status, known.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    expect([unknown.status, unknown.code]).toEqual([known.status, known.code]);
    // a reviewer meets the command's own answer for an unknown id
    const missing = await review('start', randomUUID(), reviewer, { expected_version: 1 });
    expect([missing.status, missing.code]).toEqual([404, 'DIAGNOSIS_REVIEW_NOT_FOUND']);

    const started = await review('start', reviewId, reviewer, {
      expected_version: queued?.case_version,
    });
    expect([started.status, started.data.status]).toEqual([200, 'IN_PROGRESS']);
    const done = await review('complete', reviewId, reviewer, {
      expected_version: started.data.case_version,
      outcome: 'RESULT_READY',
    });
    expect([done.status, done.data.status, done.data.outcome]).toEqual([
      200,
      'COMPLETED',
      'RESULT_READY',
    ]);

    const trace = (principal: Principal) =>
      a().call({
        operationId: 'getAITrace',
        method: 'GET',
        path: `/api/v1/manage/diagnostics/${caseId}/trace`,
        principal,
      });
    expect((await trace(owner.principal)).status).toBe(403);
    const traced = await trace(reviewer);
    expect(traced.status).toBe(200);
    expect(traced.data.analyses as unknown[]).toHaveLength(1);
  });

  test('the intake route returns the household its own answers; abandon frees an unconfirmed upload (F10, F12)', async () => {
    const d = a().diagnosis;
    const made = await create(owner.principal);
    const caseId = String(made.data.diagnostic_case_id);
    const answer = (principal: Principal, version: unknown) =>
      a().call({
        operationId: 'recordIntakeAnswer',
        method: 'POST',
        path: `/api/v1/diagnostics/${caseId}/intake-answers`,
        principal,
        body: { expected_version: version, question_key: 'noise', answer: 'a rattle' },
      });
    expect((await answer(stranger, made.data.version)).status).toBe(404);
    const saved = await answer(owner.principal, made.data.version);
    expect(saved.status).toBe(200);
    expect(saved.data.intake_answers).toEqual([{ question_key: 'noise', answer: 'a rattle' }]);

    d.consent.grant(owner.userId);
    const asked = await a().call({
      operationId: 'requestMediaUpload',
      method: 'POST',
      path: `/api/v1/diagnostics/${caseId}/media/upload-requests`,
      principal: owner.principal,
      body: { content_type: 'video/mp4', size_bytes: 500, purpose: 'diagnostic_original' },
    });
    expect(asked.status).toBe(201);
    const abandon = (principal: Principal) =>
      a().call({
        operationId: 'abandonMediaUpload',
        method: 'POST',
        path: `/api/v1/diagnostics/${caseId}/media/${String(asked.data.asset_id)}/abandon`,
        principal,
        body: {},
      });
    expect((await abandon(stranger)).status).toBe(404);
    const gone = await abandon(owner.principal);
    expect([gone.status, gone.data.processing_status]).toEqual([200, 'REJECTED']);
  });
});
