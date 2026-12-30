import { randomUUID } from 'node:crypto';

import {
  MINIMUM_JOB_PRICE_POLICY_NAME,
  type ServicePolicyPort,
} from '@fixora/domain-service-execution/application';
import { noActiveVersionError } from '@fixora/platform-policy';

/**
 * G-SVC-006-1 (OD-W6-05), test-only: the sample minimum job price of the suites, the browser tests
 * and the local test server. NOT an approved amount: nobody has decided one. The version is marked
 * `placeholder`, so it sets no minimum in Production, and its reason says the same to whoever reads the version.
 */
export const SAMPLE_MINIMUM_PRICE = Object.freeze({
  minimumAmountMinor: 5_000,
  currency: 'USD',
  placeholder: true,
});
export const SAMPLE_MINIMUM_PRICE_REASON =
  'Placeholder: a sample minimum for tests, not an approved amount (OD-W6-05)';

/** For a suite with no Trust & Risk of its own: one minor unit in force, no other policy active. */
export function sampleMinimumPricePolicy(): ServicePolicyPort {
  const values = Object.freeze({ ...SAMPLE_MINIMUM_PRICE, minimumAmountMinor: 1 });
  return Object.freeze({
    evaluate: (request: Parameters<ServicePolicyPort['evaluate']>[0]) =>
      request.policyName === MINIMUM_JOB_PRICE_POLICY_NAME
        ? Promise.resolve({
            decisionId: randomUUID(),
            policyName: MINIMUM_JOB_PRICE_POLICY_NAME,
            policyVersion: 'v1',
            outcome: 'allow' as const,
            reasonCodes: ['PLACEHOLDER_MINIMUM_SET'],
          })
        : Promise.reject(noActiveVersionError()),
    preview: () => Promise.reject(noActiveVersionError()),
    valuesOf: (decision: Parameters<ServicePolicyPort['valuesOf']>[0]) =>
      decision.policyName === MINIMUM_JOB_PRICE_POLICY_NAME
        ? Promise.resolve(values)
        : Promise.reject(noActiveVersionError()),
    // the one version is for everywhere and every trade, so a job whose trade is unknown has a price too
    activeValues: (policyName: string) =>
      Promise.resolve(
        policyName === MINIMUM_JOB_PRICE_POLICY_NAME
          ? [{ policyVersion: 'v1', values, scope: { levels: 0, trade: false } }]
          : [],
      ),
  });
}
