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
import { noActiveVersionError } from '@fixora/platform-policy';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { type IdentityApi, startIdentityApi } from '../test-support/identity-api.js';
import { composeDiagnosis } from './diagnosis.js';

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
});
