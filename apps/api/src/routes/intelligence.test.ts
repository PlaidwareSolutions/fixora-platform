import { describe, expect, test } from 'vitest';

import { stubIntelligenceRoutes } from '../test-support/domains.js';
import { intelligenceRoutes } from './intelligence.js';

/**
 * FIX-INT-002 (plan D-10, D-11): the permission each Intelligence route requires, its staff rules,
 * idempotency and version, pinned per operation so a swapped key or a dropped rule fails here.
 */
const routes = intelligenceRoutes(stubIntelligenceRoutes());

describe('FIX-INT-002 the Intelligence route table', () => {
  test('each route requires exactly its own permission; only the two commands are power actions', () => {
    expect(
      routes.map((route) => [
        route.method,
        route.path,
        route.operationId,
        route.access?.permission.key,
        route.access?.recentAuthentication === true,
        route.idempotency,
        route.concurrency,
      ]),
    ).toEqual([
      [
        'GET',
        '/api/v1/manage/analytics/catalog',
        'listAnalyticsCatalog',
        'analytics.read',
        false,
        'none',
        'none',
      ],
      [
        'GET',
        '/api/v1/manage/analytics/metrics/:metricKey',
        'getAnalyticsMetric',
        'analytics.read',
        false,
        'none',
        'none',
      ],
      [
        'GET',
        '/api/v1/manage/analytics/metrics/:metricKey/geo-density',
        'getAnalyticsGeoDensity',
        'analytics.read',
        false,
        'none',
        'none',
      ],
      [
        'POST',
        '/api/v1/manage/analytics/metrics/:metricKey/versions',
        'defineAnalyticsMetric',
        'analytics-metric.define',
        true,
        'required',
        'none',
      ],
      [
        'GET',
        '/api/v1/manage/analytics/projections/:projectionKey',
        'getAnalyticsDashboardProjection',
        'analytics.read',
        false,
        'none',
        'none',
      ],
      [
        'POST',
        '/api/v1/manage/analytics/projections/:projectionKey/rebuild',
        'rebuildAnalyticsProjection',
        'analytics-projection.rebuild',
        true,
        'required',
        'expected-version',
      ],
      [
        'GET',
        '/api/v1/manage/analytics/model-evaluation-agreement',
        'getModelEvaluationAgreement',
        'analytics.read',
        false,
        'none',
        'none',
      ],
      [
        'GET',
        '/api/v1/manage/analytics/model-evaluations/:evaluationId',
        'getModelEvaluation',
        'analytics-evaluation.read',
        false,
        'none',
        'none',
      ],
    ]);
  });

  test('every route carries the staff session rules (two factor kinds, the staff session age)', () => {
    for (const route of routes) {
      expect(route.access, route.operationId).toMatchObject({
        requiredFactors: 'multi',
        sessionAge: 'staff',
      });
    }
  });
});
