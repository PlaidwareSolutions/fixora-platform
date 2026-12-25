import type { Transaction } from '@fixora/platform-database';

import { isWholeAmount } from '../../domain/value-objects/ai-cost.js';
import { isUuid } from '../../domain/value-objects/checks.js';
import { type DiagnosisRuntime, assertAiWorker } from './runtime.js';

/**
 * `RecordAiProviderCall` (FIX-DIAG-012 plan D-3): the AI worker's record of one billed provider
 * answer, usable or not. Only the registered `diagnosis.ai-worker` actor may call it. It appends
 * one row of units and cost and touches no case: the cost of a call is owed whatever became of the
 * analysis. The same call id again records nothing. No audit row and no event: the row is the
 * record, and it names no person.
 */
export interface RecordAiProviderCallInput {
  readonly actor: unknown;
  /** The worker's id of this provider answer. */
  readonly callId: string;
  /** The versions the send ran as, when the active rollout was read. */
  readonly versions?: {
    readonly modelVersionId: string;
    readonly promptVersionId: string;
    readonly ruleVersionId: string;
  };
  readonly inputUnits: number;
  readonly outputUnits: number;
  /** Absent or null: the price list has no price for the call (it is counted as unpriced). */
  readonly costMicroUsd?: number | null;
}

export async function recordAiProviderCall(
  runtime: DiagnosisRuntime,
  tx: Transaction,
  input: RecordAiProviderCallInput,
): Promise<{ readonly recorded: boolean }> {
  const operation = 'RecordAiProviderCall';
  assertAiWorker(runtime, operation, input.actor);
  const cost = input.costMicroUsd ?? null;
  const versions = input.versions;
  // the worker is this platform's own code: a malformed call is a defect, never a client's request
  if (
    !isUuid(input.callId) ||
    !isWholeAmount(input.inputUnits) ||
    !isWholeAmount(input.outputUnits) ||
    (cost !== null && !isWholeAmount(cost)) ||
    (versions !== undefined &&
      !(
        isUuid(versions.modelVersionId) &&
        isUuid(versions.promptVersionId) &&
        isUuid(versions.ruleVersionId)
      ))
  ) {
    throw new TypeError(
      `${operation}: the call id, the units, the cost or the versions are malformed`,
    );
  }
  return runtime.providerCalls.record(tx, {
    id: input.callId,
    purpose: 'DIAGNOSIS',
    modelVersionId: versions?.modelVersionId ?? null,
    promptVersionId: versions?.promptVersionId ?? null,
    ruleVersionId: versions?.ruleVersionId ?? null,
    inputUnits: input.inputUnits,
    outputUnits: input.outputUnits,
    costMicroUsd: cost,
    recordedAt: runtime.clock(),
  });
}
