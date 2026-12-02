import { MINIMUM_GROUP_SIZE } from '@fixora/domain-intelligence/application';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { describe, expect, test } from 'vitest';

import { composeIntelligenceRoutes, intelligenceDeps } from './intelligence.js';

/**
 * FIX-INT-002 (plan D-6; OD-W9-15, OD-W9-14): the API composes no minimum group size, so every
 * count is withheld, and binds no evaluation consent reader. The row that records the owner's N
 * changes `MINIMUM_GROUP_SIZE` in the domain and this pin together.
 */
const logger = createLogger({
  identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
  sink: createMemorySink(),
});
const database = { transaction: () => Promise.reject(new Error('no database')) };

describe('FIX-INT-002 the Intelligence composition of fixora-api', () => {
  test('OD-W9-15: no minimum group size is composed; no consent reader is bound', () => {
    expect(MINIMUM_GROUP_SIZE).toBeNull();
    const deps = intelligenceDeps({ database, logger });
    expect(deps.minimumGroupSize).toBeNull();
    expect(Object.hasOwn(deps, 'minimumGroupSize')).toBe(true);
    expect(deps.evaluationConsent).toBeUndefined();
    expect(Object.keys(deps).sort()).toEqual(['database', 'logger', 'minimumGroupSize']);
  });

  test('the routes compose over the request pool', () => {
    const routes = composeIntelligenceRoutes({ database, logger });
    expect(Object.keys(routes.application.queries).sort()).toEqual([
      'getDashboardProjection',
      'getGeoDensity',
      'getMetric',
      'getModelEvaluation',
      'getModelEvaluationAgreement',
      'listAnalyticsCatalog',
    ]);
  });
});
