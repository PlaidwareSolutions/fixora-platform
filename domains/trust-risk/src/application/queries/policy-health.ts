import type { Database, Transaction } from '@fixora/platform-database';
import type { Logger, Telemetry } from '@fixora/platform-observability';
import { isRecord } from '@fixora/shared-types';

import type { PolicyVersionReadRepository } from '../../domain/aggregates/policy-version-read-repository.js';
import { RISK_SEVERITY_VALUES } from '../../domain/aggregates/risk-finding.js';
import type { RiskFindingRepository } from '../../domain/aggregates/risk-finding-repository.js';
import {
  POLICY_PLACEHOLDER_ACTIVE,
  RISK_FINDINGS_OPEN,
} from '../../domain/state-machines/lifecycle-metrics.js';
import { validDate } from '../../domain/value-objects/identifiers.js';
import { policyVersionReadRepository } from '../../infrastructure/repositories/policy-version-read-repository.js';
import { riskFindingRepository } from '../../infrastructure/repositories/risk-finding-repository.js';
import { errorCodeOf } from '../commands/command-support.js';

/**
 * The business-health measure of Trust & Risk (FIX-RISK-002 decision D19; the requirement's
 * "Business health"): how many policies have an `ACTIVE` version in force at `at` that holds a
 * governed placeholder, so every evaluation of them fails closed with `POLICY_UNRESOLVED`. The
 * sampler sets the gauge `trust_risk.policy.placeholder_active` in a read transaction of its own; a
 * failure is logged at `error` and never thrown, so a sampling loop keeps running.
 */

/** The number of distinct policies whose in-force `ACTIVE` version holds a placeholder. */
export async function countPoliciesWithActivePlaceholder(
  tx: Transaction,
  at: Date,
  read: Pick<
    PolicyVersionReadRepository,
    'listActiveWithPlaceholders'
  > = policyVersionReadRepository,
): Promise<number> {
  const versions = await read.listActiveWithPlaceholders(tx, validDate(at, 'at'));
  return new Set(versions.map((version) => version.policyDefinitionId)).size;
}

/** The fixed message of a failed sample, so a search finds every one. */
export const POLICY_HEALTH_FAILURE_MESSAGE = 'trust-risk policy health sample failed';

export interface PolicyHealthSamplerDeps {
  readonly logger: Logger;
  readonly telemetry: Telemetry;
  readonly clock?: () => Date;
  /** Test-only: a wrapper over the read repository. */
  readonly read?: Pick<PolicyVersionReadRepository, 'listActiveWithPlaceholders'>;
  /** Test-only: a wrapper over the finding repository. */
  readonly findings?: Pick<RiskFindingRepository, 'countQueueBySeverity'>;
}

/** Samples the gauge once per call over `database`; resolves whether or not the read succeeded. */
export type PolicyHealthSampler = (database: Pick<Database, 'transaction'>) => Promise<void>;

export function createPolicyHealthSampler(deps: PolicyHealthSamplerDeps): PolicyHealthSampler {
  const owner = 'createPolicyHealthSampler';
  if (!isRecord(deps)) throw new TypeError(`${owner}: deps must be an object`);
  const { logger, telemetry } = deps;
  if (!isRecord(logger) || typeof logger.error !== 'function') {
    throw new TypeError(`${owner}: deps.logger must be a Logger`);
  }
  if (!isRecord(telemetry) || typeof telemetry.gauge !== 'function') {
    throw new TypeError(`${owner}: deps.telemetry must be a Telemetry`);
  }
  const clock = deps.clock ?? (() => new Date());
  const read = deps.read ?? policyVersionReadRepository;
  const findings = deps.findings ?? riskFindingRepository;
  const gauge = telemetry.gauge(POLICY_PLACEHOLDER_ACTIVE);
  const findingsGauge = telemetry.gauge(RISK_FINDINGS_OPEN);

  /** Logs a failed sample under the fixed message; a log failure never escapes. */
  function failed(error: unknown): void {
    try {
      logger.error(POLICY_HEALTH_FAILURE_MESSAGE, {
        domain: 'trust-risk',
        error_code: errorCodeOf(error),
      });
    } catch {
      // a log failure never escapes the sampler
    }
  }

  return async (database) => {
    try {
      const at = validDate(clock(), 'clock()');
      const count = await database.transaction((tx) =>
        countPoliciesWithActivePlaceholder(tx, at, read),
      );
      gauge.set(count);
    } catch (error) {
      failed(error);
    }
    // FIX-RISK-006 D-11: its own read, so a failure of one gauge never hides the other
    try {
      const counts = await database.transaction((tx) => findings.countQueueBySeverity(tx));
      const bySeverity = new Map(counts.map((entry) => [entry.severity, entry.count]));
      // every severity of the scale, zero included, and any other token the table holds
      for (const severity of new Set([...RISK_SEVERITY_VALUES, ...bySeverity.keys()])) {
        findingsGauge.set(bySeverity.get(severity) ?? 0, { severity });
      }
    } catch (error) {
      failed(error);
    }
  };
}
