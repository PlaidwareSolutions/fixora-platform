/**
 * The scripted pipeline of the browser suites (FIX-HO-006 D8). On `main` nothing but the AI worker
 * moves a case past `SUBMITTED` (the orchestrator of FIX-DIAG-007 is not switched on anywhere), so a
 * browser test cannot reach a later step through a public route. This calls **the real application
 * commands** as the registered AI worker, one step at a time; it writes no row itself and decides
 * nothing the commands do not. Test-only: under `src/test-support/`, excluded from the build.
 */
import { randomUUID } from 'node:crypto';

import { AI_WORKER_KEY, type DiagnosisApplication } from '@fixora/domain-diagnosis-ai/application';
import type { Database } from '@fixora/platform-database';
import { systemActorId } from '@fixora/platform-events';
import { runWithContext } from '@fixora/platform-observability';

export const PIPELINE_STEPS = Object.freeze([
  'processing',
  'route',
  'analyse',
  'analysis-failed',
  'publish',
] as const);
export type PipelineStep = (typeof PIPELINE_STEPS)[number];

export function isPipelineStep(value: unknown): value is PipelineStep {
  return PIPELINE_STEPS.some((step) => step === value);
}

const worker = Object.freeze({ type: 'system', id: systemActorId(AI_WORKER_KEY) } as const);

export async function advanceCase(
  application: DiagnosisApplication,
  database: Database,
  caseId: string,
  step: PipelineStep,
): Promise<{ readonly status: string }> {
  return runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, async () => {
    const current = await database.transaction(() => application.queries.getDiagnosticCase(caseId));
    const base = { actor: worker, operationId: randomUUID(), caseId };
    const expectedVersion = current.version;
    const c = application.commands;
    const done = await database.transaction(async (tx) => {
      switch (step) {
        case 'processing':
          return (await c.startMediaProcessing(tx, { ...base, expectedVersion })).data;
        case 'route':
          return (
            await c.routeHeldCaseToReview(tx, {
              ...base,
              body: { expected_version: expectedVersion },
            })
          ).data;
        case 'analyse':
          return (await c.startAnalysis(tx, { ...base, expectedVersion })).data;
        case 'analysis-failed':
          return (
            await c.recordAIAnalysis(tx, {
              ...base,
              expectedVersion,
              analysis: { kind: 'failure', reason: 'TIMEOUT' },
            })
          ).data;
        case 'publish':
          return (
            await c.publishPreliminaryResult(tx, {
              ...base,
              expectedVersion,
              recommendationCode: 'RECOMMENDATION_CODE_FOR_TESTS',
            })
          ).data;
      }
    });
    return { status: done.status };
  });
}
