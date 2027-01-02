import { randomUUID } from 'node:crypto';

import {
  AI_WORKER_KEY,
  type DiagnosisApplication,
  type MediaLimits,
  createDiagnosisApplication,
  createStaticMediaConsent,
  createStaticSafetyPolicy,
} from '@fixora/domain-diagnosis-ai/application';
import { SecretValue } from '@fixora/platform-config';
import {
  type Database,
  type Transaction,
  createDatabase,
  databaseSection,
} from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { findRepositoryRoot, loadEventContracts, systemActorId } from '@fixora/platform-events';
import {
  createLogger,
  createMemorySink,
  createTelemetry,
  runWithContext,
} from '@fixora/platform-observability';
import { createMemoryExporter } from '@fixora/platform-observability/testing';
import { createOutbox } from '@fixora/platform-outbox';
import { createLock } from '@fixora/platform-queues';
import { createMemoryRedisStore } from '@fixora/platform-queues/testing';
import { createMemoryObjectStore } from '@fixora/platform-storage/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

import { REAL_PROVIDER_KEY } from './anthropic.js';
import { REAL_PROVIDER_MODEL, createRealProvider } from './index.js';
import { type Orchestrator, createOrchestrator } from '../orchestrator.js';
import { confirmed } from '../../test-support/safety-statements.js';

/**
 * FIX-DIAG-007 Part 2 against PostgreSQL: the REAL adapter, over a mocked HTTP boundary, driven by
 * the real orchestrator and the real commands. The mocked boundary is the only way out of the
 * process; the global network guard (`test/no-network.setup.ts`) fails any test that reaches the network. No live call, no
 * real key, no real media.
 */
function required(): string {
  const raw = process.env.DATABASE_URL;
  if (raw === undefined || raw === '') {
    throw new Error('DATABASE_URL must be set; the suite fails closed without it');
  }
  const outcome = databaseSection.fields.DATABASE_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`DATABASE_URL ${outcome.reason}`);
  return raw;
}
function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('expected a value');
  return value;
}

const LIMITS: MediaLimits = {
  allowedContentTypes: ['video/mp4', 'audio/mp4', 'image/jpeg'],
  maxSizeBytes: 1_000_000,
  maxAssetsPerCase: 20,
  maxDurationSeconds: null,
};
const ALLOW = {
  policyName: 'diagnosis.safety-check',
  policyVersion: 'v1',
  outcome: 'allow',
  reasonCodes: ['NO_REVIEW_REQUIRED_BY_VERSION'],
} as const;
const SETTINGS = { callTimeoutMs: 2_000, providerAttempts: 2, backoffMs: 1, readLinkSeconds: 60 };
const KEY = 'test-key-not-real-0000';
const GOOD = {
  outcome: 'RESULT_READY',
  confidence: 0.7,
  hypotheses: [{ rank: 1, hypothesisCode: 'WORN_CARTRIDGE', confidence: 0.6 }],
  safetyFindings: [],
};

