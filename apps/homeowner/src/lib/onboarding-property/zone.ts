import type { ServiceabilityResponse } from '@fixora/api-client';

/**
 * The zone check answer to a screen (AC-01, AC-02, AC-06). `out_of_area` comes only from the
 * server's `result`, and `in_area` only when `result` and `serviceable` agree: any other shape is
 * `unknown`, which shows neither outcome (the retry state).
 */
export type ZoneOutcome = 'in_area' | 'out_of_area' | 'unknown';

export function zoneOutcome(answer: ServiceabilityResponse | undefined): ZoneOutcome {
  if (answer === undefined) return 'unknown';
  if (answer.result === 'serviceable' && answer.serviceable) return 'in_area';
  if (answer.result === 'out_of_area' && !answer.serviceable) return 'out_of_area';
  return 'unknown';
}

/** The reportable state token of an outcome (`in_area` or `out_of_area`; unknown is not reported). */
export function zoneReportState(outcome: ZoneOutcome): 'in_area' | 'out_of_area' | undefined {
  return outcome === 'unknown' ? undefined : outcome;
}
