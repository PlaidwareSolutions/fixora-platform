import { ConfigError, type SectionValues, defineSection, field } from '@fixora/platform-config';

const RISK_OWNER = 'FIX-RISK-004';

/**
 * The `policy_effective_date` configuration category (FIX-RISK-004, decision D9): how often the
 * Trust & Risk `PolicyEffectiveDateActivation` job runs and how long one run may take. Both are
 * required with no default, like `retention_expiry` (FIX-DATA-007 D10): each environment states its
 * own values. They are engineering values; neither is a founder, legal or commercial threshold, and
 * correctness never depends on them (ADR-0010 PE-4, PE-16: resolution reads the window, so a late
 * run only delays the state change and its event).
 */
export const policyEffectiveDateSection = defineSection('policy_effective_date', {
  POLICY_EFFECTIVE_DATE_INTERVAL_MS: field.integer({
    min: 60_000,
    max: 86_400_000,
    description:
      'Time from the end of one policy effective-date run to the start of the next, in milliseconds; at most one day',
    owner: RISK_OWNER,
  }),
  POLICY_EFFECTIVE_DATE_RUN_BOUND_MS: field.integer({
    min: 1_000,
    max: 86_400_000,
    description:
      'Longest one policy effective-date run continues before it stops between versions and records interrupted, in milliseconds; shorter than the interval. The run lease lasts twice this',
    owner: RISK_OWNER,
  }),
});

export type PolicyEffectiveDateConfig = SectionValues<typeof policyEffectiveDateSection.fields>;

export interface PolicyEffectiveDateSettings {
  readonly intervalMs: number;
  readonly runBoundMs: number;
}

/**
 * The job's settings. The one cross-field rule (the run bound shorter than the interval, so a run
 * and its lease end before the next tick) is a `ConfigError` naming the key, never a value.
 */
export function policyEffectiveDateSettingsFrom(
  config: PolicyEffectiveDateConfig,
): PolicyEffectiveDateSettings {
  if (config.POLICY_EFFECTIVE_DATE_RUN_BOUND_MS >= config.POLICY_EFFECTIVE_DATE_INTERVAL_MS) {
    throw new ConfigError([
      {
        code: 'CONFIG_INVALID',
        section: policyEffectiveDateSection.name,
        key: 'POLICY_EFFECTIVE_DATE_RUN_BOUND_MS',
        message: 'must be shorter than POLICY_EFFECTIVE_DATE_INTERVAL_MS',
        owner: RISK_OWNER,
      },
    ]);
  }
  return Object.freeze({
    intervalMs: config.POLICY_EFFECTIVE_DATE_INTERVAL_MS,
    runBoundMs: config.POLICY_EFFECTIVE_DATE_RUN_BOUND_MS,
  });
}
