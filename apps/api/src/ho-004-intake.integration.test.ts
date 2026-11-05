import { randomUUID } from 'node:crypto';

import { AppError } from '@fixora/platform-errors';
import { POLICY_UNRESOLVED } from '@fixora/platform-policy';
import { type ApiClient, classifyFailure, createApiClient } from '@fixora/api-client';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { createPropertyCall, grantHousehold, homeowner } from './test-support/home-api.js';
import { type IdentityApi, type Principal, startIdentityApi } from './test-support/identity-api.js';

/**
 * FIX-HO-004 through the real pipeline, PostgreSQL and the composed Customer & Identity
 * `Authorizer`, using the generated `@fixora/api-client` as the screens do: the governed question
 * set (A-17), the chain create, questions, answer, submit (AC-01), the retried create making one
 * case (AC-03), and the denial of a principal without a grant on the property (AC-09).
 */
describe('FIX-HO-004: the intake chain through @fixora/api-client', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let owner: { principal: Principal; userId: string; householdId: string };
  let stranger: Principal;
  let propertyId = '';

  const clientFor = (principal: Principal | undefined): ApiClient =>
    createApiClient({
      baseUrl: a().base,
      client: { app: 'homeowner-web', version: 'test', buildId: 'test' },
      credential: () => principal?.token,
    });
  const caseCount = async (): Promise<number> =>
    Number(
      (
        await a().admin.rows<{ n: string }>('SELECT count(*) AS n FROM diagnosis.diagnostic_cases')
      )[0]?.n,
    );

  beforeAll(async () => {
    api = await startIdentityApi({});
    a().authorizer.useReal();
    owner = await homeowner(a());
    stranger = (await homeowner(a())).principal;
    const created = await createPropertyCall(a(), owner.principal, owner.householdId);
    expect(created.status).toBe(201);
    propertyId = String(created.data.property_id);
    await grantHousehold(a(), propertyId, owner.householdId);
  });
  afterAll(async () => {
    await api?.close();
  });

  test("AC-01: create, read the governed questions, answer, submit; the outcome is the server's", async () => {
    a().diagnosis.safety.script(new AppError(POLICY_UNRESOLVED));
    const client = clientFor(owner.principal);
    const made = await client.call('createDiagnosticCase', {
      body: { property_id: propertyId },
      idempotencyKey: randomUUID(),
    });
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    const caseId = made.data.diagnostic_case_id;

    const questions = await client.call('getIntakeQuestions', { params: { diagnosticId: caseId } });
    expect(questions.ok).toBe(true);
    if (!questions.ok) return;
    const set = questions.data;
    expect(set.release_status).toBe('NOT_FOR_RELEASE');
    expect(set.questions.length).toBeGreaterThan(0);
    expect(set.questions.some((q) => q.section === 'safety')).toBe(true);
    // every prompt and every notice says it is a placeholder: no real content was invented
    for (const q of set.questions) expect(q.prompt).toMatch(/^PLACEHOLDER \(not for release\)/);
    expect(set.outcome_notices.map((n) => n.outcome).sort()).toEqual(['allow', 'deny', 'review']);
    for (const n of set.outcome_notices) expect(n.text).toMatch(/^PLACEHOLDER \(not for release\)/);

    const first = set.questions[0];
    expect(first).toBeDefined();
    const answered = await client.call('recordIntakeAnswer', {
      params: { diagnosticId: caseId },
      body: {
        expected_version: made.data.version,
        question_key: first?.question_key ?? '',
        answer: 'a distinctive answer text',
      },
      idempotencyKey: randomUUID(),
    });
    expect(answered.ok && answered.data.intake_answer_count).toBe(1);
    if (!answered.ok) return;

    const submitted = await client.call('submitDiagnosticCase', {
      params: { diagnosticId: caseId },
      body: { expected_version: answered.data.version },
      idempotencyKey: randomUUID(),
    });
    expect(submitted.ok).toBe(true);
    if (!submitted.ok) return;
    // with no active safety policy the server stores `review` (OD-W2-04 is open); that is the state
    expect(submitted.data.safety_check.outcome).toBe('review');
    expect(submitted.data.safety_check.allows_result).toBe(false);
    expect(submitted.data.status).toBe('SUBMITTED');
  });

  test("the question set is the same 404 for a case that is not the caller's and for an unknown id", async () => {
    const made = await clientFor(owner.principal).call('createDiagnosticCase', {
      body: { property_id: propertyId },
      idempotencyKey: randomUUID(),
    });
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    const hidden = await clientFor(stranger).call('getIntakeQuestions', {
      params: { diagnosticId: made.data.diagnostic_case_id },
    });
    const unknown = await clientFor(stranger).call('getIntakeQuestions', {
      params: { diagnosticId: randomUUID() },
    });
    expect(hidden.ok).toBe(false);
    expect(unknown.ok).toBe(false);
    if (hidden.ok || unknown.ok) return;
    expect(classifyFailure(hidden.failure)).toBe('not_found');
    expect(hidden.failure).toMatchObject({ kind: 'api', status: 404 });
    expect(JSON.stringify(hidden.failure.kind === 'api' ? hidden.failure.code : '')).toBe(
      JSON.stringify(unknown.failure.kind === 'api' ? unknown.failure.code : ''),
    );
    const anonymous = await clientFor(undefined).call('getIntakeQuestions', {
      params: { diagnosticId: made.data.diagnostic_case_id },
    });
    expect(!anonymous.ok && classifyFailure(anonymous.failure)).toBe('session_expired');
  });

  test('AC-03: the same create sent twice with one key makes one case', async () => {
    const client = clientFor(owner.principal);
    const key = randomUUID();
    const before = await caseCount();
    const one = await client.call('createDiagnosticCase', {
      body: { property_id: propertyId },
      idempotencyKey: key,
    });
    const two = await client.call('createDiagnosticCase', {
      body: { property_id: propertyId },
      idempotencyKey: key,
    });
    expect(one.ok && two.ok).toBe(true);
    if (!one.ok || !two.ok) return;
    expect(two.data.diagnostic_case_id).toBe(one.data.diagnostic_case_id);
    expect(two.replayed).toBe(true);
    expect(await caseCount()).toBe(before + 1);
  });

  test('AC-09: a principal with no grant on the property is refused on create and nothing is written', async () => {
    const before = await caseCount();
    const refused = await clientFor(stranger).call('createDiagnosticCase', {
      body: { property_id: propertyId },
      idempotencyKey: randomUUID(),
    });
    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(classifyFailure(refused.failure)).toBe('forbidden');
    expect(await caseCount()).toBe(before);
  });

  describe('A-18: the server safety check before the camera opens', () => {
    const scriptDecision = (outcome: 'allow' | 'review' | 'deny') => {
      a().diagnosis.safety.script({
        policyName: 'diagnosis.safety-check',
        policyVersion: 'v1',
        outcome,
        reasonCodes: ['E2E_SCRIPTED'],
      });
    };
    const count = async (sql: string, params: string[] = []): Promise<number> =>
      Number((await a().admin.rows<{ n: string }>(sql, params))[0]?.n);
    const checksOf = (caseId: string) =>
      count('SELECT count(*) AS n FROM diagnosis.safety_checks WHERE diagnostic_case_id = $1', [
        caseId,
      ]);
    const auditDenied = (caseId: string) =>
      count(
        "SELECT count(*) AS n FROM platform.audit_events WHERE action = 'diagnostic-case.safety-check-denied' AND resource_id = $1",
        [caseId],
      );
    const media = {
      content_type: 'video/mp4',
      size_bytes: 500,
      purpose: 'diagnostic_original',
    } as const;

    async function draft() {
      const client = clientFor(owner.principal);
      const made = await client.call('createDiagnosticCase', {
        body: { property_id: propertyId },
        idempotencyKey: randomUUID(),
      });
      if (!made.ok) throw new Error('create failed');
      return { client, caseId: made.data.diagnostic_case_id, version: made.data.version };
    }
    const check = (client: ApiClient, caseId: string) =>
      client.call('checkCaseSafety', {
        params: { diagnosticId: caseId },
        body: {},
        idempotencyKey: randomUUID(),
      });
    const upload = (client: ApiClient, caseId: string) =>
      client.call('requestMediaUpload', {
        params: { diagnosticId: caseId },
        body: media,
        idempotencyKey: randomUUID(),
      });

    test('review (no active policy) is an outcome, changes no case, stores no safety check, writes no audit row', async () => {
      a().diagnosis.safety.script(new AppError(POLICY_UNRESOLVED));
      const { client, caseId, version } = await draft();
      const answered = await client.call('recordIntakeAnswer', {
        params: { diagnosticId: caseId },
        body: { expected_version: version, question_key: 'q', answer: 'SECRET-ANSWER-TEXT' },
        idempotencyKey: randomUUID(),
      });
      expect(answered.ok).toBe(true);
      const result = await check(client, caseId);
      expect(result.ok && result.data.safety_check).toMatchObject({
        outcome: 'review',
        allows_result: false,
      });
      expect(await checksOf(caseId)).toBe(0);
      expect(await auditDenied(caseId)).toBe(0);
      const read = await client.call('getDiagnosticCase', { params: { diagnosticId: caseId } });
      expect(read.ok && [read.data.status, read.data.version]).toEqual(['DRAFT', 2]);
    });

    test('the check reads counts and the property scope, never an answer', async () => {
      a().diagnosis.safety.script(new AppError(POLICY_UNRESOLVED));
      const { client, caseId } = await draft();
      await check(client, caseId);
      const request = a().diagnosis.safety.requests.at(-1);
      expect(Object.keys(request?.context as object).sort()).toEqual([
        'audioPresent',
        'intakeAnswerCount',
        'mediaAssetCount',
        'propertyContextVersion',
      ]);
    });

    test('deny: one audit row with identifiers and the outcome only, no safety check row, case still a draft', async () => {
      scriptDecision('deny');
      const { client, caseId, version } = await draft();
      await client.call('recordIntakeAnswer', {
        params: { diagnosticId: caseId },
        body: { expected_version: version, question_key: 'q', answer: 'SECRET-ANSWER-TEXT' },
        idempotencyKey: randomUUID(),
      });
      const result = await check(client, caseId);
      expect(result.ok && result.data.safety_check.outcome).toBe('deny');
      expect(await auditDenied(caseId)).toBe(1);
      expect(await checksOf(caseId)).toBe(0);
      const rows = await a().admin.rows<{ row: string }>(
        "SELECT row_to_json(e)::text AS row FROM platform.audit_events e WHERE action = 'diagnostic-case.safety-check-denied' AND resource_id = $1",
        [caseId],
      );
      expect(rows).toHaveLength(1);
      expect(rows[0]?.row).not.toContain('SECRET-ANSWER-TEXT');
      const read = await client.call('getDiagnosticCase', { params: { diagnosticId: caseId } });
      expect(read.ok && read.data.status).toBe('DRAFT');
    });

    test('a stop is not client-only: RequestMediaUpload refuses a deny with a stable code and writes nothing', async () => {
      a().diagnosis.consent.grant(owner.userId);
      scriptDecision('deny');
      const { client, caseId } = await draft();
      const before = await count('SELECT count(*) AS n FROM diagnosis.media_assets');
      const audits = await count('SELECT count(*) AS n FROM platform.audit_events');
      const refused = await upload(client, caseId);
      expect(refused.ok).toBe(false);
      if (refused.ok) return;
      expect(refused.failure).toMatchObject({
        kind: 'api',
        status: 422,
        code: 'DIAGNOSIS_SAFETY_CHECK_DENIED',
      });
      expect(await count('SELECT count(*) AS n FROM diagnosis.media_assets')).toBe(before);
      expect(await count('SELECT count(*) AS n FROM platform.audit_events')).toBe(audits);
    });

    test('a replay of an earlier request returns the link it already issued, and a new request is refused', async () => {
      a().diagnosis.consent.grant(owner.userId);
      scriptDecision('allow');
      const { client, caseId } = await draft();
      const send = (idempotencyKey: string) =>
        client.call('requestMediaUpload', {
          params: { diagnosticId: caseId },
          body: media,
          idempotencyKey,
        });
      const key = randomUUID();
      const first = await send(key);
      expect(first.ok).toBe(true);
      scriptDecision('deny');
      const replay = await send(key);
      if (!first.ok || !replay.ok) throw new Error('both must succeed');
      expect(replay.data).toEqual(first.data);
      const fresh = await send(randomUUID());
      expect(fresh.ok).toBe(false);
      if (fresh.ok) return;
      expect(fresh.failure).toMatchObject({ code: 'DIAGNOSIS_SAFETY_CHECK_DENIED' });
    });

    test('review and no active policy do not refuse the upload link', async () => {
      a().diagnosis.consent.grant(owner.userId);
      for (const script of [
        () => {
          scriptDecision('review');
        },
        () => {
          a().diagnosis.safety.script(new AppError(POLICY_UNRESOLVED));
        },
      ]) {
        script();
        const { client, caseId } = await draft();
        const asked = await upload(client, caseId);
        expect(asked.ok).toBe(true);
        expect(await checksOf(caseId)).toBe(0);
      }
    });

    test('a port failure fails closed with the retryable code, for the check and for the link, nothing written', async () => {
      a().diagnosis.consent.grant(owner.userId);
      a().diagnosis.safety.script(new Error('policy down'));
      const { client, caseId } = await draft();
      const assets = await count('SELECT count(*) AS n FROM diagnosis.media_assets');
      for (const attempt of [check(client, caseId), upload(client, caseId)]) {
        const failed = await attempt;
        expect(failed.ok).toBe(false);
        if (failed.ok) continue;
        expect(failed.failure).toMatchObject({
          kind: 'api',
          status: 503,
          code: 'DIAGNOSIS_SAFETY_POLICY_UNAVAILABLE',
          retryable: true,
        });
      }
      expect(await count('SELECT count(*) AS n FROM diagnosis.media_assets')).toBe(assets);
      expect(await checksOf(caseId)).toBe(0);
    });

    test('the submit stays the final record: after a deny at the check, an allow at the submit is the one stored row', async () => {
      scriptDecision('deny');
      const { client, caseId, version } = await draft();
      await check(client, caseId);
      scriptDecision('allow');
      const sent = await client.call('submitDiagnosticCase', {
        params: { diagnosticId: caseId },
        body: { expected_version: version },
        idempotencyKey: randomUUID(),
      });
      expect(sent.ok && sent.data.safety_check.outcome).toBe('allow');
      expect(await checksOf(caseId)).toBe(1);
      const later = await check(client, caseId);
      expect(!later.ok && later.failure).toMatchObject({ code: 'DIAGNOSIS_CASE_NOT_EDITABLE' });
    });

    test('a retried check with one key is replayed (AC-03 for the check)', async () => {
      scriptDecision('deny');
      const { client, caseId } = await draft();
      const key = randomUUID();
      const send = () =>
        client.call('checkCaseSafety', {
          params: { diagnosticId: caseId },
          body: {},
          idempotencyKey: key,
        });
      const one = await send();
      const two = await send();
      expect(one.ok && two.ok).toBe(true);
      expect(two.ok && two.replayed).toBe(true);
      expect(await auditDenied(caseId)).toBe(1);
    });
  });
});
