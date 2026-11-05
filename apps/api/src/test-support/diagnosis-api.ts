/**
 * Test support of the Diagnosis & AI routes (FIX-DIAG-002): the route options `apiRoutes` takes,
 * composed over the consumer fakes of the three ports, an in-memory object store and fixed media
 * limits. Test-only: excluded from the build and never composed by a bootstrap.
 */
import {
  type DiagnosisApplication,
  type MediaLimits,
  type PropertyContext,
  createDiagnosisApplication,
  createStaticMediaConsent,
  createStaticSafetyPolicy,
} from '@fixora/domain-diagnosis-ai/application';
import type { Database } from '@fixora/platform-database';
import type { Logger, Telemetry } from '@fixora/platform-observability';
import type { Outbox } from '@fixora/platform-outbox';
import { createMemoryObjectStore } from '@fixora/platform-storage/testing';

import type { DiagnosisRoutesOptions } from '../routes/diagnosis.js';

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
}): DiagnosisRoutesOptions & {
  readonly consent: ReturnType<typeof createStaticMediaConsent>;
  readonly safety: ReturnType<typeof createStaticSafetyPolicy>;
  readonly store: ReturnType<typeof createMemoryObjectStore>;
  readonly application: DiagnosisApplication;
} {
  const consent = createStaticMediaConsent();
  const safety = createStaticSafetyPolicy();
  const store = createMemoryObjectStore();
  const application = createDiagnosisApplication({
    database: input.database,
    logger: input.logger,
    telemetry: input.telemetry,
    outbox: input.outbox,
    governance: {
      settings: {
        maxEvidenceReturns: 1,
        maxWaitSeconds: null,
        // a test reference standing for guidance counsel has approved; it carries no wording
        approvedSafetyGuidance: [{ id: 'TEST_GUIDANCE', version: 1 }],
      },
      mediaLimits: TEST_MEDIA_LIMITS,
    },
    consent,
    safety,
    objectStore: store,
  });
  return {
    application,
    propertyContext: input.propertyContext ?? (() => Promise.resolve(undefined)),
    consent,
    safety,
    store,
  };
}
