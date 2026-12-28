import type { TrustRiskFacade } from '@fixora/domain-trust-risk';
import { NOOP_TELEMETRY, createLogger, createMemorySink } from '@fixora/platform-observability';
import { describe, expect, test } from 'vitest';

import {
  GOVERNED_EVIDENCE_RETURNS,
  composeDiagnosis,
  composeRolloutStaffGrants,
  createDiagnosisPropertyAccessAdapter,
  createRetentionHoldAdapter,
  createTradeCatalogAdapter,
  diagnosisApplicationOptions,
} from './diagnosis.js';

/**
 * FIX-DIAG-005 (review minor 5 and M6): the release gate follows the deployment environment, and the
 * retention-hold adapter lets a facade failure through, which a caller reads as "held" (S6).
 */
const identity = {
  service_name: 'fixora-api',
  service_version: 'test',
  environment: 'development',
} as const;
const deps = (environment: 'development' | 'staging' | 'production') =>
  ({
    database: { transaction: () => Promise.reject(new Error('unused')) },
    logger: createLogger({ identity, sink: createMemorySink() }),
    telemetry: NOOP_TELEMETRY,
    consent: { readMediaConsent: () => Promise.reject(new Error('unused')) },
    safety: { evaluateSafetyCheck: () => Promise.reject(new Error('unused')) },
    retentionHold: { isHeld: () => Promise.reject(new Error('unused')) },
    tradeCatalog: { isKnownTrade: () => Promise.reject(new Error('unused')) },
    propertyAccess: { propertyIdsOfUser: () => Promise.reject(new Error('unused')) },
    environment,
    staffGrants: { lockActiveStaffGrant: () => Promise.reject(new Error('unused')) },
    outbox: { append: () => Promise.reject(new Error('unused')) },
  }) as never;

describe('the Diagnosis composition release gate', () => {
  test('the release option is on exactly in production', () => {
    expect(diagnosisApplicationOptions(deps('production')).release).toBe(true);
    expect(diagnosisApplicationOptions(deps('staging')).release).toBe(false);
    expect(diagnosisApplicationOptions(deps('development')).release).toBe(false);
  });

  test("every environment governs the founder's evidence-return count (OD-DIAG-003-01, 2026-11-06) and nothing else", () => {
    for (const environment of ['development', 'staging', 'production'] as const) {
      const governance = diagnosisApplicationOptions(deps(environment)).governance;
      expect(governance?.settings.maxEvidenceReturns, environment).toBe(GOVERNED_EVIDENCE_RETURNS);
      expect(GOVERNED_EVIDENCE_RETURNS).toBe(2);
      // how long a case may wait stays open, and the media limits stay unset
      expect(governance?.settings.maxWaitSeconds).toBeNull();
      expect(governance?.mediaLimits).toBeNull();
    }
  });

  test('the decided media limits reach the governance; absent or null keeps the placeholder (OD-W2-02, FIX-VS-002 F-1)', () => {
    const limits = {
      allowedContentTypes: ['image/jpeg', 'video/mp4'],
      maxSizeBytes: 524_288_000,
      maxAssetsPerCase: 13,
      maxDurationSeconds: 60,
    };
    const withLimits = { ...(deps('staging') as object), mediaLimits: limits } as never;
    expect(diagnosisApplicationOptions(withLimits).governance?.mediaLimits).toEqual(limits);
    const withNull = { ...(deps('staging') as object), mediaLimits: null } as never;
    expect(diagnosisApplicationOptions(withNull).governance?.mediaLimits).toBeNull();
    // the evidence-return count is untouched by the media limits
    expect(diagnosisApplicationOptions(withLimits).governance?.settings.maxEvidenceReturns).toBe(
      GOVERNED_EVIDENCE_RETURNS,
    );
  });

  test('FIX-DIAG-011 D-6: the AI rollout record is the one of the environment the API serves', () => {
    for (const environment of ['development', 'staging', 'production'] as const) {
      expect(diagnosisApplicationOptions(deps(environment)).environment).toBe(environment);
    }
  });

  test('production refuses the placeholder governance; staging and development accept it', () => {
    expect(() => composeDiagnosis(deps('production'))).toThrow(/not for release/);
    expect(() => composeDiagnosis(deps('staging'))).not.toThrow();
    expect(() => composeDiagnosis(deps('development'))).not.toThrow();
  });
});

