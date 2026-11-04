import { type AnalysisOutcome, isAnalysisOutcome } from '../value-objects/vocabulary.js';

/**
 * What may cross from a provider into a state change (invariant 4, decision D-3). Provider output
 * is `unknown` until `classifyProviderOutput` accepts it; an operation takes only the recorded,
 * validated analysis or a failure reason. The raw value is never returned, logged or put in an
 * error: a rejected output is only the closed reason `MALFORMED_OUTPUT`.
 */

export const ANALYSIS_FAILURE_REASONS = Object.freeze([
  'TIMEOUT',
  'PROVIDER_ERROR',
  'MALFORMED_OUTPUT',
] as const);
export type AnalysisFailureReason = (typeof ANALYSIS_FAILURE_REASONS)[number];

export type ProviderOutputClassification =
  | { readonly ok: true; readonly outcome: AnalysisOutcome }
  | { readonly ok: false; readonly reason: 'MALFORMED_OUTPUT' };

/**
 * Accepts a plain object whose own `outcome` is one of the five closed outcomes. Text, arrays,
 * `null`, an unknown outcome or anything else is `MALFORMED_OUTPUT`. A timeout or an adapter error
 * never reaches this function: the caller reports `TIMEOUT` or `PROVIDER_ERROR` directly.
 */
export function classifyProviderOutput(raw: unknown): ProviderOutputClassification {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return Object.freeze({ ok: false, reason: 'MALFORMED_OUTPUT' } as const);
  }
  const descriptor = Object.getOwnPropertyDescriptor(raw, 'outcome');
  const value: unknown = descriptor === undefined ? undefined : (descriptor.value as unknown);
  if (!isAnalysisOutcome(value)) {
    return Object.freeze({ ok: false, reason: 'MALFORMED_OUTPUT' } as const);
  }
  return Object.freeze({ ok: true, outcome: value } as const);
}

export const isAnalysisFailureReason = (value: unknown): value is AnalysisFailureReason =>
  typeof value === 'string' && (ANALYSIS_FAILURE_REASONS as readonly string[]).includes(value);
