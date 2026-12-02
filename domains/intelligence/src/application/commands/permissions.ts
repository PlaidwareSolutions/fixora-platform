import { type PermissionDefinition, definePermission } from '@fixora/platform-auth';

import { INTELLIGENCE_DOMAIN } from '../../domain/value-objects/log-context.js';

/**
 * The permissions of the Intelligence staff routes (FIX-INT-002 plan D-10; ADR-0012 R16, R17;
 * founder round 27, OD-W9-06 shape as corrected: `platform_admin` only, the operations agent holds
 * no analytics key). The rows equal to these are seeded by Customer & Identity's migration
 * `identity-intelligence-permissions` (R11): platform keys with no resource type, linked to
 * `platform_admin` only. A route authorises one of them, never a role name (R16). The evaluation
 * read has its own key: an evaluation is a person-linked record (OD-W9-14), so reading one is not
 * implied by reading aggregate metrics.
 */
export interface IntelligencePermission {
  readonly permission: PermissionDefinition;
  /** No key of this domain is resource-typed: each is checked on the platform. */
  readonly resourceType: null;
}

function declare(input: { readonly key: string; readonly description: string }) {
  return Object.freeze({
    permission: definePermission({
      key: input.key,
      owner: INTELLIGENCE_DOMAIN,
      description: input.description,
    }),
    resourceType: null,
  });
}

export const ANALYTICS_READ = declare({
  key: 'analytics.read',
  description:
    'Read metrics, dashboard projections, service-region density and the agreement figures of an AI version set, every count withheld below the minimum group size (staff; GetMetric, GetDashboardProjection, GetGeoDensity, GetModelEvaluationAgreement).',
});
export const ANALYTICS_EVALUATION_READ = declare({
  key: 'analytics-evaluation.read',
  description:
    'Read one model evaluation record: structured stage codes only, of a consenting homeowner (staff; GetModelEvaluation; audited).',
});
export const ANALYTICS_METRIC_DEFINE = declare({
  key: 'analytics-metric.define',
  description:
    'Record the next definition version of a metric from the reviewed metric list, with a reason (staff power action; DefineMetric).',
});
export const ANALYTICS_PROJECTION_REBUILD = declare({
  key: 'analytics-projection.rebuild',
  description:
    'Start the rebuild of an analytics projection from canonical events, with a reason (staff; RebuildProjection).',
});

export const INTELLIGENCE_PERMISSIONS: readonly IntelligencePermission[] = Object.freeze([
  ANALYTICS_READ,
  ANALYTICS_EVALUATION_READ,
  ANALYTICS_METRIC_DEFINE,
  ANALYTICS_PROJECTION_REBUILD,
]);
