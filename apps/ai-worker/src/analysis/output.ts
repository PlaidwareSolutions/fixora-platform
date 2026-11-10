import { isRecord } from '@fixora/shared-types';

import type { ProviderAnswer } from './ports.js';

/**
 * `ValidateStructuredAIOutput` (specification section 16; Constitution section 11 rule 9): the one
 * place a provider's answer is accepted for recording. The envelope is versioned: only version 1 is
 * known, and an answer that names another version, is not a plain object, or carries a malformed
 * usage report is refused. The `output` inside is still `unknown`: `RecordAIAnalysis` validates its
 * shape strictly (closed keys, registered version ids, evidence of this case), and an output it
 * rejects sends the case to review. A refused answer is never retried: the same call would
 * produce the same shape.
 */
export const STRUCTURED_OUTPUT_VERSION = 1;

export type ValidatedAnswer =
  | { readonly ok: true; readonly output: unknown; readonly usage: ProviderAnswer['usage'] }
  | { readonly ok: false };

const isUnits = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

/**
 * The usage a provider reports, if the report is well formed, read from any answer (even one that is
 * refused as a result): a billed call is counted whatever came back.
 */
export function readUsage(answer: unknown): ProviderAnswer['usage'] {
  if (!isRecord(answer) || !isRecord(answer.usage)) return undefined;
  const { inputUnits, outputUnits } = answer.usage;
  return isUnits(inputUnits) && isUnits(outputUnits) ? { inputUnits, outputUnits } : undefined;
}

export function validateProviderAnswer(answer: unknown): ValidatedAnswer {
  if (!isRecord(answer) || Array.isArray(answer)) return { ok: false };
  if (answer.schemaVersion !== STRUCTURED_OUTPUT_VERSION) return { ok: false };
  const output = answer.output;
  if (!isRecord(output) || Array.isArray(output)) return { ok: false };
  const usage = answer.usage;
  if (usage === undefined) return { ok: true, output, usage: undefined };
  if (!isRecord(usage) || !isUnits(usage.inputUnits) || !isUnits(usage.outputUnits)) {
    return { ok: false };
  }
  return {
    ok: true,
    output,
    usage: { inputUnits: usage.inputUnits, outputUnits: usage.outputUnits },
  };
}

/** The cost an adapter reports in whole micro-US-dollars, if the report is well formed. */
export function readCost(answer: unknown): number | undefined {
  if (!isRecord(answer)) return undefined;
  const { costMicroUsd } = answer;
  return isUnits(costMicroUsd) ? costMicroUsd : undefined;
}
