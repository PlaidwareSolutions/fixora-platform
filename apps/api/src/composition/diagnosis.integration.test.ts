import { randomUUID } from 'node:crypto';

import {
  AI_WORKER_KEY,
  createStaticMediaConsent,
  createStaticSafetyPolicy,
} from '@fixora/domain-diagnosis-ai/application';
import type { Transaction } from '@fixora/platform-database';
import { SecretValue } from '@fixora/platform-config';
import { createDiagnosisApplication } from '@fixora/domain-diagnosis-ai/application';
import { createR2ObjectStore } from '@fixora/platform-storage';
import { findRepositoryRoot, loadEventContracts, systemActorId } from '@fixora/platform-events';
import {
  NOOP_TELEMETRY,
  createLogger,
  createMemorySink,
  runWithContext,
} from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';
import { noActiveVersionError } from '@fixora/platform-policy';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { TEST_MEDIA_LIMITS } from '../test-support/diagnosis-api.js';
import { type IdentityApi, startIdentityApi } from '../test-support/identity-api.js';
import { composeDiagnosis, diagnosisApplicationOptions } from './diagnosis.js';

/**
 * FIX-DIAG-007, founder decision of 2026-11-06 (OD-DIAG-003-01, the count): over the composition the
 * API really has (`composeDiagnosis`, not an injected setting), in Development and in Staging, a case
 * held for a person may go back for more evidence twice and not a third time.
 */
const worker = { type: 'system', id: systemActorId(AI_WORKER_KEY) } as const;

describe('the API composition governs the evidence-return count', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  beforeAll(async () => {
    api = await startIdentityApi({});
  });
  afterAll(async () => {
    await api?.close();
  });

  for (const environment of ['development', 'staging'] as const) {
    test(`${environment}: a held case goes back twice, a third return is refused`, async () => {
      const repositoryRoot = findRepositoryRoot(process.cwd());
      if (repositoryRoot === undefined) throw new Error('no repository root');
      const safety = createStaticSafetyPolicy();
      safety.script(noActiveVersionError());
      const application = composeDiagnosis({
        database: a().database,
        logger: createLogger({
          identity: { service_name: 'fixora-api', service_version: 'test', environment },
          sink: createMemorySink(),
        }),
        telemetry: NOOP_TELEMETRY,
        consent: createStaticMediaConsent(),
        safety,
        retentionHold: { isHeld: () => Promise.resolve(false) },
        environment,
        outbox: createOutbox({ contracts: loadEventContracts({ repositoryRoot }) }),
      });
      const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
        runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
          a().faults.transaction(work),
        );
      const userId = randomUUID();
      const context = {
        propertyId: randomUUID(),
        householdId: randomUUID(),
        version: 1,
        scope: { geography: {} },
        archived: false,
        hasEquipment: () => Promise.resolve(true),
      };
      const created = await inTx((tx) =>
        application.commands.createDiagnosticCase(tx, {
          actor: { type: 'user', userId },
          body: {},
          propertyContext: context,
        }),
      );
      const caseId = created.data.diagnostic_case_id;
      let version = created.data.version;
      const reviewer = randomUUID();
      const outcomes: string[] = [];
      for (let round = 1; round <= 3; round += 1) {
        const submitted = await inTx((tx) =>
          application.commands.submitDiagnosticCase(tx, {
            actor: { type: 'user', userId },
            operationId: randomUUID(),
            caseId,
            body: { expected_version: version },
            propertyContext: context,
          }),
        );
        const processing = await inTx((tx) =>
          application.commands.startMediaProcessing(tx, {
            actor: worker,
            operationId: randomUUID(),
            caseId,
            expectedVersion: submitted.data.version,
          }),
        );
        const routed = await inTx((tx) =>
          application.commands.routeHeldCaseToReview(tx, {
            actor: worker,
            operationId: randomUUID(),
            caseId,
            body: { expected_version: processing.data.version },
          }),
        );
        const reviewId = String(routed.data.review_id);
        const started = await inTx((tx) =>
          application.commands.startHumanReview(tx, {
            actor: { type: 'user', userId: reviewer },
            operationId: randomUUID(),
            reviewId,
            body: { expected_version: routed.data.version },
          }),
        );
        try {
          await inTx((tx) =>
            application.commands.requestMoreEvidence(tx, {
              actor: { type: 'user', userId: reviewer },
              operationId: randomUUID(),
              reviewId,
              body: { expected_version: started.data.case_version },
            }),
          );
          outcomes.push('returned');
          const row = await a().admin.rows<{ version: number }>(
            'SELECT version FROM diagnosis.diagnostic_cases WHERE id = $1',
            [caseId],
          );
          version = Number(row[0]?.version);
        } catch (error) {
          outcomes.push((error as { code?: string }).code ?? 'error');
          break;
        }
      }
      // twice, then the limit: the governed count of the composition, not a test setting
      expect(outcomes).toEqual(['returned', 'returned', 'DIAGNOSIS_REVIEW_OUTCOME_UNROUTABLE']);
    });
  }

  // FIX-VS-002 Part 2 (A-51, review m3): the options the API really builds list no recommendation
  // code, so over the real composition an AI result under ANY code is refused. The refusal comes
  // before any read, so the case need not exist. The codes include every founder round 16 interim
  // code (INTERIM, pending counsel review), which no composition approves.
  for (const environment of ['development', 'staging'] as const) {
    test(`${environment}: the composition lists no recommendation code, so no AI publish succeeds`, async () => {
      const repositoryRoot = findRepositoryRoot(process.cwd());
      if (repositoryRoot === undefined) throw new Error('no repository root');
      const dependencies = {
        database: a().database,
        logger: createLogger({
          identity: { service_name: 'fixora-api', service_version: 'test', environment },
          sink: createMemorySink(),
        }),
        telemetry: NOOP_TELEMETRY,
        consent: createStaticMediaConsent(),
        safety: createStaticSafetyPolicy(),
        retentionHold: { isHeld: () => Promise.resolve(false) },
        environment,
        outbox: createOutbox({ contracts: loadEventContracts({ repositoryRoot }) }),
      };
      expect(
        diagnosisApplicationOptions(dependencies).governance?.settings
          .approvedRecommendationCodes ?? [],
      ).toEqual([]);
      const application = composeDiagnosis(dependencies);
      for (const code of [
        'NO_ACTION_NEEDED',
        'MONITOR_AND_REINSPECT',
        'PROFESSIONAL_REPAIR_RECOMMENDED',
        'REPLACEMENT_RECOMMENDED',
        'ONSITE_INSPECTION_REQUIRED',
        'SAFETY_REMEDIATION_REQUIRED',
        'WORN_CARTRIDGE',
      ]) {
        let refused: unknown;
        try {
          await runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
            a().faults.transaction((tx) =>
              application.commands.publishPreliminaryResult(tx, {
                actor: worker,
                operationId: randomUUID(),
                caseId: randomUUID(),
                expectedVersion: 1,
                recommendationCode: code,
              }),
            ),
          );
        } catch (error) {
          refused = error;
        }
        expect((refused as { code?: string } | undefined)?.code, code).toBe(
          'DIAGNOSIS_RECOMMENDATION_CODE_NOT_APPROVED',
        );
      }
    });
  }
});