describe('FIX-DIAG-007 Part 2: the real adapter through the orchestrator (mocked HTTP)', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const store = createMemoryObjectStore({ ttlSeconds: 900 });
  const consent = createStaticMediaConsent();
  const safety = createStaticSafetyPolicy();
  const identity = {
    service_name: 'fixora-ai-worker',
    service_version: 'test',
    environment: 'development',
  } as const;
  const logSink = createMemorySink();
  const logger = createLogger({ identity, sink: logSink, level: 'debug' });
  const exporter = createMemoryExporter();
  const telemetry = createTelemetry({ identity, exporter });
  const contracts = loadEventContracts({
    repositoryRoot: must(findRepositoryRoot(process.cwd())),
  });
  const db = (): Database => must(database);
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      db().transaction(work),
    );
  let diagnosis!: DiagnosisApplication;
  let ids!: { model: string; prompt: string; rule: string };

  // ---- the HTTP boundary ---------------------------------------------------------------------
  interface Sent {
    readonly body: string;
    readonly headers: Record<string, string>;
  }
  let sent: Sent[] = [];
  let reply: () => Promise<Response> = () => Promise.resolve(okResponse(GOOD));
  const okResponse = (content: unknown, text?: string): Response =>
    new Response(
      JSON.stringify({
        content: [{ type: 'text', text: text ?? JSON.stringify(content) }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 1000, output_tokens: 200 },
      }),
      { status: 200 },
    );
  const boundary: typeof fetch = (_input, init) => {
    sent.push({
      body: init?.body as string,
      headers: init?.headers as Record<string, string>,
    });
    return reply();
  };
  beforeEach(() => {
    sent = [];
    reply = () => Promise.resolve(okResponse(GOOD));
    exporter.clear();
  });

  const leaseStore = createMemoryRedisStore();
  /** One delivery, in the correlation context a job runs in (the outbox needs it). */
  const drive = (orchestrator: Orchestrator, eventId: string, caseId: string) =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      orchestrator.run({ eventId, caseId }),
    );
  function rig(withLease = true): Orchestrator {
    return createOrchestrator({
      database: db(),
      diagnosis,
      store,
      provider: createRealProvider(
        {
          provider: 'anthropic',
          apiKey: new SecretValue(KEY),
        },
        { fetch: boundary },
      ),
      // FIX-DIAG-011 D-17: the versions of the send (the rollout source is proved in rollout.integration)
      versions: {
        read: () =>
          Promise.resolve({
            modelVersionId: ids.model,
            promptVersionId: ids.prompt,
            ruleVersionId: ids.rule,
          }),
      },
      consent,
      ...(withLease
        ? {
            lease: createLock(leaseStore, {
              environment: 'development',
              entity: 'ai-analysis',
              leaseMs: 30_000,
            }),
          }
        : {}),
      settings: SETTINGS,
      logger,
      telemetry,
      sleep: () => Promise.resolve(),
    });
  }

  beforeAll(async () => {
    database = createDatabase({
      lockWaitMs: 'none',
      config: { DATABASE_URL: new SecretValue(required()) },
      logger: createLogger({ identity, sink: createMemorySink() }),
    });
    admin = createDatabaseTestAdmin(database, {
      applyBundledMigrations: true,
      tables: BUNDLED_MIGRATION_TABLES,
      functions: BUNDLED_MIGRATION_FUNCTIONS,
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
    diagnosis = createDiagnosisApplication({
      database: db(),
      logger,
      telemetry,
      outbox: createOutbox({ contracts }),
      governance: {
        settings: { maxEvidenceReturns: 1, maxWaitSeconds: null },
        mediaLimits: LIMITS,
      },
      consent,
      safety,
      objectStore: store,
    });
    const sha = 'b'.repeat(64);
    ids = await db().transaction(async (tx) => {
      const model = await tx.query<{ id: string }>(
        `INSERT INTO diagnosis.model_versions (provider_key, model_key, version_label)
         VALUES ($1, $2, '1') RETURNING id`,
        [REAL_PROVIDER_KEY, REAL_PROVIDER_MODEL],
      );
      const prompt = await tx.query<{ id: string }>(
        `INSERT INTO diagnosis.prompt_versions (prompt_key, version_number, content_checksum)
         VALUES ('analysis', 1, $1) RETURNING id`,
        [sha],
      );
      const rule = await tx.query<{ id: string }>(
        `INSERT INTO diagnosis.rule_versions (rule_key, version_number, content_checksum)
         VALUES ('analysis', 1, $1) RETURNING id`,
        [sha],
      );
      return {
        model: must(model.rows[0]).id,
        prompt: must(prompt.rows[0]).id,
        rule: must(rule.rows[0]).id,
      };
    });
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  // ---- a submitted case with one image-like evidence asset --------------------------------------
  const property = () => ({
    propertyId: randomUUID(),
    householdId: randomUUID(),
    version: 3,
    scope: { geography: { country: 'US', state: 'TX', market: 'houston' } },
    archived: false,
    hasEquipment: () => Promise.resolve(true),
  });
  const state = async (caseId: string) =>
    must(
      (
        await db().transaction((tx) =>
          tx.query<{ status: string; version: number }>(
            'SELECT status, version FROM diagnosis.diagnostic_cases WHERE id = $1',
            [caseId],
          ),
        )
      ).rows[0],
    );
  async function submitted(
    before: (caseId: string, frameId: string) => Promise<unknown> = () => Promise.resolve(),
  ) {
    safety.script(ALLOW);
    const userId = randomUUID();
    consent.grant(userId, { mediaCapture: true, audioNarration: true });
    const context = property();
    const actor = { type: 'user', userId } as const;
    const created = await inTx((tx) =>
      diagnosis.commands
        .createDiagnosticCase(tx, { actor, body: {}, propertyContext: context })
        .then(confirmed(tx)),
    );
    const caseId = created.data.diagnostic_case_id;
    const asked = await inTx((tx) =>
      diagnosis.commands.requestMediaUpload(tx, {
        propertyContext: context,
        actor,
        operationId: randomUUID(),
        caseId,
        body: { content_type: 'video/mp4', size_bytes: 500, purpose: 'diagnostic_original' },
      }),
    );
    store.put(`diagnostics/${caseId}/original/${asked.data.asset_id}`, {
      contentType: 'video/mp4',
      sizeBytes: 500,
    });
    await inTx((tx) =>
      diagnosis.commands.confirmMediaUpload(tx, {
        actor,
        operationId: randomUUID(),
        caseId,
        assetId: asked.data.asset_id,
      }),
    );
    // what the media pipeline leaves for a video (review m-2: only derived images are sent): the
    // original is admitted, its re-encoded frame is recorded by the real command as a derived asset
    // of the case, and both are final
    await inTx((tx) =>
      tx.query("UPDATE diagnosis.media_assets SET processing_status = 'PROCESSING' WHERE id = $1", [
        asked.data.asset_id,
      ]),
    );
    const derived = await inTx((tx) =>
      diagnosis.commands.recordMediaDerivatives(tx, {
        actor: { type: 'system', id: systemActorId(AI_WORKER_KEY) },
        operationId: randomUUID(),
        caseId,
        assetId: asked.data.asset_id,
        step: 'frames',
        outputs: [{ index: 0, contentType: 'image/jpeg', sizeBytes: 5 }],
      }),
    );
    const frameId = must(derived.data.derived_asset_ids[0]);
    await inTx((tx) =>
      tx.query("UPDATE diagnosis.media_assets SET processing_status = 'PROCESSED' WHERE id = $1", [
        asked.data.asset_id,
      ]),
    );
    await before(caseId, frameId);
    const now = await state(caseId);
    await inTx((tx) =>
      diagnosis.commands.submitDiagnosticCase(tx, {
        actor,
        operationId: randomUUID(),
        caseId,
        body: { expected_version: now.version },
        propertyContext: context,
      }),
    );
    return { caseId, userId, assetId: frameId };
  }
  const count = async (sql: string, params: unknown[]): Promise<number> =>
    Number(
      must((await db().transaction((tx) => tx.query<{ n: string }>(sql, params as never))).rows[0])
        .n,
    );
  const analyses = (caseId: string) =>
    count('SELECT count(*) AS n FROM diagnosis.ai_analyses WHERE diagnostic_case_id = $1', [
      caseId,
    ]);
  const reviews = (caseId: string) =>
    count('SELECT count(*) AS n FROM diagnosis.human_reviews WHERE diagnostic_case_id = $1', [
      caseId,
    ]);
  const metric = (name: string) =>
    exporter.records.filter((r) => r.kind === 'metric' && r.name === name);
  const value = (name: string): number[] =>
    metric(name).map((m) => (m.kind === 'metric' ? m.value : -1));

  test('a registered, consented case is analysed by the real adapter and recorded with its versions, references and cost', async () => {
    const c = await submitted();
    const outcome = await drive(rig(), randomUUID(), c.caseId);
    expect(outcome).toBe('analysed');
    expect(sent).toHaveLength(1);
    // the request the vendor got: the private link of this case's asset, the key in the header only
    expect(sent[0]?.body).toContain('"type":"url"');
    expect(sent[0]?.body).not.toContain(KEY);
    expect(sent[0]?.headers['x-api-key']).toBe(KEY);
    expect((await state(c.caseId)).status).toBe('PRELIMINARY_RESULT_READY');
    expect(await analyses(c.caseId)).toBe(1);
    const trace = await diagnosis.queries.getAITrace(c.caseId);
    expect(trace.analyses[0]).toMatchObject({
      outcome: 'RESULT_READY',
      provider_key: REAL_PROVIDER_KEY,
      model_version_id: ids.model,
      prompt_version_id: ids.prompt,
      rule_version_id: ids.rule,
      property_context_version: 3,
    });
    // the references are exactly what was sent: this case's asset, as the adapter (not the model) wrote them
    const stored = await db().transaction((tx) =>
      tx.query<{ input_references: unknown }>(
        'SELECT input_references FROM diagnosis.ai_analyses WHERE diagnostic_case_id = $1',
        [c.caseId],
      ),
    );
    expect(stored.rows[0]?.input_references).toEqual([{ kind: 'media_asset', id: c.assetId }]);
    // usage and money, from the committed price list: (1000 x 2 + 200 x 10) x 1.1 = 4,400
    expect(value('diagnosis.ai_usage_units')).toEqual(expect.arrayContaining([1000, 200]));
    expect(value('diagnosis.ai_cost_micro_usd')).toEqual([4400]);
    expect(metric('diagnosis.ai_unpriced_calls')).toHaveLength(0);
    // no key, link or answer text in any log line
    const logs = JSON.stringify(logSink.records);
    expect(logs).not.toContain(KEY);
    expect(logs).not.toContain('signature');
    expect(logs).not.toContain('WORN_CARTRIDGE');
  });

  test('AC-P2-05: consent withdrawn before the send: nothing leaves, a person takes the case', async () => {
    const c = await submitted();
    consent.withdraw(c.userId);
    await drive(rig(), randomUUID(), c.caseId);
    expect(sent).toHaveLength(0);
    expect((await state(c.caseId)).status).toBe('REVIEW_REQUIRED');
    expect(await analyses(c.caseId)).toBe(0);
    expect(await reviews(c.caseId)).toBe(1);
    expect(value('diagnosis.ai_cost_micro_usd')).toEqual([]);
    expect(metric('diagnosis.ai_sends_blocked')).toHaveLength(1);
  });

  test('a model answer that is not the closed shape is MALFORMED_OUTPUT: review, no result, and the billed call is still costed', async () => {
    const c = await submitted();
    reply = () => Promise.resolve(okResponse(undefined, 'It looks like a worn tap.'));
    await drive(rig(), randomUUID(), c.caseId);
    expect(sent).toHaveLength(1);
    expect((await state(c.caseId)).status).toBe('REVIEW_REQUIRED');
    expect(await analyses(c.caseId)).toBe(0);
    expect(await reviews(c.caseId)).toBe(1);
    expect(value('diagnosis.ai_cost_micro_usd')).toEqual([4400]);
  });

  test('a model that claims a version id is refused before it can be recorded', async () => {
    const c = await submitted();
    reply = () => Promise.resolve(okResponse({ ...GOOD, modelVersionId: ids.model }));
    await drive(rig(), randomUUID(), c.caseId);
    expect((await state(c.caseId)).status).toBe('REVIEW_REQUIRED');
    expect(await analyses(c.caseId)).toBe(0);
  });

  test('a vendor outage is retried within the attempts, then the case goes to review with nothing recorded', async () => {
    const c = await submitted();
    reply = () => Promise.resolve(new Response('upstream', { status: 503 }));
    await drive(rig(), randomUUID(), c.caseId);
    expect(sent).toHaveLength(SETTINGS.providerAttempts);
    expect((await state(c.caseId)).status).toBe('REVIEW_REQUIRED');
    expect(await analyses(c.caseId)).toBe(0);
  });

  test('a rejected key (401) is one call, not the whole retry budget', async () => {
    const c = await submitted();
    reply = () => Promise.resolve(new Response('no', { status: 401 }));
    await drive(rig(), randomUUID(), c.caseId);
    expect(sent).toHaveLength(1);
    expect((await state(c.caseId)).status).toBe('REVIEW_REQUIRED');
  });

  test('AC-P2-04: a duplicate delivery racing the first spends one provider call and records one analysis', async () => {
    const c = await submitted();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    reply = async () => {
      await gate;
      return okResponse(GOOD);
    };
    const orchestrator = rig();
    const eventId = randomUUID();
    const first = drive(orchestrator, eventId, c.caseId);
    await vi.waitFor(() => {
      expect(sent).toHaveLength(1);
    });
    // the second delivery of the same event meets the lease while the first call is in flight
    const second = await drive(orchestrator, eventId, c.caseId).catch((e: unknown) => e);
    expect((second as { code?: string }).code).toBe('AI_PROVIDER_BUSY');
    release();
    await first;
    // its retry reads the finished case and has nothing to drive
    expect(await drive(orchestrator, eventId, c.caseId)).toBe('skipped');
    expect(sent).toHaveLength(1);
    expect(await analyses(c.caseId)).toBe(1);
    expect(leaseStore.keys()).toEqual([]);
  });

  test('FIX-PROD-005: what the household said and what the provider answers reach no log line, whichever way the call ends', async () => {
    const marker = `logmarker${randomUUID().replaceAll('-', '')}`;
    logSink.clear();
    const endings: readonly (readonly [string, () => Promise<Response>])[] = [
      ['PRELIMINARY_RESULT_READY', () => Promise.resolve(okResponse(GOOD))],
      ['REVIEW_REQUIRED', () => Promise.resolve(okResponse(undefined, `They said: ${marker}`))],
      ['REVIEW_REQUIRED', () => Promise.resolve(okResponse({ ...GOOD, [marker]: marker }))],
      ['REVIEW_REQUIRED', () => Promise.resolve(new Response(marker, { status: 503 }))],
      ['REVIEW_REQUIRED', () => Promise.resolve(new Response(marker, { status: 400 }))],
      ['REVIEW_REQUIRED', () => Promise.reject(new Error(`no route to ${marker}`))],
    ];
    for (const [status, ending] of endings) {
      const c = await submitted((caseId, frameId) =>
        inTx(async (tx) => {
          await tx.query(
            `INSERT INTO diagnosis.intake_answers (diagnostic_case_id, question_key, answer, answered_at)
           VALUES ($1, 'placeholder_issue_description', to_jsonb($2::text), now())`,
            [caseId, `the tap in the ${marker} drips`],
          );
          await tx.query(
            `INSERT INTO diagnosis.transcripts (diagnostic_case_id, media_asset_id, transcript_text, source_type, recorded_at)
           VALUES ($1, $2, $3, 'HUMAN_REVIEWED', now())`,
            [caseId, frameId, `my name is ${marker}`],
          );
        }),
      );
      sent = [];
      reply = ending;
      await drive(rig(), randomUUID(), c.caseId);
      // positive control: the provider did get both, so they were there to be logged
      expect(sent[0]?.body).toContain(`the tap in the ${marker} drips`);
      expect(sent[0]?.body).toContain(`my name is ${marker}`);
      expect((await state(c.caseId)).status).toBe(status);
    }
    expect(logSink.records.length).toBeGreaterThan(endings.length);
    const logs = JSON.stringify(logSink.records);
    for (const secret of [marker, KEY, 'signature', 'memory://'])
      expect(logs).not.toContain(secret);
  });
});
