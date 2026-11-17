import { randomUUID } from 'node:crypto';

import {
  AI_WORKER_KEY,
  createStaticMediaConsent,
  createStaticSafetyPolicy,
} from '@fixora/domain-diagnosis-ai/application';
import type { Transaction } from '@fixora/platform-database';
import { findRepositoryRoot, loadEventContracts, systemActorId } from '@fixora/platform-events';
import {
  NOOP_TELEMETRY,
  createLogger,
  createMemorySink,
  runWithContext,
} from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';
import { loadServerConfig } from '@fixora/platform-config';
import { noActiveVersionError } from '@fixora/platform-policy';
import { createMemoryObjectStore } from '@fixora/platform-storage/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { apiSection, apiSettingsFrom } from '../config.js';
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
 * FIX-VS-002 F-1 (OD-W2-02, decided 2026-11-08): the decided limits travel from the environment
 * through the validated configuration into the composition the API really builds, so an upload
 * within them is admitted, one beyond a limit is refused with the existing code, and a composition
 * whose keys are unset keeps refusing (fail closed). The values here are the Staging manifest's.
 */
describe('the API composition carries the decided media limits', () => {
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

  const environmentValues = {
    APP_ENV: 'staging',
    NODE_ENV: 'test',
    SERVICE_NAME: 'fixora-api',
    SERVICE_VERSION: 'test',
    PORT: '8080',
    API_BODY_LIMIT_BYTES: '1048576',
    API_REQUEST_TIMEOUT_MS: '10000',
    API_HEALTH_CHECK_TIMEOUT_MS: '2000',
    API_CORS_ALLOWED_ORIGINS: 'none',
  };
  const decided = {
    DIAGNOSIS_MEDIA_ALLOWED_CONTENT_TYPES:
      'image/jpeg,image/png,image/heic,video/mp4,video/quicktime',
    DIAGNOSIS_MEDIA_MAX_SIZE_BYTES: '524288000',
    DIAGNOSIS_MEDIA_MAX_ASSETS_PER_CASE: '13',
    DIAGNOSIS_MEDIA_MAX_DURATION_SECONDS: '60',
  };

  async function open(source: Record<string, string>) {
    const repositoryRoot = findRepositoryRoot(process.cwd());
    if (repositoryRoot === undefined) throw new Error('no repository root');
    const settings = apiSettingsFrom(
      loadServerConfig({ source, sections: [apiSection] }).config.api,
      'staging',
    );
    const consent = createStaticMediaConsent();
    const application = composeDiagnosis({
      database: a().database,
      logger: createLogger({
        identity: { service_name: 'fixora-api', service_version: 'test', environment: 'staging' },
        sink: createMemorySink(),
      }),
      telemetry: NOOP_TELEMETRY,
      consent,
      safety: createStaticSafetyPolicy(),
      retentionHold: { isHeld: () => Promise.resolve(false) },
      environment: 'staging',
      outbox: createOutbox({ contracts: loadEventContracts({ repositoryRoot }) }),
      objectStore: createMemoryObjectStore(),
      mediaLimits: settings.mediaLimits,
    });
    const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
      runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
        a().faults.transaction(work),
      );
    const userId = randomUUID();
    consent.grant(userId);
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
    const request = (body: unknown) =>
      inTx((tx) =>
        application.commands.requestMediaUpload(tx, {
          propertyContext: context,
          actor: { type: 'user', userId },
          operationId: randomUUID(),
          caseId,
          body,
        }),
      );
    const requirements = () => application.queries.getCaptureRequirements(caseId);
    return { request, requirements };
  }
  const refusalCode = async (promise: Promise<unknown>): Promise<string | undefined> => {
    try {
      await promise;
      return undefined;
    } catch (error) {
      return (error as { code?: string }).code;
    }
  };

  test('admits an upload within the decided limits', async () => {
    const { request } = await open({ ...environmentValues, ...decided });
    const admitted = await request({
      content_type: 'video/mp4',
      size_bytes: 524288000,
      purpose: 'diagnostic_original',
    });
    expect(admitted.data.upload_url).toBeTruthy();
    const photo = await request({
      content_type: 'image/heic',
      size_bytes: 3_000_000,
      purpose: 'diagnostic_original',
    });
    expect(photo.data.asset_id).toBeTruthy();
  });

  test('refuses an upload beyond a limit with DIAGNOSIS_MEDIA_LIMIT_EXCEEDED', async () => {
    const { request } = await open({ ...environmentValues, ...decided });
    expect(
      await refusalCode(
        request({
          content_type: 'video/mp4',
          size_bytes: 524288001,
          purpose: 'diagnostic_original',
        }),
      ),
    ).toBe('DIAGNOSIS_MEDIA_LIMIT_EXCEEDED');
    // a type outside the decided list (audio carries no decided type)
    expect(
      await refusalCode(
        request({ content_type: 'image/webp', size_bytes: 1000, purpose: 'diagnostic_original' }),
      ),
    ).toBe('DIAGNOSIS_MEDIA_LIMIT_EXCEEDED');
  });

  test('with the keys unset the limits stay null and an upload keeps refusing with DIAGNOSIS_MEDIA_LIMITS_NOT_SET', async () => {
    const { request, requirements } = await open(environmentValues);
    expect(
      await refusalCode(
        request({ content_type: 'video/mp4', size_bytes: 1000, purpose: 'diagnostic_original' }),
      ),
    ).toBe('DIAGNOSIS_MEDIA_LIMITS_NOT_SET');
    expect((await requirements()).media_limits).toBeNull();
  });

  test('the capture-requirements response serves the configured values', async () => {
    const { requirements } = await open({ ...environmentValues, ...decided });
    expect((await requirements()).media_limits).toEqual({
      allowed_content_types: [
        'image/jpeg',
        'image/png',
        'image/heic',
        'video/mp4',
        'video/quicktime',
      ],
      max_size_bytes: 524288000,
      max_assets_per_case: 13,
      max_duration_seconds: 60,
    });
  });
});
