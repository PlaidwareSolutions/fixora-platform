import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import {
  type BucketStandIn,
  type UploadLink,
  putFile,
  startBucketStandIn,
  uploadLinkOf,
} from './test-support/bucket-stand-in.js';
import { type DiagnosisActors, setUpDiagnosisActors } from './test-support/diagnosis-actors.js';
import { type IdentityApi, type Principal, startIdentityApi } from './test-support/identity-api.js';
import { type Company, SupplyWorld } from './test-support/supply-world.js';

/**
 * A file store that takes a request and never answers (FIX-PROD-004, `docs/runbooks/r2-upload-failure.md`).
 * An upload is confirmed inside the request's transaction, so the question to the store must end
 * with the request's deadline: a question that goes on keeps the transaction and its database
 * connection, and a few of them take every connection of the API away from everybody else.
 *
 * The real HTTP pipeline, the real R2 adapter against a loopback bucket, PostgreSQL. The request
 * pool is as small as the number of stalled requests, so the harm shows at once.
 */
const POOL = 2;
/** Long enough for an ordinary request on a busy machine, which has the same time limit. */
const DEADLINE_MS = 5_000;

describe('a file store that never answers', () => {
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
    bucket = await startBucketStandIn();
    api = await startIdentityApi({
      objectStore: bucket.store,
      requestPool: { max: POOL },
      requestTimeoutMs: DEADLINE_MS,
    });
    fixtures = await setUpDiagnosisActors(a());
    a().diagnosis.consent.grant(owner().userId);
    world = new SupplyWorld(a());
    await world.start();
    company = await world.company();
  }, 180_000);
  afterAll(async () => {
    // the bucket first: an answer it still owes would hold the close of the API
    await bucket?.close();
    await api?.close();
  });
  beforeEach(() => {
    b().mode = 'answering';
  });

  const put = async (link: UploadLink, size: number): Promise<void> => {
    expect(await putFile(link, size)).toBe(200);
  };

  /** `count` questions have reached the silent store. */
  const stalled = async (count: number): Promise<void> => {
    await expect.poll(() => b().waiting(), { timeout: DEADLINE_MS }).toBe(count);
  };

  /** Transactions of the test database that wait for their program: a held connection. */
  const heldTransactions = async (): Promise<number> => {
    const [row] = await a().admin.rows<{ n: string }>(
      `SELECT count(*) AS n FROM pg_stat_activity
        WHERE datname = current_database() AND state LIKE 'idle in transaction%'`,
    );
    return Number(row?.n);
  };

  /** A case with one uploaded video, ready to be confirmed. */
  async function uploadedVideo(): Promise<{ caseId: string; assetId: string }> {
    const path = '/api/v1/diagnostics';
    const { principal } = owner();
    const made = await a().call({
      operationId: 'createDiagnosticCase',
      method: 'POST',
      path,
      principal,
      body: { property_id: fixtures?.propertyId },
    });
    expect(made.status).toBe(201);
    const caseId = String(made.data.diagnostic_case_id);
    const asked = await a().call({
      operationId: 'requestMediaUpload',
      method: 'POST',
      path: `${path}/${caseId}/media/upload-requests`,
      principal,
      body: { content_type: 'video/mp4', size_bytes: 500, purpose: 'diagnostic_original' },
    });
    expect([asked.status, asked.code]).toEqual([201, undefined]);
    await put(uploadLinkOf(asked.data), 500);
    return { caseId, assetId: String(asked.data.asset_id) };
  }
  const confirmVideo = (video: { caseId: string; assetId: string }, key: string) =>
    a().call({
      operationId: 'confirmMediaUpload',
      method: 'POST',
      path: `/api/v1/diagnostics/${video.caseId}/media/${video.assetId}/confirm`,
      principal: owner().principal,
      body: {},
      key,
    });
  const verified = async (table: string, id: string): Promise<boolean> => {
    const [row] = await a().admin.rows<{ done: boolean }>(
      `SELECT verified_at IS NOT NULL AS done FROM ${table} WHERE id = $1`,
      [id],
    );
    if (row === undefined) throw new Error('no such upload');
    return row.done;
  };

  /** What a confirmation writes: the case's version, its events and its audit rows. */
  const saved = async (caseId: string) => {
    const [row] = await a().admin.rows<{ version: number; events: string; audits: string }>(
      `SELECT version,
              (SELECT count(*) FROM platform.outbox_events WHERE aggregate_id = c.id) AS events,
              (SELECT count(*) FROM platform.audit_events WHERE resource_id = c.id::text) AS audits
         FROM diagnosis.diagnostic_cases c WHERE id = $1`,
      [caseId],
    );
    return row;
  };

  test("a homeowner's video: the request ends, nothing is verified, everybody else is still served, and the same request succeeds later", async () => {
    const videos = [await uploadedVideo(), await uploadedVideo()];
    const keys = videos.map(() => randomUUID());
    b().mode = 'silent';
    const answers = await Promise.all(videos.map((v, i) => confirmVideo(v, keys[i] ?? '')));
    expect(answers.map((r) => [r.status, r.code])).toEqual([
      [503, 'API_REQUEST_TIMEOUT'],
      [503, 'API_REQUEST_TIMEOUT'],
    ]);

    // the store is still silent: as many stalled requests as the pool has connections, none kept
    const read = await a().call({
      operationId: 'getDiagnosticCase',
      method: 'GET',
      path: `/api/v1/diagnostics/${videos[0]?.caseId ?? ''}`,
      principal: owner().principal,
    });
    expect([read.status, read.code]).toEqual([200, undefined]);
    expect(await heldTransactions()).toBe(0);
    expect(b().waiting()).toBe(0);
    for (const v of videos) {
      expect(await verified('diagnosis.media_assets', v.assetId)).toBe(false);
    }

    b().mode = 'answering';
    for (const [i, v] of videos.entries()) {
      const again = await confirmVideo(v, keys[i] ?? '');
      expect([again.status, again.data.verified]).toEqual([200, true]);
      expect(await verified('diagnosis.media_assets', v.assetId)).toBe(true);
    }
  }, 60_000);

  test('a client that leaves while the store is silent: its connection comes back by the time limit, and nothing is saved', async () => {
    const video = await uploadedVideo();
    const confirmedBefore = await saved(video.caseId);
    b().mode = 'silent';
    const client = new AbortController();
    const left = fetch(
      `${a().base}/api/v1/diagnostics/${video.caseId}/media/${video.assetId}/confirm`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${owner().principal.token}`,
          'content-type': 'application/json',
          'idempotency-key': randomUUID(),
        },
        body: '{}',
        signal: client.signal,
      },
    ).then(
      () => 'answered',
      () => 'left',
    );
    await stalled(1);
    expect(await heldTransactions()).toBe(1);
    client.abort();
    expect(await left).toBe('left');

    // the request goes on without its client, and ends with its time limit at the latest
    await expect.poll(heldTransactions, { timeout: DEADLINE_MS + 3_000 }).toBe(0);
    expect(b().waiting()).toBe(0);
    expect(await verified('diagnosis.media_assets', video.assetId)).toBe(false);
    expect(await saved(video.caseId)).toEqual(confirmedBefore);

    b().mode = 'answering';
    expect((await confirmVideo(video, randomUUID())).status).toBe(200);
  }, 60_000);

  test("a contractor's document: the request ends, nothing is verified, no connection is kept, and the upload is confirmed later", async () => {
    const credential = await world.credential(company, null);
    const asked = await world.post(
      company.admin,
      'requestCredentialEvidenceUpload',
      `/credentials/${credential.id}/evidence-uploads`,
      { content_type: 'application/pdf', size_bytes: 100 },
    );
    expect(asked.status).toBe(201);
    await put(uploadLinkOf(asked.data), 100);
    const evidenceId = String(asked.data.evidence_id);
    const confirm = () =>
      world.post(
        company.admin,
        'confirmCredentialEvidenceUpload',
        `/credentials/${credential.id}/evidence-uploads/${evidenceId}/confirm`,
      );
    b().mode = 'silent';
    const refused = await confirm();
    expect([refused.status, refused.code]).toEqual([503, 'API_REQUEST_TIMEOUT']);
    await expect.poll(heldTransactions, { timeout: 3_000 }).toBe(0);
    expect(await verified('supply.evidence_objects', evidenceId)).toBe(false);

    b().mode = 'answering';
    expect((await confirm()).status).toBe(200);
    expect(await verified('supply.evidence_objects', evidenceId)).toBe(true);
  }, 60_000);
});
