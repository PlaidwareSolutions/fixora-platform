import { randomUUID } from 'node:crypto';

import { recordAuditEvent } from '@fixora/platform-audit';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Database, Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { PROVIDER_UNAVAILABLE } from '@fixora/platform-adapters';
import { AppError, isAppError } from '@fixora/platform-errors';
import { systemActorId } from '@fixora/platform-events';
import {
  createLogger,
  createMemorySink,
  createTelemetry,
  runWithContext,
} from '@fixora/platform-observability';
import { createMemoryExporter } from '@fixora/platform-observability/testing';
import type { Outbox } from '@fixora/platform-outbox';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { createMemoryObjectStore } from '@fixora/platform-storage/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  AI_WORKER_KEY,
  type DiagnosisApplication,
  type MediaLimits,
  type PropertyContext,
  createDiagnosisApplication,
  createStaticMediaConsent,
  createStaticSafetyPolicy,
} from '../../contracts/application.js';
import {
  type TestHandle,
  closeTestDatabase,
  newId,
  openTestDatabase,
  registerVersions,
  testOutbox,
} from '../../infrastructure/repositories/diagnosis.test-support.js';
import { confirmed } from './safety-answers.test-support.js';

/**
 * FIX-DIAG-005, failure tests of specification section 22 (requirement flow 4, AC-05, AC-06), on a
 * real PostgreSQL: an AI timeout, a provider outage and malformed output route the case to a
 * reviewer and never produce a result; a storage mismatch and a storage outage never verify media;
 * the consent and safety ports fail closed with a stable retryable code and write nothing; the
 * retention-hold port is never called by the commands exercised here (the static scan proves it for all); the outbox is atomic with the change;
 * a policy version change changes the recorded reference. Duplicate delivery of the one consumer this domain has (MEDIA_UPLOADED) is proved by
 * `media-processing.integration.test.ts` (AC-04, line 626); the property consumers of section 10 are
 * not built, so there is nothing else to deliver twice; this file does not repeat it.
 */
const LIMITS: MediaLimits = {
  allowedContentTypes: ['video/mp4', 'audio/mp4'],
  maxSizeBytes: 1_000_000,
  maxAssetsPerCase: 3,
  maxDurationSeconds: null,
};
const worker = { type: 'system', id: systemActorId(AI_WORKER_KEY) } as const;
const policy = (version: string, outcome: 'allow' | 'deny' = 'allow') =>
  ({
    policyName: 'diagnosis.safety-check',
    policyVersion: version,
    outcome,
    reasonCodes: ['TEST_REASON'],
  }) as const;
const context = (): PropertyContext => ({
  propertyId: newId(),
  householdId: newId(),
  version: 3,
  scope: { geography: {} },
  archived: false,
  hasEquipment: () => Promise.resolve(true),
});

