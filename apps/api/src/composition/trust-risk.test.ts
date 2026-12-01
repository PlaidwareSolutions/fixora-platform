import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createDeclaredPolicies } from '@fixora/domain-trust-risk';
import type { Database } from '@fixora/platform-database';
import { NOOP_TELEMETRY, createLogger, createMemorySink } from '@fixora/platform-observability';
import type { Outbox } from '@fixora/platform-outbox';
import { describe, expect, test } from 'vitest';

import {
  REFUSING_SOLE_HOLDER_QUERY,
  composeTrustRisk,
  trustRiskApplicationOptions,
} from './trust-risk.js';

/**
 * FIX-RISK-005 decisions D1, D4 and D8: the production composition passes the application nothing
 * but the database, the declared policies, the logger, the telemetry and the outbox (never the
 * test-only clock, audit writer or system-actor override) and composes seven commands and four
 * queries; an application without an outbox is refused at construction; the sole-holder stub
 * answers `false` for every input, and the bootstrap composes exactly it until FIX-ID-005 (AC-18).
 */
const logger = createLogger({
  identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
  sink: createMemorySink(),
});
const database = {
  transaction: () => Promise.reject(new Error('no transaction in this unit test')),
} as unknown as Database;
const outbox = {
  append: () => Promise.reject(new Error('no append in this unit test')),
} as unknown as Outbox;
const declared = createDeclaredPolicies([]);

describe('composeTrustRisk', () => {
  test('the application options are exactly database, declared, logger, telemetry and outbox', () => {
    const deps = { database, declared, logger, telemetry: NOOP_TELEMETRY, outbox };
    const options = trustRiskApplicationOptions({
      ...deps,
      clock: () => new Date(0),
      systemActors: {},
      audit: () => Promise.resolve(),
    } as typeof deps);
    expect(Object.keys(options).sort()).toEqual([
      'database',
      'declared',
      'logger',
      'outbox',
      'telemetry',
    ]);
  });

  test('composes the twenty-five commands (FIX-RISK-008 and FIX-RISK-009 add six each, the withdrawal one) and seventeen queries (two each, two of FIX-RISK-014, one of FIX-RISK-011); refuses a missing outbox or database', () => {
    const application = composeTrustRisk({
      database,
      declared,
      logger,
      telemetry: NOOP_TELEMETRY,
      outbox,
    });
    // FIX-RISK-008: + openComplaint and the five steps, + getComplaint and listComplaints, + 3 keys
    // FIX-RISK-009: + the six claim commands, + getClaim and listClaims, + 4 keys
    // FIX-RISK-009 withdrawal Part B: +1 (withdrawClaim)
    expect(Object.keys(application.commands)).toHaveLength(25);
    // FIX-RISK-014: + listPolicyVersions and previewPolicy, + policy.preview
    // FIX-RISK-011: + getFraudSignals, + risk.fraud-signal.read
    expect(Object.keys(application.queries)).toHaveLength(17);
    expect(application.permissions).toHaveLength(28);
    expect(() => composeTrustRisk(undefined as never)).toThrow(TypeError);
    expect(() =>
      composeTrustRisk({ database, declared, logger, telemetry: NOOP_TELEMETRY } as never),
    ).toThrow(TypeError);
    expect(() =>
      composeTrustRisk({ declared, logger, telemetry: NOOP_TELEMETRY, outbox } as never),
    ).toThrow(TypeError);
  });

  test('the refusing stub answers false and the bootstrap composes the identity facade sole-holder query', async () => {
    expect(
      await REFUSING_SOLE_HOLDER_QUERY(
        '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d',
        'policy-version.approve',
      ),
    ).toBe(false);
    expect(Object.isFrozen(REFUSING_SOLE_HOLDER_QUERY)).toBe(true);
    const bootstrap = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), '..', 'bootstrap.ts'),
      'utf8',
    );
    expect(bootstrap).not.toMatch(/REFUSING_SOLE_HOLDER_QUERY/);
    expect(bootstrap).toMatch(
      /identityFacade\.isSoleActivePlatformHolder\(userId, permissionKey\)/,
    );
    expect(bootstrap).toMatch(/createCustomerIdentityFacade\(\{ database: decisionDatabase \}\)/);
    expect(bootstrap).toMatch(/createHomeIntelligenceFacade\(\{ database: decisionDatabase \}\)/);
  });
});
