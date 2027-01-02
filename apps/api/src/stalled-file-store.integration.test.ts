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
      serviceExecution: {
        // as the bootstrap composes them: a command never needs a second connection of its own pool
        portsOnDecisionPool: true,
        objectStore: bucket.store,
        evidenceLimits: { allowedContentTypes: ['image/jpeg'], maxSizeBytes: 1_000 },
      },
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

  /** A job in progress with one completion photo in the store, not confirmed. */
  async function uploadedPhoto(
    technicianId: string,
  ): Promise<{ workOrderId: string; evidenceId: string }> {
    const [request, candidate, assignment, workOrderId] = [
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
    ];
    await world.sql(
      `INSERT INTO fulfillment.service_requests
         (id, requested_at, requester_user_id, property_id, diagnostic_case_id, trade_code, postal_code, state)
       VALUES ($1, now(), $2, $3, $4, 'PLUMBING', '77406', 'ASSIGNED')`,
      [request, owner().userId, String(fixtures?.propertyId), randomUUID()],
    );
    await world.sql(
      `INSERT INTO fulfillment.match_candidates
         (id, service_request_id, technician_id, eligibility_result, eligibility_evaluated_at)
       VALUES ($1, $2, $3, 'ELIGIBLE', now() - interval '1 minute')`,
      [candidate, request, technicianId],
    );
    await world.sql(
      `INSERT INTO fulfillment.assignments
         (id, match_candidate_id, service_request_id, technician_id, assigned_at)
       VALUES ($1, $2, $3, $4, now())`,
      [assignment, candidate, request, technicianId],
    );
    await world.sql(
      `INSERT INTO service.work_orders (id, service_request_id, assignment_id, technician_id, state)
       VALUES ($1, $2, $3, $4, 'IN_PROGRESS')`,
      [workOrderId, request, assignment, technicianId],
    );
    const asked = await world.post(
      company.tech,
      'requestCompletionEvidenceUpload',
      `/technician/work-orders/${workOrderId}/evidence`,
      { evidence_kind: 'AFTER', content_type: 'image/jpeg', size_bytes: 100 },
    );
    expect([asked.status, asked.code]).toEqual([201, undefined]);
    await put(uploadLinkOf(asked.data.upload as Record<string, unknown>), 100);
    return { workOrderId, evidenceId: (asked.data.evidence as { id: string }).id };
  }

  test("a technician's completion photos: the requests end, no photo counts as proof, everybody else is still served, and the same requests succeed later", async () => {
    const technicianId = randomUUID();
    await world.sql(
      "INSERT INTO supply.technicians (id, contractor_id, user_id, status) VALUES ($1, $2, $3, 'ACTIVE')",
      [technicianId, company.id, company.tech.userId],
    );
    const photos = [await uploadedPhoto(technicianId), await uploadedPhoto(technicianId)];
    const keys = photos.map(() => randomUUID());
    const confirmAll = async () =>
      (
        await Promise.all(
          photos.map(({ workOrderId, evidenceId }, i) =>
            a().call({
              operationId: 'attachCompletionEvidence',
              method: 'POST',
              path: `/api/v1/technician/work-orders/${workOrderId}/evidence/${evidenceId}/attach`,
              principal: company.tech.principal,
              body: {},
              key: keys[i] ?? '',
            }),
          ),
        )
      ).map((r) => [r.status, r.code]);
    /** What the confirmations wrote: photos that count as proof, and their audit rows. */
    const proof = async () => {
      const [row] = await a().admin.rows<{ verified: string; audits: string }>(
        `SELECT (SELECT count(*) FROM service.completion_evidence
                  WHERE work_order_id = ANY ($1::uuid[]) AND verified_at IS NOT NULL) AS verified,
                (SELECT count(*) FROM platform.audit_events
                  WHERE resource_id = ANY ($1::text[])
                    AND action = 'work-order.evidence.attach') AS audits`,
        [`{${photos.map((photo) => photo.workOrderId).join(',')}}`],
      );
      return [Number(row?.verified), Number(row?.audits)];
    };
    b().mode = 'silent';
    expect(await confirmAll()).toEqual([
      [503, 'API_REQUEST_TIMEOUT'],
      [503, 'API_REQUEST_TIMEOUT'],
    ]);

    // the store is still silent: as many stalled requests as the pool has connections, none kept
    const read = await a().call({
      operationId: 'listMyWorkOrders',
      method: 'GET',
      path: `/api/v1/technician/contractors/${company.id}/work-orders`,
      principal: company.tech.principal,
    });
    expect([read.status, read.code]).toEqual([200, undefined]);
    expect(await heldTransactions()).toBe(0);
    expect(b().waiting()).toBe(0);
    expect(await proof()).toEqual([0, 0]);

    b().mode = 'answering';
    expect(await confirmAll()).toEqual([
      [200, undefined],
      [200, undefined],
    ]);
    expect(await proof()).toEqual([2, 2]);
  }, 60_000);
});
