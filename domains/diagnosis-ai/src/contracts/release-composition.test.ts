import { NOOP_TELEMETRY, createLogger, createStdoutSink } from '@fixora/platform-observability';
import { describe, expect, test } from 'vitest';

import { placeholderCaptureWording } from '../domain/value-objects/capture-requirements.js';
import { placeholderIntakeQuestionSet } from '../domain/value-objects/intake-questions.js';
import { placeholderResultWording } from '../domain/value-objects/result-wording.js';
import { placeholderStatusWording } from '../domain/value-objects/status-wording.js';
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

const governedQuestions = {
  ...placeholderIntakeQuestionSet(),
  question_set_id: 'counsel-approved-test',
  version: 1,
  release_status: 'GOVERNED' as const,
};
const governedWording = {
  ...placeholderCaptureWording(),
  wording_set_id: 'counsel-approved-test',
  version: 1,
  release_status: 'GOVERNED' as const,
};

const governedStatus = {
  ...placeholderStatusWording(),
  wording_set_id: 'counsel-approved-test',
  version: 1,
  release_status: 'GOVERNED' as const,
};

const governedResult = {
  ...placeholderResultWording(),
  wording_set_id: 'counsel-approved-test',
  version: 1,
  release_status: 'GOVERNED' as const,
};

function build(
  intakeQuestions: ReturnType<typeof placeholderIntakeQuestionSet> | undefined,
  captureWording: ReturnType<typeof placeholderCaptureWording> | 'none' = governedWording,
  statusWording: ReturnType<typeof placeholderStatusWording> | 'none' = governedStatus,
  resultWording: ReturnType<typeof placeholderResultWording> | 'none' = governedResult,
) {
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
      ...(captureWording === 'none' ? {} : { captureWording }),
      ...(statusWording === 'none' ? {} : { statusWording }),
      ...(resultWording === 'none' ? {} : { resultWording }),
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
    expect(() => build(governedQuestions)).not.toThrow();
  });
});

describe('a release composition and the capture wording (FIX-HO-005, A-23)', () => {
  test('refuses the placeholder wording', () => {
    expect(() => build(governedQuestions, placeholderCaptureWording())).toThrow(/capture wording/);
  });

  test('refuses a composition that supplies no wording', () => {
    expect(() => build(governedQuestions, 'none')).toThrow(/capture wording/);
  });

  test('accepts governed wording', () => {
    expect(() => build(governedQuestions, governedWording)).not.toThrow();
  });
});

describe('a release composition and the status wording (FIX-HO-006, A-32)', () => {
  test('refuses the placeholder wording', () => {
    expect(() => build(governedQuestions, governedWording, placeholderStatusWording())).toThrow(
      /status wording/,
    );
  });

  test('refuses a composition that supplies no wording', () => {
    expect(() => build(governedQuestions, governedWording, 'none')).toThrow(/status wording/);
  });

  test('accepts governed wording', () => {
    expect(() => build(governedQuestions, governedWording, governedStatus)).not.toThrow();
  });
});

describe('a release composition and the result wording (FIX-HO-007, A-45)', () => {
  test('refuses the placeholder wording', () => {
    expect(() =>
      build(governedQuestions, governedWording, governedStatus, placeholderResultWording()),
    ).toThrow(/result wording/);
  });

  test('refuses a composition that supplies no wording', () => {
    expect(() => build(governedQuestions, governedWording, governedStatus, 'none')).toThrow(
      /result wording/,
    );
  });

  test('accepts governed wording', () => {
    expect(() =>
      build(governedQuestions, governedWording, governedStatus, governedResult),
    ).not.toThrow();
  });
});
