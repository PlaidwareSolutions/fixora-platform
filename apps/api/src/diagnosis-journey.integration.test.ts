import { randomUUID } from 'node:crypto';

import { SecretValue } from '@fixora/platform-config';
import { createLogger, createMemorySink, runWithContext } from '@fixora/platform-observability';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { createQueueConnection } from '@fixora/platform-queues';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type DiagnosisActors,
  WORKER_ACTOR,
  ALLOW_CHECK,
  DENY_CHECK,
  registerVersions,
  setUpDiagnosisActors,
  confirmSafetyStatements,
} from './test-support/diagnosis-actors.js';
import {
  type CallResult,
  type IdentityApi,
  type Principal,
  requestLines,
  startIdentityApi,
  testDatabaseUrl,
} from './test-support/identity-api.js';
import {
  type WorkerLine,
  type WorkerProcess,
  createWorkerProcess,
} from './test-support/worker-process.js';

/**
 * FIX-VS-002 Part 1 (the CI half of the Wave 2 exit proof; plan `docs/implementation/FIX-VS-002-plan.md`):
 * the video-first Diagnose journey over the real HTTP pipeline, the real Customer & Identity
 * `Authorizer`, a real PostgreSQL, the real Diagnosis application and routes, and the real
 * `fixora-worker` process (outbox dispatcher, BullMQ, consumer runner and the Trust & Risk
 * `trust-risk.safety-escalated` consumer). Test stand-ins, and only these: the media pipeline (the
 * upload is marked `PROCESSED` the way its worker leaves it) and the AI leg. The AI orchestrator of
 * `apps/ai-worker` cannot be imported here and is not switched on anywhere, so the worker leg runs
 * the same real application commands as the registered AI worker actor, under the correlation of the
 * submit event's outbox row (as `analysis/processor.ts` does), with a scripted fake provider whose
 * answer goes through the domain's strict validator. Part 2 (real provider, Staging, browser) is not
 * here.
 *
 * One correlation identifier is chosen per journey and sent on every HTTP call; the worker leg
 * continues the event's correlation. Evidence: response header and `meta`, audit rows, outbox rows
 * (including those written by the worker leg and the reviewer), the API request log lines and, for
 * the escalation, the real worker's consumer line and the risk finding's own rows.
 *
 * Fail-closed states exercised as such (no value invented): no active safety policy (the real
 * default) holds a case for a person; the question set is the placeholder, not for release; a
 * scripted `allow` is a stand-in for a policy that does not exist and is labelled so; the model,
 * prompt and rule versions are fixtures.
 *
 * Needs `pnpm build` first (the worker runs from `apps/worker/dist/main.js`), `DATABASE_URL` for a
 * dedicated test database and `REDIS_URL`.
 */

