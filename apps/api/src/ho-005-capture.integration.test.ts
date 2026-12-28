import { randomUUID } from 'node:crypto';

import { type ApiClient, classifyFailure, createApiClient } from '@fixora/api-client';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { createPropertyCall, grantHousehold, homeowner } from './test-support/home-api.js';
import { TEST_MEDIA_LIMITS } from './test-support/diagnosis-api.js';
import { type IdentityApi, type Principal, startIdentityApi } from './test-support/identity-api.js';

/**
 * FIX-HO-005 through the real pipeline and PostgreSQL with the generated `@fixora/api-client`, as
 * the capture screen uses it: the capture requirements (A-23), the consent gate, the people-in-frame
 * confirmation, resume by abandon (no duplicate asset), a mismatch that is never received, the
 * submit as the last step and once, and the stop that refuses the upload link.
 */
describe('FIX-HO-005: capture and upload through @fixora/api-client', () => {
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

  async function newCase(): Promise<{ client: ApiClient; caseId: string; version: number }> {
    const client = clientFor(owner.principal);
    const made = await client.call('createDiagnosticCase', {
      body: { property_id: propertyId },
      idempotencyKey: randomUUID(),
    });
    if (!made.ok) throw new Error('create failed');
    return { client, caseId: made.data.diagnostic_case_id, version: made.data.version };
  }

  const request = (
    client: ApiClient,
    caseId: string,
    over: Partial<{
      content_type: string;
      size_bytes: number;
      purpose: 'diagnostic_original' | 'diagnostic_audio';
    }> = {},
  ) =>
    client.call('requestMediaUpload', {
      params: { diagnosticId: caseId },
      body: {
        content_type: 'video/mp4',
        size_bytes: 1000,
        purpose: 'diagnostic_original',
        ...over,
      },
      idempotencyKey: randomUUID(),
    });

  const code = (outcome: {
    ok: boolean;
    failure?: { kind: string; code?: string };
  }): string | undefined => (outcome.failure?.kind === 'api' ? outcome.failure.code : undefined);

  test('A-23: the capture requirements are the server limits and placeholder wording, a hidden 404 for a stranger', async () => {
    const { client, caseId } = await newCase();
    const read = await client.call('getCaptureRequirements', { params: { diagnosticId: caseId } });
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.data.media_limits).toEqual({
      allowed_content_types: [...TEST_MEDIA_LIMITS.allowedContentTypes],
      max_size_bytes: TEST_MEDIA_LIMITS.maxSizeBytes,
      max_assets_per_case: TEST_MEDIA_LIMITS.maxAssetsPerCase,
      max_duration_seconds: null,
    });
    expect(read.data.release_status).toBe('NOT_FOR_RELEASE');
    expect(read.data.consents.map((c) => c.consent_type).sort()).toEqual([
      'audio_narration',
      'media_capture',
    ]);
    // draft wording: each card ends with the one mark (owner decision 2026-12-26)
    for (const text of [
      read.data.consents.at(-1)?.purpose_text,
      read.data.people_in_frame.text,
      read.data.declined_notice,
      read.data.no_evidence_notice,
      read.data.guidance.at(-1)?.text,
    ]) {
      expect(text).toMatch(/ \(Placeholder\)$/);
    }
    const hidden = await clientFor(stranger).call('getCaptureRequirements', {
      params: { diagnosticId: caseId },
    });
    const unknown = await clientFor(stranger).call('getCaptureRequirements', {
      params: { diagnosticId: randomUUID() },
    });
    expect(!hidden.ok && classifyFailure(hidden.failure)).toBe('not_found');
    expect(!unknown.ok && classifyFailure(unknown.failure)).toBe('not_found');
  });

  test('AC-01, AC-02: no link without consent, none after it is withdrawn, audio needs the narration consent', async () => {
    const { client, caseId } = await newCase();
    a().diagnosis.consent.withdraw(owner.userId);
    expect(code(await request(client, caseId))).toBe('DIAGNOSIS_MEDIA_CONSENT_REQUIRED');
    a().diagnosis.consent.grant(owner.userId);
    expect((await request(client, caseId)).ok).toBe(true);
    const audio = await request(client, caseId, {
      content_type: 'audio/mp4',
      purpose: 'diagnostic_audio',
      size_bytes: 500,
    });
    expect(code(audio)).toBe('DIAGNOSIS_MEDIA_CONSENT_REQUIRED');
    a().diagnosis.consent.grant(owner.userId, { audioNarration: true });
    expect(
      (
        await request(client, caseId, {
          content_type: 'audio/mp4',
          purpose: 'diagnostic_audio',
          size_bytes: 500,
        })
      ).ok,
    ).toBe(true);
    a().diagnosis.consent.withdraw(owner.userId);
    expect(code(await request(client, caseId))).toBe('DIAGNOSIS_MEDIA_CONSENT_REQUIRED');
  });

  test('AC-03: the people-in-frame confirmation is recorded with the case as an intake answer', async () => {
    const { client, caseId, version } = await newCase();
    const read = await client.call('getCaptureRequirements', { params: { diagnosticId: caseId } });
    if (!read.ok) throw new Error('read failed');
    const key = read.data.people_in_frame.confirmation_key;
    const done = await client.call('recordIntakeAnswer', {
      params: { diagnosticId: caseId },
      body: { expected_version: version, question_key: key, answer: true },
      idempotencyKey: randomUUID(),
    });
    expect(done.ok).toBe(true);
    const reread = await client.call('getDiagnosticCase', { params: { diagnosticId: caseId } });
    expect(reread.ok && reread.data.intake_answers).toContainEqual({
      question_key: key,
      answer: true,
    });
  });

  test('AC-05, AC-06: a replaced link leaves one verified asset; a mismatch is rejected and never received', async () => {
    a().diagnosis.consent.grant(owner.userId);
    const { client, caseId } = await newCase();
    // the first link is abandoned (expired or failed); the second is used
    const first = await request(client, caseId);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const abandoned = await client.call('abandonMediaUpload', {
      params: { diagnosticId: caseId, assetId: first.data.asset_id },
      body: {},
      idempotencyKey: randomUUID(),
    });
    expect(abandoned.ok && abandoned.data.processing_status).toBe('REJECTED');
    // a mismatch: the object stored is not the size the link was signed for
    const second = await request(client, caseId);
    if (!second.ok) throw new Error('request failed');
    const stored = a()
      .diagnosis.store.issued()
      .filter((l) => l.method === 'PUT')
      .at(-1);
    expect(stored).toBeDefined();
    a().diagnosis.store.put(stored?.key ?? '', { contentType: 'video/mp4', sizeBytes: 999 });
    const mismatch = await client.call('confirmMediaUpload', {
      params: { diagnosticId: caseId, assetId: second.data.asset_id },
      body: {},
      idempotencyKey: randomUUID(),
    });
    expect(mismatch.ok).toBe(true);
    if (!mismatch.ok) return;
    expect(mismatch.data.verified).toBe(false);
    expect(mismatch.data.rejection).toBe('DIAGNOSIS_MEDIA_MISMATCH');
    // the retry is a new asset, and it verifies
    const third = await request(client, caseId);
    if (!third.ok) throw new Error('request failed');
    const key =
      a()
        .diagnosis.store.issued()
        .filter((l) => l.method === 'PUT')
        .at(-1)?.key ?? '';
    a().diagnosis.store.put(key, { contentType: 'video/mp4', sizeBytes: 1000 });
    const confirmed = await client.call('confirmMediaUpload', {
      params: { diagnosticId: caseId, assetId: third.data.asset_id },
      body: {},
      idempotencyKey: randomUUID(),
    });
    expect(confirmed.ok && confirmed.data.verified).toBe(true);
    const read = await client.call('getDiagnosticCase', { params: { diagnosticId: caseId } });
    if (!read.ok) throw new Error('read failed');
    expect(read.data.media.filter((m) => m.verified)).toHaveLength(1);
    expect(
      read.data.media.filter((m) => !m.verified && m.processing_status !== 'REJECTED'),
    ).toHaveLength(0);
  });

  test('submit is last: refused while an asset is unfinished, accepted once, and a retry with the same key replays', async () => {
    a().diagnosis.consent.grant(owner.userId);
    const { client, caseId } = await newCase();
    const link = await request(client, caseId);
    if (!link.ok) throw new Error('request failed');
    const read = await client.call('getDiagnosticCase', { params: { diagnosticId: caseId } });
    if (!read.ok) throw new Error('read failed');
    const refused = await client.call('submitDiagnosticCase', {
      params: { diagnosticId: caseId },
      body: { expected_version: read.data.version },
      idempotencyKey: randomUUID(),
    });
    expect(code(refused)).toBe('DIAGNOSIS_MEDIA_UNVERIFIED');
    await client.call('abandonMediaUpload', {
      params: { diagnosticId: caseId, assetId: link.data.asset_id },
      body: {},
      idempotencyKey: randomUUID(),
    });
    const fresh = await client.call('getDiagnosticCase', { params: { diagnosticId: caseId } });
    if (!fresh.ok) throw new Error('read failed');
    const key = randomUUID();
    const send = () =>
      client.call('submitDiagnosticCase', {
        params: { diagnosticId: caseId },
        body: { expected_version: fresh.data.version },
        idempotencyKey: key,
      });
    const one = await send();
    const two = await send();
    expect(one.ok && two.ok).toBe(true);
    if (!one.ok || !two.ok) return;
    expect(two.replayed).toBe(true);
    expect(two.data.status).toBe(one.data.status);
    expect(one.data.status).toBe('SUBMITTED');
    // after the submit no asset can be added
    expect(code(await request(client, caseId))).toBe('DIAGNOSIS_CASE_NOT_EDITABLE');
  });

  test('the upload link is refused on a server deny, and the refusal is the stable stop code', async () => {
    a().diagnosis.consent.grant(owner.userId);
    const { client, caseId } = await newCase();
    a().diagnosis.safety.script({
      policyName: 'diagnosis.safety-check',
      policyVersion: 'v1',
      outcome: 'deny',
      reasonCodes: ['TEST'],
    });
    expect(code(await request(client, caseId))).toBe('DIAGNOSIS_SAFETY_CHECK_DENIED');
  });
});
