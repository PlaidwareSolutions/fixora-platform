import { NOOP_TELEMETRY, createLogger, createStdoutSink } from '@fixora/platform-observability';
import { describe, expect, test } from 'vitest';

import { placeholderIntakeQuestionSet } from '../domain/value-objects/intake-questions.js';
import { createDiagnosisApplication } from './application.js';

/**
 * The release gate through the real constructor (FIX-HO-004 review MAJOR 1): a production
 * composition (`release: true`) with governed settings and media limits still refuses the
 * placeholder intake question set, and accepts a governed one. No reliance on source text.
 */
const governedSettings = {
  maxEvidenceReturns: 2,
  maxWaitSeconds: null,
  approvedSafetyGuidance: [{ id: 'COUNSEL_APPROVED_TEST', version: 1 }],
} as const;
const limits = {
  allowedContentTypes: ['video/mp4'],
  maxSizeBytes: 1000,
  maxAssetsPerCase: 2,
  maxDurationSeconds: null,
} as const;

function build(intakeQuestions: ReturnType<typeof placeholderIntakeQuestionSet> | undefined) {
  return createDiagnosisApplication({
    database: { transaction: () => Promise.reject(new Error('unused')) } as never,
    logger: createLogger({
      identity: { service_name: 't', service_version: 't', environment: 'development' },
      sink: createStdoutSink(),
      level: 'error',
    }),
    telemetry: NOOP_TELEMETRY,
    outbox: { append: () => Promise.resolve() } as never,
    release: true,
    governance: {
      settings: governedSettings,
      mediaLimits: limits,
      ...(intakeQuestions === undefined ? {} : { intakeQuestions }),
    },
  });
}

describe('a release composition and the intake question set', () => {
  test('refuses the placeholder set', () => {
    expect(() => build(placeholderIntakeQuestionSet())).toThrow(/intake question set/);
  });

  test('refuses a composition that supplies no set', () => {
    expect(() => build(undefined)).toThrow(/intake question set/);
  });

  test('accepts a governed set', () => {
    const governed = {
      ...placeholderIntakeQuestionSet(),
      question_set_id: 'counsel-approved-test',
      version: 1,
      release_status: 'GOVERNED' as const,
    };
    expect(() => build(governed)).not.toThrow();
  });
});
