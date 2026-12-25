import { randomUUID } from 'node:crypto';

import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import {
  type BucketStandIn,
  type UploadLink,
  putFile as put,
  startBucketStandIn,
  uploadLinkOf,
} from './test-support/bucket-stand-in.js';
import { type DiagnosisActors, setUpDiagnosisActors } from './test-support/diagnosis-actors.js';
import { type IdentityApi, type Principal, startIdentityApi } from './test-support/identity-api.js';
import { type Company, SupplyWorld } from './test-support/supply-world.js';

/**
 * FIX-PROD-004 Part 2: file storage that fails, rehearsed over the real HTTP pipeline, the real R2
 * adapter and PostgreSQL (`docs/runbooks/r2-upload-failure.md`). Only the bucket behind the address
 * is a stand-in on `127.0.0.1`: no real storage is reached. The links live a few seconds here so
 * that they can expire. A store that never answers is drilled in `stalled-file-store.integration`.
 */
const LINK_SECONDS = 3;

describe('FIX-PROD-004 Part 2: file storage fails', () => {
  let api: IdentityApi | undefined;
  let bucket: BucketStandIn | undefined;
  let fixtures: DiagnosisActors | undefined;
  let world: SupplyWorld;
  let company: Company;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  const b = (): BucketStandIn => {
    if (bucket === undefined) throw new Error('bucket not started');
    return bucket;
  };
  const owner = (): { readonly principal: Principal; readonly userId: string } => {
    const actor = fixtures?.actors.owner;
    if (actor?.principal === undefined || actor.userId === undefined) throw new Error('no owner');
    return { principal: actor.principal, userId: actor.userId };
  };

  beforeAll(async () => {
    bucket = await startBucketStandIn({ linkSeconds: LINK_SECONDS });
    api = await startIdentityApi({ objectStore: bucket.store });
    fixtures = await setUpDiagnosisActors(a());
    a().diagnosis.consent.grant(owner().userId);
    world = new SupplyWorld(a());
    await world.start();
    company = await world.company();
  }, 180_000);
  afterAll(async () => {
    await bucket?.close();
    await api?.close();
  });
  beforeEach(() => {
    b().mode = 'answering';
  });

  const expired = () => new Promise((resolve) => setTimeout(resolve, LINK_SECONDS * 1000 + 250));

  const newCase = async (): Promise<string> => {
    const made = await a().call({
      operationId: 'createDiagnosticCase',
      method: 'POST',
      path: '/api/v1/diagnostics',
      principal: owner().principal,
      body: { property_id: fixtures?.propertyId },
    });
    expect(made.status).toBe(201);
    return String(made.data.diagnostic_case_id);
  };
  const askUpload = async (caseId: string): Promise<{ assetId: string; link: UploadLink }> => {
    const asked = await a().call({
      operationId: 'requestMediaUpload',
      method: 'POST',
      path: `/api/v1/diagnostics/${caseId}/media/upload-requests`,
      principal: owner().principal,
      body: { content_type: 'video/mp4', size_bytes: 500, purpose: 'diagnostic_original' },
    });
    expect([asked.status, asked.code]).toEqual([201, undefined]);
    return { assetId: String(asked.data.asset_id), link: uploadLinkOf(asked.data) };
  };
  const confirm = (caseId: string, assetId: string, key: string = randomUUID()) =>
    a().call({
      operationId: 'confirmMediaUpload',
      method: 'POST',
      path: `/api/v1/diagnostics/${caseId}/media/${assetId}/confirm`,
      principal: owner().principal,
      body: {},
      key,
    });
  /**
   * The same request past the harness, which refuses a code the operation does not publish:
   * `PROVIDER_UNAVAILABLE` is one (finding of the FIX-PROD-004 plan, section 5).
   */
  const confirmWhileDown = async (caseId: string, assetId: string, key: string) => {
    const response = await fetch(
      `${a().base}/api/v1/diagnostics/${caseId}/media/${assetId}/confirm`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${owner().principal.token}`,
          'content-type': 'application/json',
          'idempotency-key': key,
        },
        body: '{}',
      },
    );
    const { error } = (await response.json()) as { error?: { code: string; retryable: boolean } };
    return { status: response.status, code: error?.code, retryable: error?.retryable };
  };
  /** The stored row, and how often the upload was announced to the media jobs. */
  const facts = async (caseId: string, assetId: string) => {
    const [row] = await a().admin.rows<{ status: string; verified: boolean }>(
      `SELECT processing_status AS status, verified_at IS NOT NULL AS verified
         FROM diagnosis.media_assets WHERE id = $1`,
      [assetId],
    );
    const announced = (await readOutboxEvents(a().database, { aggregateId: caseId })).filter(
      (event) =>
        event.event_type.endsWith('media_uploaded') &&
        (event.payload_json as { media_asset_id?: string }).media_asset_id === assetId,
    ).length;
    return { status: row?.status, verified: row?.verified, announced };
  };
  const WAITING = { status: 'PENDING_UPLOAD', verified: false, announced: 0 };
  const STORED = { status: 'UPLOADED', verified: true, announced: 1 };

  test('storage is down: an upload that landed is not confirmed, and the same request confirms it once afterwards', async () => {
    const caseId = await newCase();
    const { assetId, link } = await askUpload(caseId);
    expect(await put(link, 500)).toBe(200);
    b().mode = 'down';
    const key = randomUUID();
    expect(await confirmWhileDown(caseId, assetId, key)).toEqual({
      status: 503,
      code: 'PROVIDER_UNAVAILABLE',
      retryable: true,
    });
    expect(await facts(caseId, assetId)).toEqual(WAITING);
    // what does not need the bucket goes on: the case is read and a further link is signed
    expect((await askUpload(caseId)).assetId).not.toBe(assetId);

    b().mode = 'answering';
    expect((await confirm(caseId, assetId, key)).status).toBe(200);
    expect((await confirm(caseId, assetId, key)).status).toBe(200);
    expect((await confirm(caseId, assetId)).status).toBe(200);
    expect(await facts(caseId, assetId)).toEqual(STORED);
  }, 60_000);

  test('the file never arrived: it is not confirmed; an expired link takes nothing, and a new link works', async () => {
    const caseId = await newCase();
    const first = await askUpload(caseId);
    const missing = await confirm(caseId, first.assetId);
    expect([missing.status, missing.code]).toEqual([409, 'DIAGNOSIS_MEDIA_NOT_UPLOADED']);
    await expired();
    expect(await put(first.link, 500)).toBe(403);
    expect((await confirm(caseId, first.assetId)).code).toBe('DIAGNOSIS_MEDIA_NOT_UPLOADED');
    expect(await facts(caseId, first.assetId)).toEqual(WAITING);

    const second = await askUpload(caseId);
    expect(await put(second.link, 500)).toBe(200);
    // the same key takes no second object, so nothing can replace a file somebody relies on
    expect(await put(second.link, 500)).toBe(412);
    expect((await confirm(caseId, second.assetId)).status).toBe(200);
    expect(await facts(caseId, second.assetId)).toEqual(STORED);
  }, 60_000);

  test("a reviewer's document link: expired or during an outage it opens nothing; a new link opens the document", async () => {
    const credential = await world.credential(company, null);
    const asked = await world.post(
      company.admin,
      'requestCredentialEvidenceUpload',
      `/credentials/${credential.id}/evidence-uploads`,
      { content_type: 'application/pdf', size_bytes: 100 },
    );
    expect(await put(uploadLinkOf(asked.data), 100)).toBe(200);
    const path = `/credentials/${credential.id}/evidence-uploads/${String(asked.data.evidence_id)}/confirm`;
    expect((await world.post(company.admin, 'confirmCredentialEvidenceUpload', path)).status).toBe(
      200,
    );
    const readLink = async (): Promise<string> => {
      const read = await world.get(
        world.reviewer,
        'getCredentialEvidence',
        `/manage/credentials/${credential.id}/evidence`,
      );
      expect([read.status, read.code]).toEqual([200, undefined]);
      return (read.data.evidence as { read_url: string }[])[0]?.read_url ?? '';
    };
    const old = await readLink();
    expect((await fetch(old)).status).toBe(200);
    b().mode = 'down';
    expect((await fetch(old)).status).toBe(503);
    b().mode = 'answering';
    await expired();
    expect((await fetch(old)).status).toBe(403);
    const opened = await fetch(await readLink());
    expect([opened.status, (await opened.arrayBuffer()).byteLength]).toEqual([200, 100]);
  }, 60_000);
});
