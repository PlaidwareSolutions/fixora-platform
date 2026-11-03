import type { Database } from '@fixora/platform-database';
import { NOOP_TELEMETRY, createLogger, createMemorySink } from '@fixora/platform-observability';
import { describe, expect, test } from 'vitest';

import {
  composeHomeIntelligence,
  homeIntelligenceApplicationOptions,
} from './home-intelligence.js';

/**
 * FIX-HOME-002 decisions D1 and D11: the production composition passes the application nothing but
 * the database, the logger and the telemetry (never the test-only fixed clock), and composes the nine
 * commands and six queries.
 */
const logger = createLogger({
  identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
  sink: createMemorySink(),
});
const database = {
  transaction: () => Promise.reject(new Error('no transaction in this unit test')),
} as unknown as Database;

describe('composeHomeIntelligence', () => {
  test('the application options are exactly database, logger and telemetry: no clock override', () => {
    const deps = { database, logger, telemetry: NOOP_TELEMETRY };
    const options = homeIntelligenceApplicationOptions({
      ...deps,
      clock: () => new Date(0),
    } as typeof deps);
    expect(Object.keys(options).sort()).toEqual(['database', 'logger', 'telemetry']);
  });

  test('composes the Wave 1 commands and queries, and refuses missing dependencies', () => {
    const application = composeHomeIntelligence({ database, logger, telemetry: NOOP_TELEMETRY });
    expect(Object.keys(application.commands)).toHaveLength(9);
    expect(Object.keys(application.queries)).toHaveLength(6);
    expect(() => composeHomeIntelligence(undefined as never)).toThrow(TypeError);
  });
});