describe('the retention-hold adapter', () => {
  test('answers the facade, and rejects when the facade fails so the caller reads "held"', async () => {
    const facade = (answer: () => Promise<{ held: boolean }>) =>
      ({ getRetentionHolds: answer }) as unknown as Pick<TrustRiskFacade, 'getRetentionHolds'>;
    const subject = { type: 'diagnostic_case', id: 'x' };
    expect(
      await createRetentionHoldAdapter(facade(() => Promise.resolve({ held: true }))).isHeld(
        subject,
      ),
    ).toBe(true);
    expect(
      await createRetentionHoldAdapter(facade(() => Promise.resolve({ held: false }))).isHeld(
        subject,
      ),
    ).toBe(false);
    await expect(
      createRetentionHoldAdapter(facade(() => Promise.reject(new Error('facade down')))).isHeld(
        subject,
      ),
    ).rejects.toThrow('facade down');
  });
});

describe('the trade-catalog adapter (FIX-DIAG-010 D-3; ADR-0011 S6)', () => {
  const facade = (answer: () => Promise<unknown>) =>
    createTradeCatalogAdapter({ listTradeCodes: answer as () => Promise<readonly string[]> });

  test('a code Supply holds is known; any other code is not', async () => {
    const adapter = facade(() => Promise.resolve(['ELECTRICAL', 'HVAC', 'PLUMBING']));
    expect(await adapter.isKnownTrade('HVAC')).toBe(true);
    expect(await adapter.isKnownTrade('ROOFING')).toBe(false);
    // exact codes only: no case folding, no prefix match
    expect(await adapter.isKnownTrade('HVA')).toBe(false);
  });

  test('a failed read and a malformed answer reject, which the command reads as unavailable', async () => {
    await expect(
      facade(() => Promise.reject(new Error('down'))).isKnownTrade('HVAC'),
    ).rejects.toThrow('down');
    await expect(facade(() => Promise.resolve(null)).isKnownTrade('HVAC')).rejects.toThrow(
      'not a list of codes',
    );
    await expect(facade(() => Promise.resolve(['HVAC', 7])).isKnownTrade('HVAC')).rejects.toThrow(
      'not a list of codes',
    );
  });

  test('the composition passes the port through to the application', () => {
    const tradeCatalog = facade(() => Promise.resolve([]));
    const options = diagnosisApplicationOptions({
      ...(deps('staging') as object),
      tradeCatalog,
    } as never);
    expect(options.tradeCatalog).toBe(tradeCatalog);
  });
});

describe('A-57: the property access adapter over Customer & Identity', () => {
  const over = (answer: () => Promise<unknown>) =>
    createDiagnosisPropertyAccessAdapter({ getPropertyAccess: answer } as never);

  test('gives the ids of the homes the user may access', async () => {
    const asked: unknown[] = [];
    const port = createDiagnosisPropertyAccessAdapter({
      getPropertyAccess: (userId: string) => {
        asked.push(userId);
        return Promise.resolve({ propertyIds: ['a', 'b'] });
      },
    } as never);
    expect(await port.propertyIdsOfUser('user-1')).toEqual(['a', 'b']);
    expect(asked).toEqual(['user-1']);
  });

  test('a failed read, or an answer that is no list of ids, rejects: never an empty list', async () => {
    await expect(
      over(() => Promise.reject(new Error('down'))).propertyIdsOfUser('user-1'),
    ).rejects.toThrow('down');
    for (const answer of [{}, { propertyIds: null }, { propertyIds: [1] }]) {
      await expect(over(() => Promise.resolve(answer)).propertyIdsOfUser('user-1')).rejects.toThrow(
        'not a list of ids',
      );
    }
  });

  test('the composition passes the port through to the application', () => {
    const propertyAccess = over(() => Promise.resolve({ propertyIds: [] }));
    const options = diagnosisApplicationOptions({
      ...(deps('staging') as object),
      propertyAccess,
    } as never);
    expect(options.propertyAccess).toBe(propertyAccess);
  });
});

describe('FIX-DIAG-011 review M-1: the rollout approval staff-grant port', () => {
  test('binds the approver to ai-rollout.decide and the proposer to ai-rollout.propose, in the caller transaction', async () => {
    const calls: [unknown, string, string][] = [];
    const port = composeRolloutStaffGrants({
      lockActiveStaffGrant: (tx, userId, permission) => {
        calls.push([tx, userId, permission.key]);
        return Promise.resolve(permission.key === 'ai-rollout.decide');
      },
    });
    const tx = {} as never;
    expect(await port.lockApproverGrant(tx, 'approver')).toBe(true);
    expect(await port.proposerStillEligible(tx, 'proposer')).toBe(false);
    expect(calls).toEqual([
      [tx, 'approver', 'ai-rollout.decide'],
      [tx, 'proposer', 'ai-rollout.propose'],
    ]);
  });

  test('the production composition binds it, so an approval can run', () => {
    expect(diagnosisApplicationOptions(deps('staging')).rolloutStaffGrants).toBeDefined();
  });
});
