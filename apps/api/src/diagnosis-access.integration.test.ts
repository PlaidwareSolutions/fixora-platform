import { randomUUID } from 'node:crypto';

import { AppError } from '@fixora/platform-errors';
import { POLICY_UNRESOLVED } from '@fixora/platform-policy';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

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

    d.safety.script(new AppError(POLICY_UNRESOLVED));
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
    const evidence = await evidenceFor(reviewer);
    expect(evidence.status).toBe(200);
    expect((evidence.data.assets as unknown[]).length).toBe(1);
    const audited = await a().admin.rows<{ n: string }>(
      "SELECT count(*) AS n FROM platform.audit_events WHERE action = 'diagnostic-evidence.read' AND resource_id = $1",
      [caseId],
    );
    expect(Number(audited[0]?.n)).toBe(1);
  });
});
