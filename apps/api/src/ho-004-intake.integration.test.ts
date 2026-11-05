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
  let owner: { principal: Principal; householdId: string };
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
});