/**
 * FIX-VS-002 Part 2 (runbook item 9): over the composition the API really builds and PostgreSQL, the
 * Diagnosis object store is what the bootstrap passes. With the real R2 adapter (its settings are
 * those the five storage keys load; it signs locally and its only network call, `inspect`, goes to a
 * stand-in `fetch`, so R2 is never reached) an upload request passes the store check and reaches the
 * media-limits check; without a store the refusal is `DIAGNOSIS_STORAGE_UNAVAILABLE`.
 */
describe('the API composition wires the Diagnosis object store (FIX-VS-002 Part 2)', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  beforeAll(async () => {
    api = await startIdentityApi({});
  });
  afterAll(async () => {
    await api?.close();
  });

  const settings = {
    accountId: '0123456789abcdef0123456789abcdef',
    bucket: 'fixora-staging-private',
    accessKeyId: new SecretValue('fixture-access-key-value'),
    secretAccessKey: new SecretValue('fixture-secret-key-value'),
    signedUrlTtlSeconds: 900,
  };
  const headCalls: string[] = [];
  let storedSize = 1000;
  const standIn = ((url: string | URL | Request) => {
    headCalls.push(String(url));
    return Promise.resolve(
      new Response(null, {
        status: 200,
        headers: { 'content-length': String(storedSize), 'content-type': 'video/mp4' },
      }),
    );
  }) as typeof fetch;

  const dependencies = (environment: 'development' | 'staging') => {
    const repositoryRoot = findRepositoryRoot(process.cwd());
    if (repositoryRoot === undefined) throw new Error('no repository root');
    const consent = createStaticMediaConsent();
    return {
      consent,
      deps: {
        database: a().database,
        logger: createLogger({
          identity: { service_name: 'fixora-api', service_version: 'test', environment },
          sink: createMemorySink(),
        }),
        telemetry: NOOP_TELEMETRY,
        consent,
        safety: createStaticSafetyPolicy(),
        retentionHold: { isHeld: () => Promise.resolve(false) },
        environment,
        outbox: createOutbox({ contracts: loadEventContracts({ repositoryRoot }) }),
      },
    };
  };
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      a().faults.transaction(work),
    );
  const property = {
    propertyId: randomUUID(),
    householdId: randomUUID(),
    version: 1,
    scope: { geography: {} },
    archived: false,
    hasEquipment: () => Promise.resolve(true),
  };
  const video = { content_type: 'video/mp4', size_bytes: 1000, purpose: 'diagnostic_original' };

  for (const environment of ['development', 'staging'] as const) {
    test(`${environment}: with a store the upload request passes the store check; without one it refuses DIAGNOSIS_STORAGE_UNAVAILABLE`, async () => {
      const { deps } = dependencies(environment);
      const request = async (application: ReturnType<typeof composeDiagnosis>) => {
        try {
          await inTx((tx) =>
            application.commands.requestMediaUpload(tx, {
              actor: { type: 'user', userId: randomUUID() },
              operationId: randomUUID(),
              caseId: randomUUID(),
              body: video,
              propertyContext: property,
            }),
          );
        } catch (error) {
          return (error as { code?: string }).code;
        }
        return undefined;
      };
      const store = createR2ObjectStore({ settings, fetch: standIn });
      // present: past the store check, at the media-limits check (no limits are set in any composition yet)
      expect(await request(composeDiagnosis({ ...deps, objectStore: store }))).toBe(
        'DIAGNOSIS_MEDIA_LIMITS_NOT_SET',
      );
      // absent: today's refusal, unchanged
      expect(await request(composeDiagnosis(deps))).toBe('DIAGNOSIS_STORAGE_UNAVAILABLE');
    });
  }

  test('the signed-link round trip the routes serve: request, upload link on the bucket, confirm through inspect', async () => {
    const { deps, consent } = dependencies('staging');
    const base = diagnosisApplicationOptions({
      ...deps,
      objectStore: createR2ObjectStore({ settings, fetch: standIn }),
    });
    const application = createDiagnosisApplication({
      ...base,
      governance: { ...base.governance, mediaLimits: TEST_MEDIA_LIMITS } as NonNullable<
        typeof base.governance
      >,
    });
    const userId = randomUUID();
    consent.grant(userId);
    const actor = { type: 'user', userId } as const;
    const created = await inTx((tx) =>
      application.commands.createDiagnosticCase(tx, { actor, body: {}, propertyContext: property }),
    );
    const caseId = created.data.diagnostic_case_id;
    const asked = await inTx((tx) =>
      application.commands.requestMediaUpload(tx, {
        actor,
        operationId: randomUUID(),
        caseId,
        body: video,
        propertyContext: property,
      }),
    );
    const link = new URL(String(asked.data.upload_url));
    expect(link.origin).toBe(`https://${settings.accountId}.r2.cloudflarestorage.com`);
    expect(link.pathname).toBe(
      `/${settings.bucket}/diagnostics/${caseId}/original/${String(asked.data.asset_id)}`,
    );
    expect(link.searchParams.get('X-Amz-Expires')).toBe('900');
    expect(link.searchParams.get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/);
    expect(asked.data.method).toBe('PUT');
    expect(asked.data.required_headers).toMatchObject({ 'if-none-match': '*' });
    expect(JSON.stringify(asked.data)).not.toContain('fixture-secret-key-value');
    // the access key id is part of a presigned link by design (X-Amz-Credential); the secret never is
    expect(link.searchParams.get('X-Amz-Credential')).toContain('fixture-access-key-value');
    // the object is "uploaded" at the size signed for; the confirm reads it through the adapter's inspect
    storedSize = 1000;
    const confirmed = await inTx((tx) =>
      application.commands.confirmMediaUpload(tx, {
        actor,
        operationId: randomUUID(),
        caseId,
        assetId: String(asked.data.asset_id),
      }),
    );
    expect(confirmed.data.verified).toBe(true);
    expect(headCalls).toHaveLength(1);
    expect(new URL(headCalls[0] ?? '').pathname).toBe(link.pathname);
  });
});
