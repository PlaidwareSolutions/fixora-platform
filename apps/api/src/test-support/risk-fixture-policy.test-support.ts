/**
 * The fixture policy of the FIX-RISK-005 API suites. A policy is declared only in a policy module or
 * a `*.test-support.*` module (ADR-0010 PE-17, PE-21; `ARCH_POLICY_DEFINITION_SNAPSHOT`); this one
 * exists for the tests only and is never under `src/policies/`.
 */
import { randomUUID } from 'node:crypto';

import { type DeclaredPolicies, createDeclaredPolicies } from '@fixora/domain-trust-risk';
import { type PolicyDefinition, definePolicy } from '@fixora/platform-policy';

/** The fixture policy's context schema (PE-25): an integer count. */
export const FIXTURE_CONTEXT_SCHEMA = Object.freeze({
  type: 'object',
  additionalProperties: false,
  required: ['jobCount'],
  properties: { jobCount: { type: 'integer', minimum: 0 } },
});

export type FixturePolicy = PolicyDefinition<{ readonly limit: 'integer' }>;

/** A fixture policy: a count below `limit` is allow, equal review, above deny. */
export function fixturePolicy(name: string): FixturePolicy {
  return definePolicy({
    name,
    owner: 'trust-risk',
    description: 'A fixture policy of the FIX-RISK-005 API suites.',
    parameters: { limit: 'integer' },
    reasons: ['WITHIN_LIMIT', 'AT_LIMIT', 'OVER_LIMIT'],
    evaluate: (context, values) => {
      const { jobCount } = context as { readonly jobCount: number };
      if (jobCount < values.limit) return { outcome: 'allow', reasons: ['WITHIN_LIMIT'] };
      if (jobCount === values.limit) return { outcome: 'review', reasons: ['AT_LIMIT'] };
      return { outcome: 'deny', reasons: ['OVER_LIMIT'] };
    },
  });
}

/** `count` fixture policies with fresh names, declared together. */
export function fixturePolicies(count = 3): {
  readonly policies: readonly FixturePolicy[];
  readonly declared: DeclaredPolicies;
} {
  const run = randomUUID().slice(0, 8);
  const policies = Array.from({ length: count }, (_, index) =>
    fixturePolicy(`fixture.risk005-${run}-${String(index)}`),
  );
  return {
    policies,
    declared: createDeclaredPolicies(
      policies.map((definition) => ({ definition, contextSchema: FIXTURE_CONTEXT_SCHEMA })),
    ),
  };
}
