import {
  EVENT_COUNT_MINIMUM_GROUP_SIZE,
  MINIMUM_GROUP_SIZE,
} from '@fixora/domain-intelligence/application';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { describe, expect, test } from 'vitest';

import { composeIntelligenceRoutes, intelligenceDeps } from './intelligence.js';

/**
 * FIX-INT-002 (plan D-6; OD-W9-15, OD-W9-14): the API composes the owner's minimum group size of
 * 10 (decided 2026-12-02), for groups of homeowners and for event counts alike (G-INT-002-1), and
 * binds no evaluation consent reader.
 */
const logger = createLogger({
  identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
  sink: createMemorySink(),
});
const database = { transaction: () => Promise.reject(new Error('no database')) };

describe('FIX-INT-002 the Intelligence composition of fixora-api', () => {
  test('OD-W9-15: the minimum group size composed is 10, for event counts too; no consent reader is bound', () => {
    expect(MINIMUM_GROUP_SIZE).toBe(10);
    expect(EVENT_COUNT_MINIMUM_GROUP_SIZE).toBe(10);
    const deps = intelligenceDeps({ database, logger });
    expect(deps.minimumGroupSize).toBe(10);
    expect(deps.eventCountMinimumGroupSize).toBe(10);
    expect(Object.hasOwn(deps, 'minimumGroupSize')).toBe(true);
    expect(deps.evaluationConsent).toBeUndefined();
    expect(Object.keys(deps).sort()).toEqual([
      'database',
      'eventCountMinimumGroupSize',
      'logger',
      'minimumGroupSize',
    ]);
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
