import type { TrustRiskFacade } from '@fixora/domain-trust-risk';
import { NOOP_TELEMETRY, createLogger, createMemorySink } from '@fixora/platform-observability';
import { describe, expect, test } from 'vitest';

import {
  composeDiagnosis,
  createRetentionHoldAdapter,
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
    environment,
    outbox: { append: () => Promise.reject(new Error('unused')) },
  }) as never;

describe('the Diagnosis composition release gate', () => {
  test('the release option is on exactly in production', () => {
    expect(diagnosisApplicationOptions(deps('production')).release).toBe(true);
    expect(diagnosisApplicationOptions(deps('staging')).release).toBe(false);
    expect(diagnosisApplicationOptions(deps('development')).release).toBe(false);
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
