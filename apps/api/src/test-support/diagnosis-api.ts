/**
 * Test support of the Diagnosis & AI routes (FIX-DIAG-002): the route options `apiRoutes` takes,
 * composed over the consumer fakes of the three ports, an in-memory object store and fixed media
 * limits. Test-only: excluded from the build and never composed by a bootstrap.
 */
import {
  type AiRolloutEnvironment,
  type DiagnosisApplication,
  type LabelReadingComposition,
  type MediaConsentPort,
  type MediaLimits,
  type PropertyContext,
  type PropertyAccessPort,
  type TradeCatalogPort,
  createDiagnosisApplication,
  createStaticMediaConsent,
  createStaticSafetyPolicy,
  createStaticPropertyAccess,
  createStaticTradeCatalog,
} from '@fixora/domain-diagnosis-ai/application';
import type { Database } from '@fixora/platform-database';
import type { Logger, Telemetry } from '@fixora/platform-observability';
import type { Outbox } from '@fixora/platform-outbox';
import type { ObjectStore } from '@fixora/platform-storage';
import { createMemoryObjectStore } from '@fixora/platform-storage/testing';

import { composeRolloutStaffGrants } from '../composition/diagnosis.js';
import type { StaffGrantChecks } from '../composition/feature-flags.js';
import type { DiagnosisRoutesOptions } from '../routes/diagnosis.js';
import { assertLocalTestRun } from './e2e-guard.js';
import { RELEASE_WORDING_FOR_TESTS } from './release-wording.js';
import { type SafetyQuestionSwitch, withSafetyQuestion } from './safety-question.js';

export const TEST_MEDIA_LIMITS: MediaLimits = Object.freeze({
  allowedContentTypes: ['video/mp4', 'audio/mp4'],
  maxSizeBytes: 1_000_000,
  maxAssetsPerCase: 3,
  maxDurationSeconds: null,
});

export function diagnosisRoutesForTests(input: {
  readonly database: Database;
  readonly logger: Logger;
  readonly telemetry: Telemetry;
  /** The suite's real outbox over the repository contracts (FIX-DIAG-004 D-8). */
  readonly outbox: Outbox;
  readonly propertyContext?: (propertyId: string) => Promise<PropertyContext | undefined>;
  /** The E2E composition: the real consent ledger, loopback storage and its own limits (FIX-HO-005). */
  readonly consent?: MediaConsentPort;
  readonly store?: ObjectStore | 'none';
  readonly mediaLimits?: MediaLimits;
  /**
   * FIX-DIAG-010: the real adapter over Supply's facade (the integration harness, the E2E server);
   * absent, a fake that holds no trade, so a reviewer's trade is refused as unknown.
   */
  readonly tradeCatalog?: TradeCatalogPort;
  /** The real adapter over Customer & Identity's facade; absent, a fake that gives nobody a home. */
  readonly propertyAccess?: PropertyAccessPort;
  /** FIX-DIAG-011 D-6: the environment whose AI rollout record the routes serve; development when absent. */
  readonly environment?: AiRolloutEnvironment;
  /**
   * FIX-DIAG-011 review M-1: Customer & Identity's staff-grant check, bound as the production
   * composition binds it; absent, an AI rollout approval refuses to run.
   */
  readonly staffGrants?: StaffGrantChecks;
  /** FIX-DIAG-013: a fake label reader and its limits; absent, "not available", as every deployable. */
  readonly labelReading?: LabelReadingComposition;
  /**
   * FIX-OPSW-005 AC-18: `release: true`, as Production composes the domain, so its approved lists are
   * in force; the internal alpha when absent. It names the database it runs on, which has to be one on
   * this machine, and it never runs with `NODE_ENV=production`.
   */
  readonly release?: { readonly databaseUrl: string };
}): Omit<DiagnosisRoutesOptions, 'workOrderLabels'> & {
  /** The governed settings the application reads each time; a test sets `maxWaitSeconds` (FIX-HO-006). */
  readonly settings: { maxEvidenceReturns: number | null; maxWaitSeconds: number | null };
  readonly consent: ReturnType<typeof createStaticMediaConsent>;
  readonly safety: ReturnType<typeof createStaticSafetyPolicy>;
  readonly store: ReturnType<typeof createMemoryObjectStore>;
  readonly application: DiagnosisApplication;
  /** G-HO-004-1: one more safety question, whose yes is a danger; off until a test asks it. */
  readonly safetyQuestion: SafetyQuestionSwitch;
} {
  if (input.release !== undefined) {
    assertLocalTestRun(input.release.databaseUrl, process.env.NODE_ENV);
  }
  const staticConsent = createStaticMediaConsent();
  const consent = input.consent ?? staticConsent;
  const safety = createStaticSafetyPolicy();
  const memoryStore = createMemoryObjectStore();
  const store = input.store ?? memoryStore;
  const settings = {
    maxEvidenceReturns: 1 as number | null,
    maxWaitSeconds: null as number | null,
    // a test reference standing for guidance counsel has approved; it carries no wording
    approvedSafetyGuidance: [{ id: 'TEST_GUIDANCE', version: 1 }],
    // FIX-VS-002 Part 2 (H-Result): an AI publish needs a code on the governed list in every
    // composition. These two are test-only stand-ins (the scripted pipeline's code and the
    // matrix's); no list exists in any real composition, so a real one publishes nothing
    approvedRecommendationCodes: ['RECOMMENDATION_CODE_FOR_TESTS', 'X'],
  };
  const safetyQuestion = withSafetyQuestion((intakeQuestions) =>
    createDiagnosisApplication({
      database: input.database,
      logger: input.logger,
      telemetry: input.telemetry,
      outbox: input.outbox,
      governance: {
        settings,
        mediaLimits: input.mediaLimits ?? TEST_MEDIA_LIMITS,
        ...(input.release === undefined ? {} : RELEASE_WORDING_FOR_TESTS),
        ...(intakeQuestions === undefined ? {} : { intakeQuestions }),
      },
      release: input.release !== undefined,
      consent,
      safety,
      tradeCatalog: input.tradeCatalog ?? createStaticTradeCatalog(),
      propertyAccess: input.propertyAccess ?? createStaticPropertyAccess(),
      ...(store === 'none' ? {} : { objectStore: store }),
      environment: input.environment ?? 'development',
      ...(input.labelReading === undefined ? {} : { labelReading: input.labelReading }),
      ...(input.staffGrants === undefined
        ? {}
        : { rolloutStaffGrants: composeRolloutStaffGrants(input.staffGrants) }),
    }),
  );
  return {
    application: safetyQuestion.application,
    safetyQuestion,
    settings,
    propertyContext: input.propertyContext ?? (() => Promise.resolve(undefined)),
    consent: staticConsent,
    safety,
    store: memoryStore,
  };
}