describe('FIX-DIAG-005: failure tests (specification section 22)', () => {
  let handle: TestHandle | undefined;
  const consent = createStaticMediaConsent();
  const safety = createStaticSafetyPolicy();
  const store = createMemoryObjectStore();
  const identity = {
    service_name: 'fixora-api',
    service_version: 'test',
    environment: 'development',
  } as const;
  const sink = createMemorySink();
  const logger = createLogger({ identity, sink, level: 'debug' });
  const telemetry = createTelemetry({ identity, exporter: createMemoryExporter() });
  const db = (): Database => {
    if (handle === undefined) throw new Error('database not initialised');
    return handle.database;
  };
  const holdCalls: unknown[] = [];
  const auditActors = new Set<string>();
  const make = (
    extra: Partial<Parameters<typeof createDiagnosisApplication>[0]> = {},
  ): DiagnosisApplication =>
    createDiagnosisApplication({
      database: db(),
      outbox: testOutbox(),
      logger,
      telemetry,
      governance: {
        settings: { maxEvidenceReturns: 1, maxWaitSeconds: null },
        mediaLimits: LIMITS,
      },
      consent,
      safety,
      objectStore: store,
      retentionHold: {
        isHeld: (subject) => {
          holdCalls.push(subject);
          return Promise.reject(new Error('hold port down'));
        },
      },
      audit: (tx, input) => {
        auditActors.add(input.actor.id);
        return recordAuditEvent(tx, input);
      },
      ...extra,
    });
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      db().transaction(work),
    );
  const refusal = async (work: Promise<unknown>): Promise<AppError> => {
    try {
      await work;
    } catch (error) {
      if (isAppError(error)) return error;
      throw error;
    }
    throw new Error('expected a refusal');
  };
  const user = (id: string) => ({ type: 'user', userId: id }) as const;

  beforeAll(async () => {
    handle = await openTestDatabase(testing);
  });
  afterAll(async () => {
    await closeTestDatabase(handle);
  });

  const count = async (sql: string, params: unknown[]): Promise<number> =>
    (await inTx((tx) => tx.query<{ n: number }>(sql, params as never[]))).rows[0]?.n ?? -1;
  const rowsOf = (caseId: string) =>
    Promise.all([
      count('SELECT count(*)::int AS n FROM diagnosis.diagnostic_cases WHERE id = $1', [caseId]),
      count('SELECT version AS n FROM diagnosis.diagnostic_cases WHERE id = $1', [caseId]),
      count('SELECT count(*)::int AS n FROM diagnosis.ai_analyses WHERE diagnostic_case_id = $1', [
        caseId,
      ]),
      count(
        'SELECT count(*)::int AS n FROM diagnosis.safety_checks WHERE diagnostic_case_id = $1',
        [caseId],
      ),
      readOutboxEvents(db(), { aggregateId: caseId }).then((rows) => rows.length),
      Promise.all([...auditActors].map((actorId) => readAuditEvents(db(), { actorId }))).then(
        (all) => all.flat().filter((row) => row.resource_id === caseId).length,
      ),
    ]);

  async function open(app: DiagnosisApplication, ctx = context()) {
    const userId = newId();
    consent.grant(userId);
    const created = await inTx((tx) =>
      app.commands
        .createDiagnosticCase(tx, {
          actor: user(userId),
          body: {},
          propertyContext: ctx,
        })
        .then(confirmed(tx)),
    );
    return { userId, ctx, caseId: created.data.diagnostic_case_id, version: created.data.version };
  }
  async function toAnalyzing(app: DiagnosisApplication) {
    safety.script(policy('v1'));
    const c = await open(app);
    const submitted = await inTx((tx) =>
      app.commands.submitDiagnosticCase(tx, {
        actor: user(c.userId),
        operationId: newId(),
        caseId: c.caseId,
        body: { expected_version: c.version },
        propertyContext: c.ctx,
      }),
    );
    const media = await inTx((tx) =>
      app.commands.startMediaProcessing(tx, {
        actor: worker,
        operationId: newId(),
        caseId: c.caseId,
        expectedVersion: submitted.data.version,
      }),
    );
    const analyzing = await inTx((tx) =>
      app.commands.startAnalysis(tx, {
        actor: worker,
        operationId: newId(),
        caseId: c.caseId,
        expectedVersion: media.data.version,
      }),
    );
    return { ...c, version: analyzing.data.version };
  }
  const events = async (caseId: string): Promise<string[]> =>
    (await readOutboxEvents(db(), { aggregateId: caseId })).map((r) =>
      r.event_type.replace('fixora.diagnosis_ai.', ''),
    );

  test('an AI timeout, a provider outage and malformed output each route to review and never produce a result', async () => {
    const app = make();
    const versions = await inTx((tx) => registerVersions(tx));
    const goodOutput = {
      outcome: 'RESULT_READY',
      providerKey: versions.providerKey,
      modelVersionId: versions.modelVersionId,
      promptVersionId: versions.promptVersionId,
      ruleVersionId: versions.ruleVersionId,
      inputReferences: [{ kind: 'intake_answer', id: newId() }],
      propertyContextVersion: 3,
    };
    const failures: readonly [
      string,
      (
        | { kind: 'failure'; reason: 'TIMEOUT' | 'PROVIDER_ERROR' }
        | { kind: 'output'; output: unknown }
      ),
    ][] = [
      ['timeout', { kind: 'failure', reason: 'TIMEOUT' }],
      ['provider outage', { kind: 'failure', reason: 'PROVIDER_ERROR' }],
      ['output that is not an object', { kind: 'output', output: 'RESULT_READY' }],
      ['an unknown outcome', { kind: 'output', output: { ...goodOutput, outcome: 'ALL_GOOD' } }],
      [
        'a model version nobody registered',
        { kind: 'output', output: { ...goodOutput, modelVersionId: newId() } },
      ],
      [
        'a provider other than the model version names',
        { kind: 'output', output: { ...goodOutput, providerKey: 'another-provider' } },
      ],
      [
        'output with no input references',
        { kind: 'output', output: { ...goodOutput, inputReferences: [] } },
      ],
    ];
    for (const [label, analysis] of failures) {
      const c = await toAnalyzing(app);
      const out = await inTx((tx) =>
        app.commands.recordAIAnalysis(tx, {
          actor: worker,
          operationId: newId(),
          caseId: c.caseId,
          expectedVersion: c.version,
          analysis,
        }),
      );
      expect(out.data, label).toMatchObject({ accepted: false, status: 'REVIEW_REQUIRED' });
      expect(out.data.review_id, label).not.toBeNull();
      // no analysis was recorded and no result or scope event was published
      expect(
        await count(
          'SELECT count(*)::int AS n FROM diagnosis.ai_analyses WHERE diagnostic_case_id = $1',
          [c.caseId],
        ),
        label,
      ).toBe(0);
      const types = await events(c.caseId);
      expect(types, label).toContain('human_review_requested');
      expect(types, label).not.toContain('diagnostic_result_ready');
      expect(types, label).not.toContain('ai_analysis_completed');
    }
  });

  test('storage: a mismatching object is rejected and a storage outage verifies nothing', async () => {
    const c = await open(make());
    const app = make();
    const ask = () =>
      inTx((tx) =>
        app.commands.requestMediaUpload(tx, {
          propertyContext: context(),
          actor: user(c.userId),
          operationId: newId(),
          caseId: c.caseId,
          body: { content_type: 'video/mp4', size_bytes: 1000, purpose: 'diagnostic_original' },
        }),
      );
    const first = await ask();
    store.put(`diagnostics/${c.caseId}/original/${first.data.asset_id}`, {
      contentType: 'video/mp4',
      sizeBytes: 999,
    });
    const mismatch = await inTx((tx) =>
      app.commands.confirmMediaUpload(tx, {
        actor: user(c.userId),
        operationId: newId(),
        caseId: c.caseId,
        assetId: first.data.asset_id,
      }),
    );
    expect(mismatch.data).toMatchObject({ verified: false, processing_status: 'REJECTED' });

    // an outage of the store while confirming: the stable provider code propagates, the asset stays unverified
    const second = await ask();
    const broken = make({
      objectStore: {
        bucket: store.bucket,
        signUpload: (input) => store.signUpload(input),
        signRead: (input) => store.signRead(input),
        inspect: () => Promise.reject(new AppError(PROVIDER_UNAVAILABLE)),
        delete: (key, context) => store.delete(key, context),
      },
    });
    const outage = await inTx((tx) =>
      broken.commands.confirmMediaUpload(tx, {
        actor: user(c.userId),
        operationId: newId(),
        caseId: c.caseId,
        assetId: second.data.asset_id,
      }),
    ).then(
      () => new Error('accepted'),
      (error: unknown) => error,
    );
    expect(isAppError(outage) ? [outage.code, outage.retryable] : String(outage)).toEqual([
      'PROVIDER_UNAVAILABLE',
      true,
    ]);
    const asset = await inTx((tx) =>
      tx.query<{ verified_at: Date | null; processing_status: string }>(
        'SELECT verified_at, processing_status FROM diagnosis.media_assets WHERE id = $1',
        [second.data.asset_id],
      ),
    );
    expect(asset.rows[0]).toMatchObject({ verified_at: null });
    expect(asset.rows[0]?.processing_status).not.toBe('PROCESSED');
  });

  test('AC-05: the consent port and the safety port fail closed with a stable retryable code and write nothing', async () => {
    const app = make();
    const c = await open(app);
    // consent: a failing read refuses the upload request
    consent.fail(new Error('identity down'));
    const consentFailure = await refusal(
      inTx((tx) =>
        app.commands.requestMediaUpload(tx, {
          propertyContext: context(),
          actor: user(c.userId),
          operationId: newId(),
          caseId: c.caseId,
          body: { content_type: 'video/mp4', size_bytes: 10, purpose: 'diagnostic_original' },
        }),
      ),
    );
    consent.fail(undefined);
    expect([consentFailure.code, consentFailure.retryable]).toEqual([
      'DIAGNOSIS_CONSENT_UNAVAILABLE',
      true,
    ]);
    expect(
      await count(
        'SELECT count(*)::int AS n FROM diagnosis.media_assets WHERE owner_entity_id = $1',
        [c.caseId],
      ),
    ).toBe(0);

    // safety policy: a failing evaluation refuses the submit; the case stays a draft
    const before = await rowsOf(c.caseId);
    safety.script(new Error('policy engine down'));
    const policyFailure = await refusal(
      inTx((tx) =>
        app.commands.submitDiagnosticCase(tx, {
          actor: user(c.userId),
          operationId: newId(),
          caseId: c.caseId,
          body: { expected_version: c.version },
          propertyContext: c.ctx,
        }),
      ),
    );
    expect([policyFailure.code, policyFailure.retryable]).toEqual([
      'DIAGNOSIS_SAFETY_POLICY_UNAVAILABLE',
      true,
    ]);
    expect(await rowsOf(c.caseId)).toEqual(before);

    // a malformed decision is a failure too, never an allow
    safety.script({
      policyName: 'x',
      policyVersion: 'not-a-version',
      outcome: 'allow',
      reasonCodes: ['R'],
    } as never);
    const malformed = await refusal(
      inTx((tx) =>
        app.commands.submitDiagnosticCase(tx, {
          actor: user(c.userId),
          operationId: newId(),
          caseId: c.caseId,
          body: { expected_version: c.version },
          propertyContext: c.ctx,
        }),
      ),
    );
    expect(malformed.code).toBe('DIAGNOSIS_SAFETY_POLICY_UNAVAILABLE');
    expect(await rowsOf(c.caseId)).toEqual(before);
  });

  test('AC-05, the hold port: the commands run here (create to escalation) never call it; that no command references it at all is the static scan of retention-hold-scan.test.ts', async () => {
    const app = make();
    holdCalls.length = 0;
    const versions = await inTx((tx) => registerVersions(tx));
    const c = await toAnalyzing(app);
    await inTx((tx) =>
      app.commands.recordAIAnalysis(tx, {
        actor: worker,
        operationId: newId(),
        caseId: c.caseId,
        expectedVersion: c.version,
        analysis: {
          kind: 'output',
          output: {
            outcome: 'SAFETY_ESCALATION',
            providerKey: versions.providerKey,
            modelVersionId: versions.modelVersionId,
            promptVersionId: versions.promptVersionId,
            ruleVersionId: versions.ruleVersionId,
            inputReferences: [{ kind: 'intake_answer', id: newId() }],
            propertyContextVersion: 3,
          },
        },
      }),
    );
    expect(holdCalls).toEqual([]);
    expect(app.retentionHold).toBeDefined();
  });

  test('outbox atomicity: a failing append undoes the routing, its audit row and its operation id', async () => {
    const real = testOutbox();
    const failing: Outbox = {
      async append(tx, input) {
        const stored = await real.append(tx, input);
        if (input.event_type.endsWith('human_review_requested')) throw new Error('append down');
        return stored;
      },
    };
    safety.script(policy('v2', 'deny'));
    const app = make();
    const c = await open(app);
    const submitted = await inTx((tx) =>
      app.commands.submitDiagnosticCase(tx, {
        actor: user(c.userId),
        operationId: newId(),
        caseId: c.caseId,
        body: { expected_version: c.version },
        propertyContext: c.ctx,
      }),
    );
    const media = await inTx((tx) =>
      app.commands.startMediaProcessing(tx, {
        actor: worker,
        operationId: newId(),
        caseId: c.caseId,
        expectedVersion: submitted.data.version,
      }),
    );
    const before = await rowsOf(c.caseId);
    const operationId = newId();
    const input = {
      actor: user(newId()),
      operationId,
      caseId: c.caseId,
      body: { expected_version: media.data.version },
    };
    await expect(
      inTx((tx) => make({ outbox: failing }).commands.routeHeldCaseToReview(tx, input)),
    ).rejects.toThrow('append down');
    expect(await rowsOf(c.caseId)).toEqual(before);
    expect(
      await count(
        'SELECT count(*)::int AS n FROM diagnosis.human_reviews WHERE diagnostic_case_id = $1',
        [c.caseId],
      ),
    ).toBe(0);
    // the operation id was rolled back with it, so the same attempt now succeeds
    const routed = await inTx((tx) => app.commands.routeHeldCaseToReview(tx, input));
    expect(routed.data.status).toBe('REVIEW_REQUIRED');
  });

  test('policy versions: a decision records the policy name and version, and a changed version changes the recorded reference', async () => {
    const app = make();
    const recorded: { name: string | null; version: number | null; decision: string | null }[] = [];
    for (const version of ['v1', 'v2', 'v7']) {
      safety.script(policy(version));
      const c = await open(app);
      const out = await inTx((tx) =>
        app.commands.submitDiagnosticCase(tx, {
          actor: user(c.userId),
          operationId: newId(),
          caseId: c.caseId,
          body: { expected_version: c.version },
          propertyContext: c.ctx,
        }),
      );
      expect(out.data.safety_check).toMatchObject({ outcome: 'allow' });
      const row = await inTx((tx) =>
        tx.query<{ policy_name: string; policy_version: number; decision_id: string }>(
          'SELECT policy_name, policy_version, decision_id FROM diagnosis.safety_checks WHERE diagnostic_case_id = $1',
          [c.caseId],
        ),
      );
      recorded.push({
        name: row.rows[0]?.policy_name ?? null,
        version: row.rows[0]?.policy_version ?? null,
        decision: row.rows[0]?.decision_id ?? null,
      });
      // and the event names the same decision
      const submitted = (await readOutboxEvents(db(), { aggregateId: c.caseId })).find((e) =>
        e.event_type.endsWith('diagnostic_case_submitted'),
      );
      expect(submitted?.payload_json).toMatchObject({
        safety_policy_decision_id: row.rows[0]?.decision_id,
        safety_check_outcome: 'allow',
      });
    }
    expect(recorded.map((r) => r.name)).toEqual(Array(3).fill('diagnosis.safety-check'));
    expect(recorded.map((r) => r.version)).toEqual([1, 2, 7]);
    expect(new Set(recorded.map((r) => r.decision)).size).toBe(3);
  });

  test('AC-06: no media, transcript, signed link, object key, answer or note appears in any log line or error', async () => {
    const needles = ['needle-intake-answer-leaking-pipe'];
    const app = make();
    const c = await open(app);
    consent.grant(c.userId);
    const ask = await inTx((tx) =>
      app.commands.requestMediaUpload(tx, {
        propertyContext: context(),
        actor: user(c.userId),
        operationId: newId(),
        caseId: c.caseId,
        body: { content_type: 'video/mp4', size_bytes: 500, purpose: 'diagnostic_original' },
      }),
    );
    const key = `diagnostics/${c.caseId}/original/${ask.data.asset_id}`;
    store.put(key, { contentType: 'video/mp4', sizeBytes: 500 });
    await inTx((tx) =>
      app.commands.confirmMediaUpload(tx, {
        actor: user(c.userId),
        operationId: newId(),
        caseId: c.caseId,
        assetId: ask.data.asset_id,
      }),
    );
    const version = await count(
      'SELECT version AS n FROM diagnosis.diagnostic_cases WHERE id = $1',
      [c.caseId],
    );
    await inTx((tx) =>
      app.commands.recordIntakeAnswer(tx, {
        actor: user(c.userId),
        operationId: newId(),
        caseId: c.caseId,
        body: { expected_version: version, question_key: 'noise', answer: needles[0] },
      }),
    );
    // a refusal carries no value: provoke one (a stale version) and read its message and details
    const errors: unknown[] = [
      await inTx((tx) =>
        app.commands.recordIntakeAnswer(tx, {
          actor: user(c.userId),
          operationId: newId(),
          caseId: c.caseId,
          body: { expected_version: 999, question_key: 'noise', answer: needles[0] },
        }),
      ).catch((error: unknown) => error),
    ];
    expect(isAppError(errors[0]) ? errors[0].code : undefined).toBe('VERSION_CONFLICT');
    const link = ask.data.upload_url;
    const everything = JSON.stringify([
      sink.records,
      errors.map((e) =>
        isAppError(e) ? { code: e.code, message: e.message, details: e.details } : String(e),
      ),
    ]);
    expect(everything).not.toContain(key);
    expect(everything).not.toContain(link);
    expect(everything).not.toContain(needles[0]);
    expect(everything).not.toMatch(/memory:\/\//);
    expect(everything).not.toMatch(
      /diagnostics\/[0-9a-f-]{36}\/(original|frames|audio|processed)\//,
    );
    // the positive control: the same values sent through the real logger onto this sink are found
    logger.info('positive control', { detail: key, link, answer: needles[0] });
    const probed = JSON.stringify(sink.records);
    expect(probed).toContain(key);
    expect(probed).toContain(needles[0]);
  });
});