const D = '/api/v1/diagnostics';
const M = '/api/v1/manage';
const ANSWER = 'JOURNEY-ANSWER-7f3a91c2';
const NOTE = 'JOURNEY-REVIEWER-NOTE-5b1d';
const SCOPE_TEXT = 'inspect the blower assembly journeyscopemark';
const TEST_CODE = 'TEST_INSPECT_BLOWER';
const CONSUMER = 'trust-risk.safety-escalated';
const GUIDANCE = { guidance_id: 'TEST_GUIDANCE', guidance_version: 1 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function redisUrl(): string {
  const raw = process.env.REDIS_URL;
  if (raw === undefined || raw === '') {
    throw new Error('REDIS_URL must be set; the FIX-VS-002 suite fails closed without it');
  }
  return raw;
}

async function until<T>(
  description: string,
  check: () => Promise<T | undefined | false> | T | undefined | false,
  ms = 20_000,
): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const found = await check();
    if (found !== undefined && found !== false) return found;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${description}`);
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
}

/** A scripted fake of the multimodal provider port: counts calls, answers, fails or returns junk. */
type Behaviour = 'result' | 'safety' | 'throw' | 'malformed';
interface FakeProvider {
  next(behaviour: Behaviour): void;
  readonly calls: () => number;
  analyze(request: {
    readonly evidenceIds: readonly string[];
    readonly propertyContextVersion: number;
  }): { readonly schemaVersion: number; readonly output?: unknown };
}

describe('FIX-VS-002 part 1: video-first Diagnose, server side', () => {
  let api: IdentityApi | undefined;
  let fixtures: DiagnosisActors | undefined;
  let worker: WorkerProcess | undefined;
  let versions: Awaited<ReturnType<typeof registerVersions>> | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  const f = (): DiagnosisActors => {
    if (fixtures === undefined) throw new Error('fixtures not set up');
    return fixtures;
  };
  const w = (): WorkerProcess => {
    if (worker === undefined) throw new Error('worker not created');
    return worker;
  };
  const who = (kind: 'owner' | 'member' | 'stranger' | 'reviewer' | 'staff'): Principal => {
    const principal = f().actors[kind].principal;
    if (principal === undefined) throw new Error(`no ${kind}`);
    return principal;
  };
  /** Every secret-shaped string the suite saw, for the log scan. */
  const secrets: string[] = [];
  /** The signed links exactly as the responses returned them. */
  const responseUrls: string[] = [];

  const queueKeys = async (): Promise<void> => {
    const logger = createLogger({
      identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
      sink: createMemorySink(),
    });
    const connection = createQueueConnection({
      config: { REDIS_URL: new SecretValue(redisUrl()) },
      logger,
    });
    try {
      const keys = await connection.client.keys('fixora:development:queue:*');
      if (keys.length > 0) await connection.client.del(...keys);
    } finally {
      await connection.close();
    }
  };

  beforeAll(async () => {
    await queueKeys();
    api = await startIdentityApi({});
    fixtures = await setUpDiagnosisActors(a());
    versions = await registerVersions(a());
    worker = createWorkerProcess({ databaseUrl: testDatabaseUrl(), redisUrl: redisUrl() });
    await w().start();
  }, 90_000);

  afterAll(async () => {
    try {
      await worker?.stop();
    } finally {
      await api?.close();
      await queueKeys();
    }
  }, 90_000);

  // ---- the journey's helpers -----------------------------------------------------------------

  const provider = (): FakeProvider => {
    const queue: Behaviour[] = [];
    let count = 0;
    return {
      next: (behaviour) => {
        queue.push(behaviour);
      },
      calls: () => count,
      analyze: (request) => {
        count += 1;
        const behaviour = queue.shift() ?? 'result';
        if (behaviour === 'throw') throw new Error('fake provider unavailable');
        if (behaviour === 'malformed') return { schemaVersion: 2 };
        const v = versions;
        if (v === undefined) throw new Error('no versions');
        return {
          schemaVersion: 1,
          output: {
            outcome: behaviour === 'safety' ? 'SAFETY_ESCALATION' : 'RESULT_READY',
            providerKey: v.providerKey,
            modelVersionId: v.modelVersionId,
            promptVersionId: v.promptVersionId,
            ruleVersionId: v.ruleVersionId,
            inputReferences: request.evidenceIds.map((id) => ({ kind: 'media_asset', id })),
            propertyContextVersion: request.propertyContextVersion,
            confidence: 0.8,
          },
        };
      },
    };
  };

  /** One journey: a correlation identifier sent on every call, and every response kept. */
  class Journey {
    readonly corr = randomUUID();
    readonly hops: CallResult[] = [];
    caseId = '';
    reviewId = '';
    version = 0;
    async call(
      operationId: string,
      method: 'GET' | 'POST',
      path: string,
      principal: Principal,
      body?: unknown,
      key?: string,
    ): Promise<CallResult> {
      const done = await a().call({
        operationId,
        method,
        path,
        principal,
        correlationId: this.corr,
        ...(body === undefined ? {} : { body }),
        ...(key === undefined ? {} : { key }),
      });
      this.hops.push(done);
      return done;
    }
    /** A command of the homeowner with the case's current version; keeps `version` current. */
    async cmd(
      operationId: string,
      path: string,
      body: Record<string, unknown> = {},
      principal: Principal = who('owner'),
    ): Promise<CallResult> {
      const done = await this.call(operationId, 'POST', `${D}/${this.caseId}${path}`, principal, {
        expected_version: this.version,
        ...body,
      });
      if (typeof done.data.version === 'number') this.version = done.data.version;
      return done;
    }
    read(operationId: string, path: string, principal: Principal = who('owner')) {
      return this.call(operationId, 'GET', `${D}/${this.caseId}${path}`, principal);
    }
    status() {
      return this.read('getAnalysisStatus', '/analysis-status');
    }
  }

  const ok = (done: CallResult, label: string): CallResult => {
    expect([label, done.status < 300, done.code ?? null]).toEqual([label, true, null]);
    return done;
  };

  /** Intake through submit: the homeowner's half. `policy` is what the safety port will answer. */
  async function homeownerHalf(
    j: Journey,
    policy: typeof ALLOW_CHECK | typeof DENY_CHECK | 'NO_POLICY',
    options: { upload?: boolean } = {},
  ): Promise<{ assetId?: string; submit: CallResult }> {
    const d = a().diagnosis;
    const owner = f().actors.owner;
    const script = (): void => {
      if (policy === 'NO_POLICY') d.safety.scriptNoActivePolicy();
      else d.safety.script(policy);
    };
    // `policy` is what the port answers from here on: for a deny the pre-capture check IS the deny
    // (so the upload link is refused, A-18); for an allow or no-policy case it is that answer
    script();
    const made = ok(
      await j.call('createDiagnosticCase', 'POST', D, who('owner'), {
        property_id: f().propertyId,
      }),
      'create',
    );
    j.caseId = String(made.data.diagnostic_case_id);
    j.version = Number(made.data.version);

    // the questions come from the server: draft wording, refused in Production (OD-W2-03/-04 open)
    const questions = ok(await j.read('getIntakeQuestions', '/intake-questions'), 'questions');
    expect(questions.data.release_status).toBe('NOT_FOR_RELEASE');
    const list = questions.data.questions as {
      question_key: string;
      section: string;
      prompt: string;
    }[];
    expect(new Set(list.map((q) => q.section))).toEqual(new Set(['intake', 'safety']));
    for (const section of ['intake', 'safety']) {
      // the draft mark, once per card (owner decision 2026-12-26)
      const prompts = list.filter((q) => q.section === section).map((q) => q.prompt);
      expect(prompts.filter((p) => p.endsWith(' (Placeholder)'))).toEqual(prompts.slice(-1));
    }
    for (const q of list) {
      ok(
        await j.cmd('recordIntakeAnswer', '/intake-answers', {
          question_key: q.question_key,
          // the safety statements are confirmed as the homeowner app does; anything else needs a person
          answer:
            q.question_key === 'placeholder_issue_description'
              ? ANSWER
              : q.section === 'safety'
                ? true
                : 'no',
        }),
        `answer ${q.question_key}`,
      );
    }
    secrets.push(ANSWER);

    // the pre-capture safety check (A-18) answers what the port says; nothing is claimed beyond it
    const checked = ok(
      await j.call('checkCaseSafety', 'POST', `${D}/${j.caseId}/safety-check`, who('owner'), {}),
      'safety-check',
    );
    expect(checked.data).toHaveProperty('safety_check');
    ok(await j.read('getCaptureRequirements', '/capture-requirements'), 'capture-requirements');

    let assetId: string | undefined;
    const denied = policy !== 'NO_POLICY' && policy.outcome === 'deny';
    if (denied) {
      // a stored deny is a stop: no upload link is issued at all (A-18)
      const stopped = await j.call(
        'requestMediaUpload',
        'POST',
        `${D}/${j.caseId}/media/upload-requests`,
        who('owner'),
        { content_type: 'video/mp4', size_bytes: 500, purpose: 'diagnostic_original' },
      );
      expect([stopped.status, stopped.code]).toEqual([422, 'DIAGNOSIS_SAFETY_CHECK_DENIED']);
    }
    if (!denied && options.upload !== false) {
      const video = { content_type: 'video/mp4', size_bytes: 500, purpose: 'diagnostic_original' };
      // no consent, no upload link
      d.consent.withdraw(owner.userId ?? '');
      const refused = await j.call(
        'requestMediaUpload',
        'POST',
        `${D}/${j.caseId}/media/upload-requests`,
        who('owner'),
        video,
      );
      expect([refused.status, refused.code]).toEqual([403, 'DIAGNOSIS_MEDIA_CONSENT_REQUIRED']);
      d.consent.grant(owner.userId ?? '');
      const asked = ok(
        await j.call(
          'requestMediaUpload',
          'POST',
          `${D}/${j.caseId}/media/upload-requests`,
          who('owner'),
          video,
        ),
        'upload-request',
      );
      assetId = String(asked.data.asset_id);
      expect(String(asked.data.upload_url)).toContain(assetId);
      const key = `diagnostics/${j.caseId}/original/${assetId}`;
      secrets.push(key, String(asked.data.upload_url));
      responseUrls.push(String(asked.data.upload_url));
      // the bytes go to private storage straight from the device; the loopback store stands in
      d.store.put(key, { contentType: 'video/mp4', sizeBytes: 500 });
      const confirmed = ok(
        await j.call(
          'confirmMediaUpload',
          'POST',
          `${D}/${j.caseId}/media/${assetId}/confirm`,
          who('owner'),
          {},
        ),
        'confirm',
      );
      expect(confirmed.data.verified).toBe(true);
      expect(JSON.stringify(confirmed.body)).not.toContain(key);
      const fresh = ok(await j.read('getDiagnosticCase', ''), 'read case');
      j.version = Number(fresh.data.version);
    }
    expect(['DRAFT', 'SUBMITTED']).toContain(String((await j.status()).data.status));

    script();
    if (policy !== 'NO_POLICY' && policy.outcome === 'allow') script();
    const key = `submit-${j.corr}`;
    const submit = await j.call(
      'submitDiagnosticCase',
      'POST',
      `${D}/${j.caseId}/submit`,
      who('owner'),
      {
        expected_version: j.version,
      },
      key,
    );
    expect(submit.status).toBe(202);
    j.version = Number(submit.data.version);
    expect(submit.data.status).toBe('SUBMITTED');
    // a replay with the same key answers the stored answer and publishes nothing more
    const replay = await j.call(
      'submitDiagnosticCase',
      'POST',
      `${D}/${j.caseId}/submit`,
      who('owner'),
      {
        expected_version: Number(submit.data.version) - 1,
      },
      key,
    );
    expect(replay.data).toEqual(submit.data);
    const submittedEvents = (await outbox(j.caseId)).filter((e) =>
      e.event_type.endsWith('diagnostic_case_submitted'),
    );
    expect(submittedEvents).toHaveLength(1);
    return { ...(assetId === undefined ? {} : { assetId }), submit };
  }

  const outbox = (caseId: string) => readOutboxEvents(a().database, { aggregateId: caseId });
  const trail = async (caseId: string): Promise<string[]> =>
    (await outbox(caseId)).map((e) => e.event_type.replace('fixora.diagnosis_ai.', ''));

  /** Runs `work` as the AI worker under the correlation of the case's submit event row. */
  async function asWorkerOf<T>(
    j: Journey,
    work: (tx: Parameters<Parameters<IdentityApi['faults']['transaction']>[0]>[0]) => Promise<T>,
  ): Promise<T> {
    const submit = (await outbox(j.caseId)).find((e) =>
      e.event_type.endsWith('diagnostic_case_submitted'),
    );
    if (submit === undefined) throw new Error('no submit event');
    return runWithContext({ correlation_id: submit.correlation_id, request_id: randomUUID() }, () =>
      a().faults.transaction(work),
    );
  }
  const plan = (caseId: string) =>
    a().diagnosis.application.queries.getOrchestrationPlan({ actor: WORKER_ACTOR, caseId });

  /**
   * The worker leg, with the orchestrator's sequence over the real commands (plan D-1): the media
   * pipeline's mark, `StartMediaProcessing`, a held or failed-media case goes to a person without a
   * provider call, otherwise `StartAnalysis`, a consent re-read, one provider call, `RecordAIAnalysis`.
   * Returns what happened. Publishing a result is a separate step (H-Result).
   */
  async function workerLeg(
    j: Journey,
    fake: FakeProvider,
  ): Promise<'routed' | 'recorded' | 'blocked'> {
    const d = a().diagnosis;
    const c = d.application.commands;
    // the media pipeline's stand-in: what its worker leaves on a verified upload
    await a().admin.rows(
      "UPDATE diagnosis.media_assets SET processing_status = 'PROCESSED' WHERE owner_entity_id = $1 RETURNING id",
      [j.caseId],
    );
    const base = () => ({ actor: WORKER_ACTOR, operationId: randomUUID(), caseId: j.caseId });
    let current = await plan(j.caseId);
    expect(current.pending_media_count).toBe(0);
    await asWorkerOf(j, (tx) =>
      c.startMediaProcessing(tx, { ...base(), expectedVersion: current.version }),
    );
    current = await plan(j.caseId);
    if (current.safety_hold !== 'NONE' || current.media_failed) {
      await asWorkerOf(j, (tx) =>
        c.routeHeldCaseToReview(tx, { ...base(), body: { expected_version: current.version } }),
      );
      return 'routed';
    }
    await asWorkerOf(j, (tx) =>
      c.startAnalysis(tx, { ...base(), expectedVersion: current.version }),
    );
    current = await plan(j.caseId);
    const request = {
      evidenceIds: current.evidence.media.map((m) => m.asset_id),
      propertyContextVersion: current.property_context_version,
    };
    // the consent is read again just before a send; anything but a clear grant stops it
    const consent = await d.consent.readMediaConsent(current.owner_user_id);
    let analysis:
      | { readonly kind: 'output'; readonly output: unknown }
      | { readonly kind: 'failure'; readonly reason: 'PROVIDER_ERROR' | 'MALFORMED_OUTPUT' };
    let blocked = false;
    if (consent.mediaCapture !== 'GRANTED') {
      blocked = true;
      analysis = { kind: 'failure', reason: 'PROVIDER_ERROR' };
    } else {
      try {
        const answer = fake.analyze(request);
        analysis =
          answer.schemaVersion === 1 && typeof answer.output === 'object' && answer.output !== null
            ? { kind: 'output', output: answer.output }
            : { kind: 'failure', reason: 'MALFORMED_OUTPUT' };
      } catch {
        analysis = { kind: 'failure', reason: 'PROVIDER_ERROR' };
      }
    }
    await asWorkerOf(j, (tx) =>
      c.recordAIAnalysis(tx, { ...base(), expectedVersion: current.version, analysis }),
    );
    return blocked ? 'blocked' : 'recorded';
  }

  const caseRow = async (caseId: string) =>
    (
      await a().admin.rows<{ status: string; version: number }>(
        'SELECT status, version FROM diagnosis.diagnostic_cases WHERE id = $1',
        [caseId],
      )
    )[0];
  const count = async (sql: string, params: string[]): Promise<number> =>
    Number((await a().admin.rows<{ n: string }>(sql, params))[0]?.n ?? '0');

  /** One correlation identifier from the first request to the last row (AC-03). */
  async function assertChain(
    j: Journey,
    expected: { readonly events: readonly string[]; readonly audits: readonly string[] },
  ): Promise<void> {
    for (const hop of j.hops) {
      const meta = hop.body.meta as { correlation_id: string } | undefined;
      expect(meta?.correlation_id).toBe(j.corr);
      expect(hop.headers.get('x-correlation-id')).toBe(j.corr);
    }
    // the API log: one `api request` line per hop, each with the journey's identifier
    const lines = requestLines(a().sink).filter((line) => line.correlation_id === j.corr);
    expect(lines.length).toBe(j.hops.length);
    // audit rows of the case and its review name the journey's identifier and nobody else's
    const audits = await a().admin.rows<{
      correlation_id: string;
      actor_type: string;
      action: string;
    }>(
      'SELECT correlation_id, actor_type, action FROM platform.audit_events WHERE resource_id = ANY($1)',
      [[j.caseId, j.reviewId].filter((x) => x !== '')],
    );
    // the exact audit actions as a multiset (order is not asserted): a missing row fails
    expect(audits.map((r) => r.action).sort()).toEqual([...expected.audits].sort());
    for (const row of audits) expect(row.correlation_id).toBe(j.corr);
    // every outbox row of the case, written by the API, the worker leg or the reviewer
    const rows = await outbox(j.caseId);
    // the exact multiset of events (nothing missing, nothing extra) ...
    const seen = await trail(j.caseId);
    expect([...seen].sort()).toEqual([...expected.events].sort());
    // ... and only the causally guaranteed orders, each a separate commit after its cause.
    // Deliberately UNORDERED: `safety_escalated` versus `ai_analysis_completed` (and the review
    // request written beside them), and `human_review_completed` versus `diagnostic_result_ready`
    // (and `preliminary_scope_created`) of the reviewer's conclude. Each group is written in one
    // transaction, so the outbox read order inside it is not a guarantee.
    const AFTER: readonly (readonly [string, string])[] = [
      ['diagnostic_case_created', 'media_upload_authorized'],
      ['media_upload_authorized', 'media_uploaded'],
      ['media_uploaded', 'diagnostic_case_submitted'],
      ['diagnostic_case_created', 'diagnostic_case_submitted'],
      ['diagnostic_case_submitted', 'ai_analysis_started'],
      ['diagnostic_case_submitted', 'human_review_requested'],
      ['ai_analysis_started', 'ai_analysis_completed'],
      ['ai_analysis_started', 'safety_escalated'],
      ['ai_analysis_started', 'human_review_requested'],
      ['ai_analysis_completed', 'diagnostic_result_ready'],
      ['human_review_requested', 'human_review_completed'],
      ['human_review_requested', 'diagnostic_case_safety_closed'],
    ];
    for (const [cause, effect] of AFTER) {
      const c = seen.indexOf(cause);
      const e = seen.indexOf(effect);
      if (c >= 0 && e >= 0) expect(c, `${cause} before ${effect}`).toBeLessThan(e);
    }
    for (const row of rows) expect(row.correlation_id).toBe(j.corr);
    // the case's rows never name a person by anything but an internal id
    for (const row of audits) expect(row.actor_type).toMatch(/^(user|system)$/);
  }

  // ---- J1: the AI path, on a stand-in `allow` ------------------------------------------------

  test('J1: intake, safety questions, capture, upload, submit, the fake provider, a preliminary result; one correlation identifier', async () => {
    const j = new Journey();
    const fake = provider();
    await homeownerHalf(j, ALLOW_CHECK);
    const submitted = (await j.status()).data;
    expect(submitted).toMatchObject({ status: 'SUBMITTED' });
    const early = await j.read('getPreliminaryResult', '/result');
    expect([early.status, early.code]).toEqual([409, 'DIAGNOSIS_RESULT_NOT_READY']);

    // the worker leg: the provider is called once, with evidence ids of this case
    expect(fake.calls()).toBe(0);
    expect(await workerLeg(j, fake)).toBe('recorded');
    expect(fake.calls()).toBe(1);
    const afterAnalysis = (await j.status()).data;
    expect(afterAnalysis).toMatchObject({
      status: 'PRELIMINARY_RESULT_READY',
      latest_analysis_outcome: 'RESULT_READY',
    });
    // publishing the AI result needs a recommendation code nobody has defined yet (H-Result): the
    // test-only code the test composition lists stands in, as the scripted browser pipeline does;
    // a real composition lists none, so a real AI result would be refused (A-51)
    const current = await plan(j.caseId);
    // H-Result guard (FIX-VS-002 Part 2): a code that is not on the governed list is refused on the
    // AI publish path, the household still has no result, and nothing was written
    const outboxBefore = (await outbox(j.caseId)).length;
    await expect(
      asWorkerOf(j, (tx) =>
        a().diagnosis.application.commands.publishPreliminaryResult(tx, {
          actor: WORKER_ACTOR,
          operationId: randomUUID(),
          caseId: j.caseId,
          expectedVersion: current.version,
          recommendationCode: 'UNLISTED_AI_CODE',
        }),
      ),
    ).rejects.toMatchObject({ code: 'DIAGNOSIS_RECOMMENDATION_CODE_NOT_APPROVED' });
    expect((await outbox(j.caseId)).length).toBe(outboxBefore);
    expect((await j.read('getPreliminaryResult', '/result')).status).toBe(409);
    const published = await asWorkerOf(j, (tx) =>
      a().diagnosis.application.commands.publishPreliminaryResult(tx, {
        actor: WORKER_ACTOR,
        operationId: randomUUID(),
        caseId: j.caseId,
        expectedVersion: current.version,
        recommendationCode: 'RECOMMENDATION_CODE_FOR_TESTS',
      }),
    );
    expect(published.data.status).toBe('CUSTOMER_DECISION');

    const result = ok(await j.read('getPreliminaryResult', '/result'), 'result');
    expect(result.data).toMatchObject({
      label: 'PRELIMINARY',
      technician_confirmed: false,
      status: 'CUSTOMER_DECISION',
    });
    // a person of another household cannot read the case or the result; the member can
    expect((await j.read('getDiagnosticCase', '', who('stranger'))).status).toBe(404);
    expect((await j.read('getPreliminaryResult', '/result', who('stranger'))).status).toBe(404);
    expect((await j.read('getPreliminaryResult', '/result', who('member'))).status).toBe(200);

    // no result without versions recorded: the trace shows the three registered versions
    const trace = ok(
      await j.call('getAITrace', 'GET', `${M}/diagnostics/${j.caseId}/trace`, who('reviewer')),
      'trace',
    );
    const [analysis, ...rest] = trace.data.analyses as Record<string, unknown>[];
    expect(rest).toEqual([]);
    expect(analysis).toMatchObject({
      outcome: 'RESULT_READY',
      model_version_id: versions?.modelVersionId,
      prompt_version_id: versions?.promptVersionId,
      rule_version_id: versions?.ruleVersionId,
    });
    // a homeowner cannot read the trace
    expect(
      (await j.call('getAITrace', 'GET', `${M}/diagnostics/${j.caseId}/trace`, who('owner')))
        .status,
    ).toBe(403);

    expect(await trail(j.caseId)).toEqual(
      expect.arrayContaining([
        'diagnostic_case_created',
        'media_upload_authorized',
        'media_uploaded',
        'diagnostic_case_submitted',
        'diagnostic_result_ready',
      ]),
    );
    await assertChain(j, {
      events: [
        'diagnostic_case_created',
        'media_upload_authorized',
        'media_uploaded',
        'diagnostic_case_submitted',
        'ai_analysis_started',
        'ai_analysis_completed',
        'diagnostic_result_ready',
      ],
      audits: ['diagnostic-case.create', 'diagnostic-case.submit', 'diagnostic-result.publish'],
    });
    // the household's own answer text is in the case read (control) and nowhere in a log line below
    const own = await j.read('getDiagnosticCase', '');
    expect(JSON.stringify(own.body)).toContain(ANSWER);
  });

  // ---- J2: no active policy, the real default ------------------------------------------------

  test('J2: no active safety policy holds the case for a person; no provider call; the reviewer-written result is the floor', async () => {
    const j = new Journey();
    const fake = provider();
    const { submit } = await homeownerHalf(j, 'NO_POLICY');
    expect(submit.data.safety_check).toMatchObject({ outcome: 'review', allows_result: false });
    // the household sees a held step with the governed placeholder notice, never an all-clear
    const held = (await j.status()).data;
    expect(
      held.safety_notice === null ||
        (held.safety_notice as string).startsWith('No result is shown for this case'),
    ).toBe(true);

    expect(await workerLeg(j, fake)).toBe('routed');
    expect(fake.calls()).toBe(0);
    expect(await caseRow(j.caseId)).toMatchObject({ status: 'REVIEW_REQUIRED' });
    expect(
      await count(
        'SELECT count(*)::text AS n FROM diagnosis.ai_analyses WHERE diagnostic_case_id = $1',
        [j.caseId],
      ),
    ).toBe(0);

    // the interim path (OD-W2-05 alpha script): the reviewer finds the review, starts it, reads the
    // evidence, concludes with a result they write. The homeowner cannot do any of it.
    const queue = ok(
      await j.call('listHumanReviewQueue', 'GET', `${M}/diagnostic-reviews`, who('reviewer')),
      'queue',
    );
    const entry = (queue.data.reviews as Record<string, unknown>[]).find(
      (r) => r.diagnostic_case_id === j.caseId,
    );
    expect(entry).toMatchObject({ status: 'REQUESTED' });
    j.reviewId = String(entry?.review_id);
    expect(
      (await j.call('listHumanReviewQueue', 'GET', `${M}/diagnostic-reviews`, who('owner'))).status,
    ).toBe(403);
    const started = ok(
      await j.call(
        'startHumanReview',
        'POST',
        `${M}/diagnostic-reviews/${j.reviewId}/start`,
        who('reviewer'),
        {
          expected_version: entry?.case_version,
        },
      ),
      'start',
    );
    expect(started.data.status).toBe('IN_PROGRESS');
    const evidence = ok(
      await j.call(
        'getDiagnosticEvidence',
        'GET',
        `${M}/diagnostics/${j.caseId}/evidence`,
        who('reviewer'),
      ),
      'evidence',
    );
    const assets = evidence.data.assets as { read_url: string }[];
    expect(assets).toHaveLength(1);
    secrets.push(String(assets[0]?.read_url));
    responseUrls.push(String(assets[0]?.read_url));
    const body = {
      expected_version: started.data.case_version,
      recommendation_code: TEST_CODE,
      scope_content: { summary: SCOPE_TEXT },
      notes: NOTE,
    };
    secrets.push(NOTE, SCOPE_TEXT);
    const concluded = ok(
      await j.call(
        'concludeHeldCaseWithResult',
        'POST',
        `${M}/diagnostic-reviews/${j.reviewId}/conclude-with-result`,
        who('reviewer'),
        body,
        `conclude-${j.corr}`,
      ),
      'conclude',
    );
    expect(concluded.data.status).toBe('CUSTOMER_DECISION');
    const result = ok(await j.read('getPreliminaryResult', '/result'), 'result');
    expect(result.data).toMatchObject({
      label: 'PRELIMINARY',
      technician_confirmed: false,
      recommendations: [{ recommendation_code: TEST_CODE, source_type: 'HUMAN_REVIEWED' }],
    });
    expect(JSON.stringify(result.data)).not.toMatch(/\$|price|estimate/i);
    expect(JSON.stringify(result.body)).not.toContain(NOTE);
    // still no analysis, and the provider was never called
    expect(fake.calls()).toBe(0);
    expect(
      await count(
        'SELECT count(*)::text AS n FROM diagnosis.ai_analyses WHERE diagnostic_case_id = $1',
        [j.caseId],
      ),
    ).toBe(0);
    await assertChain(j, {
      events: [
        'diagnostic_case_created',
        'media_upload_authorized',
        'media_uploaded',
        'diagnostic_case_submitted',
        'human_review_requested',
        'human_review_completed',
        'diagnostic_result_ready',
        'preliminary_scope_created',
      ],
      audits: [
        'diagnostic-case.create',
        'diagnostic-case.submit',
        'diagnostic-case.route-to-review',
        'diagnostic-review.start',
        'diagnostic-evidence.read',
        'diagnostic-review.conclude-with-result',
      ],
    });
    // the audit rows of the reviewer name the person by internal id
    const [audit] = await a().admin.rows<{ actor_type: string; actor_id: string }>(
      "SELECT actor_type, actor_id FROM platform.audit_events WHERE resource_id = $1 AND action = 'diagnostic-review.conclude-with-result'",
      [j.reviewId],
    );
    expect(audit).toEqual({ actor_type: 'user', actor_id: f().actors.reviewer.userId });
  });

  // ---- J3: a failing provider and a malformed answer end in review ----------------------------

  test('J3: a provider failure and a malformed answer each end in review with no result and no unsafe state', async () => {
    for (const behaviour of ['throw', 'malformed'] as const) {
      const j = new Journey();
      const fake = provider();
      // 'malformed' is classified by the stand-in (schemaVersion); the domain validator itself is
      // proven by the unregistered-version control in the plan, not by this case
      fake.next(behaviour);
      await homeownerHalf(j, ALLOW_CHECK);
      expect(await workerLeg(j, fake)).toBe('recorded');
      expect(fake.calls()).toBe(1);
      expect(await caseRow(j.caseId)).toMatchObject({ status: 'REVIEW_REQUIRED' });
      const queue = await j.call(
        'listHumanReviewQueue',
        'GET',
        `${M}/diagnostic-reviews`,
        who('reviewer'),
      );
      const entry = (queue.data.reviews as Record<string, unknown>[]).find(
        (r) => r.diagnostic_case_id === j.caseId,
      );
      expect(entry, behaviour).toMatchObject({ status: 'REQUESTED' });
      const result = await j.read('getPreliminaryResult', '/result');
      expect([result.status, result.code], behaviour).toEqual([409, 'DIAGNOSIS_RESULT_NOT_READY']);
      expect(
        await count(
          'SELECT count(*)::text AS n FROM diagnosis.recommendations WHERE diagnostic_case_id = $1',
          [j.caseId],
        ),
      ).toBe(0);
      const events = await trail(j.caseId);
      expect(events).not.toContain('diagnostic_result_ready');
      expect(events).toContain('human_review_requested');
      expect(['NONE', null, 'FAILED']).toContain(
        ((await j.status()).data.latest_analysis_outcome as string | null) ?? null,
      );
      j.reviewId = String(entry?.review_id);
      await assertChain(j, {
        events: [
          'diagnostic_case_created',
          'media_upload_authorized',
          'media_uploaded',
          'diagnostic_case_submitted',
          'ai_analysis_started',
          'human_review_requested',
        ],
        audits: ['diagnostic-case.create', 'diagnostic-case.submit'],
      });
    }
  });

  // ---- J4: a safety escalation, through the real worker ---------------------------------------

  test('J4: a safety escalation stops the flow, the real worker records one risk finding on the same correlation, a reviewer closes it, no result exists', async () => {
    const j = new Journey();
    const fake = provider();
    fake.next('safety');
    await homeownerHalf(j, ALLOW_CHECK);
    expect(await workerLeg(j, fake)).toBe('recorded');
    expect(await caseRow(j.caseId)).toMatchObject({ status: 'REVIEW_REQUIRED' });
    // the household's step is the stop, with the governed placeholder notice
    const stop = (await j.status()).data;
    expect(stop.step).toBe('STOPPED');
    expect(String(stop.safety_notice)).toMatch(
      /^We cannot continue an online assessment for this problem\./,
    );

    const event = (await outbox(j.caseId)).find((e) => e.event_type.endsWith('safety_escalated'));
    expect(event).toBeDefined();
    expect(event?.correlation_id).toBe(j.corr);
    const eventId = event?.id ?? '';
    // the real worker's dispatcher publishes it and the Trust & Risk consumer applies it once, on
    // the same correlation identifier
    const line: WorkerLine = await until('the consumer log line', () =>
      w().lines.find(
        (l) => l.message === 'event consumer' && l.event_id === eventId && l.consumer === CONSUMER,
      ),
    );
    expect(line).toMatchObject({ correlation_id: j.corr, causation_id: eventId });
    expect(line.outcome).not.toBe('failed');
    const findings = await a().admin.rows<{
      id: string;
      kind: string;
      status: string;
      source_event_id: string;
    }>('SELECT id, kind, status, source_event_id FROM risk.risk_findings WHERE subject_id = $1', [
      j.caseId,
    ]);
    expect(findings).toEqual([
      expect.objectContaining({
        kind: 'SAFETY_ESCALATION',
        status: 'OPEN',
        source_event_id: eventId,
      }),
    ]);
    const finding = findings[0]?.id ?? '';
    const [findingAudit] = await a().admin.rows<{ correlation_id: string; actor_type: string }>(
      'SELECT correlation_id, actor_type FROM platform.audit_events WHERE resource_id = $1',
      [finding],
    );
    expect(findingAudit).toEqual({ correlation_id: j.corr, actor_type: 'system' });
    const [findingEvent] = await a().admin.rows<{ correlation_id: string }>(
      "SELECT correlation_id FROM platform.outbox_events WHERE aggregate_id = $1 AND event_type = 'fixora.trust_risk.risk_finding_created'",
      [finding],
    );
    expect(findingEvent?.correlation_id).toBe(j.corr);

    // a person takes it: only a close with approved guidance, never a result
    const queue = await j.call(
      'listHumanReviewQueue',
      'GET',
      `${M}/diagnostic-reviews`,
      who('reviewer'),
    );
    const entry = (queue.data.reviews as Record<string, unknown>[]).find(
      (r) => r.diagnostic_case_id === j.caseId,
    );
    j.reviewId = String(entry?.review_id);
    const started = ok(
      await j.call(
        'startHumanReview',
        'POST',
        `${M}/diagnostic-reviews/${j.reviewId}/start`,
        who('reviewer'),
        {
          expected_version: entry?.case_version,
        },
      ),
      'start',
    );
    const refused = await j.call(
      'completeHumanReview',
      'POST',
      `${M}/diagnostic-reviews/${j.reviewId}/complete`,
      who('reviewer'),
      { expected_version: started.data.case_version, outcome: 'RESULT_READY' },
    );
    expect([refused.status, refused.code]).toEqual([422, 'DIAGNOSIS_SAFETY_ESCALATION_ACTIVE']);
    const closed = ok(
      await j.call(
        'closeWithSafetyGuidance',
        'POST',
        `${M}/diagnostic-reviews/${j.reviewId}/close-with-safety-guidance`,
        who('reviewer'),
        { expected_version: started.data.case_version, ...GUIDANCE },
        `close-${j.corr}`,
      ),
      'close',
    );
    expect(closed.data.status).toBe('CLOSED');
    const result = await j.read('getPreliminaryResult', '/result');
    expect([result.status, result.code]).toEqual([409, 'DIAGNOSIS_RESULT_NOT_READY']);
    expect(
      await count(
        'SELECT count(*)::text AS n FROM diagnosis.recommendations WHERE diagnostic_case_id = $1',
        [j.caseId],
      ),
    ).toBe(0);
    expect(await trail(j.caseId)).not.toContain('diagnostic_result_ready');
    await assertChain(j, {
      events: [
        'diagnostic_case_created',
        'media_upload_authorized',
        'media_uploaded',
        'diagnostic_case_submitted',
        'ai_analysis_started',
        'safety_escalated',
        'ai_analysis_completed',
        'human_review_requested',
        'diagnostic_case_safety_closed',
      ],
      audits: [
        'diagnostic-case.create',
        'diagnostic-case.submit',
        'diagnostic-case.escalate-safety',
        'diagnostic-review.start',
        'diagnostic-review.close-with-safety-guidance',
      ],
    });
  }, 60_000);

  // ---- J5: a deny stops ---------------------------------------------------------------------

  test('J5: a stored deny shows the stop, never reaches the provider and produces no result', async () => {
    const j = new Journey();
    const fake = provider();
    const { submit } = await homeownerHalf(j, DENY_CHECK);
    expect(submit.data.safety_check).toMatchObject({ outcome: 'deny', allows_result: false });
    const stop = (await j.status()).data;
    expect(stop.step).toBe('STOPPED');
    expect(String(stop.safety_notice)).toMatch(
      /^We cannot continue an online assessment for this problem\./,
    );
    expect(await workerLeg(j, fake)).toBe('routed');
    expect(fake.calls()).toBe(0);
    // a real deny is not a no-policy case: a reviewer cannot conclude it with a result
    const queue = await j.call(
      'listHumanReviewQueue',
      'GET',
      `${M}/diagnostic-reviews`,
      who('reviewer'),
    );
    const entry = (queue.data.reviews as Record<string, unknown>[]).find(
      (r) => r.diagnostic_case_id === j.caseId,
    );
    j.reviewId = String(entry?.review_id);
    const started = ok(
      await j.call(
        'startHumanReview',
        'POST',
        `${M}/diagnostic-reviews/${j.reviewId}/start`,
        who('reviewer'),
        {
          expected_version: entry?.case_version,
        },
      ),
      'start',
    );
    const refused = await j.call(
      'concludeHeldCaseWithResult',
      'POST',
      `${M}/diagnostic-reviews/${j.reviewId}/conclude-with-result`,
      who('reviewer'),
      { expected_version: started.data.case_version, recommendation_code: TEST_CODE },
      `conclude-${j.corr}`,
    );
    expect([refused.status, refused.code]).toEqual([422, 'DIAGNOSIS_CASE_HELD']);
    const result = await j.read('getPreliminaryResult', '/result');
    expect([result.status, result.code]).toEqual([409, 'DIAGNOSIS_RESULT_NOT_READY']);
    expect(
      await count(
        'SELECT count(*)::text AS n FROM diagnosis.recommendations WHERE diagnostic_case_id = $1',
        [j.caseId],
      ),
    ).toBe(0);
    await assertChain(j, {
      events: ['diagnostic_case_created', 'diagnostic_case_submitted', 'human_review_requested'],
      audits: [
        'diagnostic-case.create',
        'diagnostic-case.safety-check-denied',
        'diagnostic-case.submit',
        'diagnostic-case.route-to-review',
        'diagnostic-review.start',
      ],
    });
  });

  // ---- J6: consent ---------------------------------------------------------------------------

  test("J6: a withdrawn consent blocks the next upload link (proven); the stand-in worker leg re-reads it before a send (stand-in; the orchestrator's own suite proves the real re-read)", async () => {
    const d = a().diagnosis;
    const owner = f().actors.owner;
    const j = new Journey();
    const fake = provider();
    d.safety.script(ALLOW_CHECK);
    const made = ok(
      await j.call('createDiagnosticCase', 'POST', D, who('owner'), {
        property_id: f().propertyId,
      }),
      'create',
    );
    j.caseId = String(made.data.diagnostic_case_id);
    await confirmSafetyStatements(a(), j.caseId);
    j.version = Number(made.data.version);
    const video = { content_type: 'video/mp4', size_bytes: 500, purpose: 'diagnostic_original' };
    const upload = () =>
      j.call(
        'requestMediaUpload',
        'POST',
        `${D}/${j.caseId}/media/upload-requests`,
        who('owner'),
        video,
      );
    d.consent.grant(owner.userId ?? '');
    const asked = ok(await upload(), 'first upload link');
    d.store.put(`diagnostics/${j.caseId}/original/${String(asked.data.asset_id)}`, {
      contentType: 'video/mp4',
      sizeBytes: 500,
    });
    ok(
      await j.call(
        'confirmMediaUpload',
        'POST',
        `${D}/${j.caseId}/media/${String(asked.data.asset_id)}/confirm`,
        who('owner'),
        {},
      ),
      'confirm',
    );
    // withdrawn: the next link is refused and nothing is written
    d.consent.withdraw(owner.userId ?? '');
    const before = await trail(j.caseId);
    const blocked = await upload();
    expect([blocked.status, blocked.code]).toEqual([403, 'DIAGNOSIS_MEDIA_CONSENT_REQUIRED']);
    expect(await trail(j.caseId)).toEqual(before);
    // granted again to submit; withdrawn before the send: the worker leg stops, the provider is not called
    d.consent.grant(owner.userId ?? '');
    const fresh = ok(await j.read('getDiagnosticCase', ''), 'read');
    j.version = Number(fresh.data.version);
    d.safety.script(ALLOW_CHECK);
    const submit = await j.call(
      'submitDiagnosticCase',
      'POST',
      `${D}/${j.caseId}/submit`,
      who('owner'),
      {
        expected_version: j.version,
      },
    );
    expect(submit.status).toBe(202);
    d.consent.withdraw(owner.userId ?? '');
    expect(await workerLeg(j, fake)).toBe('blocked');
    expect(fake.calls()).toBe(0);
    expect(await caseRow(j.caseId)).toMatchObject({ status: 'REVIEW_REQUIRED' });
    expect((await j.read('getPreliminaryResult', '/result')).code).toBe(
      'DIAGNOSIS_RESULT_NOT_READY',
    );
    d.consent.grant(owner.userId ?? '');
  });

  // ---- logs ----------------------------------------------------------------------------------

  // Order dependent by design: it runs last and scans what J1 to J6 pushed into `secrets` and the
  // shared sink; run alone it would pass vacuously, so it asserts the secrets list is populated.
  test('no object key, signed link, answer, reviewer note or scope text appears in any captured log line', () => {
    const api = JSON.stringify(a().sink.records);
    const worker = w().text();
    expect(api.length).toBeGreaterThan(0);
    expect(worker.length).toBeGreaterThan(0);
    // the scan can fail: the same strings are in what the responses legitimately returned
    expect(secrets.length).toBeGreaterThan(4);
    for (const secret of secrets) {
      expect(secret.length).toBeGreaterThan(8);
      expect(api, `API log contains ${secret.slice(0, 20)}`).not.toContain(secret);
      expect(worker, `worker output contains ${secret.slice(0, 20)}`).not.toContain(secret);
    }
    // the signed links scanned are exactly the strings the responses returned
    expect(responseUrls.length).toBeGreaterThanOrEqual(2);
    for (const url of responseUrls) expect(secrets).toContain(url);
    // positive control: a canary written through the real API logger into the same sink is found
    const canary = `CANARY-${randomUUID()}`;
    createLogger({
      identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
      sink: a().sink,
    }).info(`canary ${canary}`);
    expect(JSON.stringify(a().sink.records)).toContain(canary);
    expect(UUID.test(canary.slice(7))).toBe(true);
  });
});
