import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { findRepositoryRoot, loadEventContracts, validateEvent } from '@fixora/platform-events';
import { runWithContext } from '@fixora/platform-observability';
import { type OutboxEventInput, createOutbox } from '@fixora/platform-outbox';
import { createRecordingTransaction } from '@fixora/platform-outbox/testing';
import { describe, expect, test } from 'vitest';

import { DIAGNOSIS_EVENTS } from '../../contracts/events.js';
import type {
  AIAnalysisAggregate,
  DiagnosticCase,
  EstimateVersion,
  HumanReview,
  MediaAsset,
  PreliminaryScope,
  Recommendation,
} from '../../domain/aggregates/model.js';
import type { CaseTransitionRecord } from '../../domain/state-machines/operation-support.js';
import type { SafetyCheck } from '../../infrastructure/repositories/application-repository.js';
import {
  aiAnalysisCompletedEvent,
  aiAnalysisStartedEvent,
  diagnosticCaseCreatedEvent,
  diagnosticCaseSafetyClosedEvent,
  diagnosticCaseSubmittedEvent,
  diagnosticResultReadyEvent,
  estimateCreatedEvent,
  humanReviewCompletedEvent,
  humanReviewRequestedEvent,
  mediaProcessingCompletedEvent,
  mediaUploadAuthorizedEvent,
  mediaUploadedEvent,
  moreEvidenceRequestedEvent,
  preliminaryScopeCreatedEvent,
  safetyEscalatedEvent,
} from './diagnosis-events.js';

/*
 * FIX-DIAG-004 Part A, AC-01 and AC-10 (decisions D-1 to D-6): the fourteen registered contracts load
 * with the repository's tree; every example validates and one missing a required field or carrying an
 * unknown one does not; the builders, over fixture records, pass the real outbox's validation (the
 * same `assertValidEvent` it runs before any statement); no payload schema admits a free-form string
 * beyond a pattern-restricted content type, so no answer, transcript, note, key or link can enter an
 * event; and exactly the fourteen events of specification section 9 are registered. Runs under
 * `pnpm test:contract` and `pnpm test`.
 */

const root = findRepositoryRoot(process.cwd());
if (root === undefined) throw new Error('the repository root was not found');
const contracts = loadEventContracts({ repositoryRoot: root });
const contractsDir = join(root, 'contracts/events');
const registry = JSON.parse(readFileSync(join(contractsDir, 'registry.json'), 'utf8')) as {
  events: {
    constant: string;
    owner: string;
    status: string;
    payload_schema?: string;
    examples?: string;
    pii_classification?: string;
    retention_class?: string;
  }[];
};
const entries = registry.events.filter((entry) => entry.owner === 'diagnosis-ai');
const readJson = (file: string): unknown =>
  JSON.parse(readFileSync(join(contractsDir, file), 'utf8'));

const id = (): string => randomUUID();
const WORKER = { type: 'system', id: 'f81570c5-595c-45ae-b76a-b534dc923980' } as const;
const NOW = new Date('2026-11-06T16:00:00.000Z');
const context = { actor: WORKER, occurredAt: NOW };
const user = { type: 'user', id: id() } as const;

function savedCase(status: DiagnosticCase['status'], version = 3): DiagnosticCase {
  return {
    id: id(),
    userId: id(),
    householdId: id(),
    propertyId: id(),
    equipmentId: null,
    status,
    statusChangedAt: NOW,
    version,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function asset(caseId: string, status: MediaAsset['processingStatus']): MediaAsset {
  const assetId = id();
  return {
    id: assetId,
    ownerDomain: 'diagnosis-ai',
    ownerEntityType: 'DiagnosticCase',
    ownerEntityId: caseId,
    bucket: 'fixture-bucket',
    objectKey: `diagnostics/${caseId}/original/${assetId}`,
    contentType: 'video/mp4',
    sizeBytes: 1000,
    checksum: null,
    classification: 'RESTRICTED',
    retentionPolicy: 'DIAGNOSTIC_RAW_MEDIA',
    deletionStatus: 'ACTIVE',
    uploadedBy: id(),
    uploadedAt: NOW,
    verifiedAt: NOW,
    processingStatus: status,
    sourceAssetId: null,
    processingFailureCode: null,
  };
}

function analysis(
  caseId: string,
  outcome: AIAnalysisAggregate['analysis']['outcome'],
): AIAnalysisAggregate {
  const analysisId = id();
  return {
    analysis: {
      id: analysisId,
      diagnosticCaseId: caseId,
      providerKey: 'fixture-provider-SENTINEL',
      modelVersionId: id(),
      promptVersionId: id(),
      ruleVersionId: id(),
      inputReferences: [{ kind: 'media_asset', id: id() }],
      propertyContextVersion: 3,
      outcome,
      sourceType: 'AI_INFERRED',
      confidence: 0.5,
      recordedAt: NOW,
    },
    hypotheses: [
      {
        id: id(),
        rank: 1,
        hypothesisCode: 'HYPOTHESIS_SENTINEL',
        sourceType: 'AI_INFERRED',
        confidence: 0.4,
        recordedAt: NOW,
      },
    ],
    safetyFindings: [
      {
        id: id(),
        findingCode: 'FINDING_SENTINEL',
        sourceType: 'AI_INFERRED',
        ruleVersionId: null,
        confidence: null,
        recordedAt: NOW,
      },
    ],
  };
}

function review(caseId: string, outcome: HumanReview['outcome']): HumanReview {
  return {
    id: id(),
    diagnosticCaseId: caseId,
    aiAnalysisId: id(),
    status: outcome === null ? 'REQUESTED' : 'COMPLETED',
    reviewerUserId: outcome === null ? null : id(),
    outcome,
    reviewerNotes: 'NOTES_SENTINEL',
    safetyGuidance: null,
    sourceType: 'HUMAN_REVIEWED',
    requestedAt: NOW,
    completedAt: outcome === null ? null : NOW,
    version: 2,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

const transition = (overrides: Partial<CaseTransitionRecord> = {}): CaseTransitionRecord => ({
  routeBases: [],
  closureBasis: null,
  guidance: null,
  operation: 'applyAnalysisResult',
  caseId: id(),
  versionRead: 2,
  from: 'ANALYZING',
  to: 'REVIEW_REQUIRED',
  fallbackReasons: ['NO_ACTIVE_SAFETY_POLICY'],
  reviewRequested: true,
  failureReason: null,
  analysisId: null,
  reviewId: null,
  openReviewId: null,
  safetyPolicy: null,
  ...overrides,
});

const check: SafetyCheck = {
  id: id(),
  diagnosticCaseId: id(),
  operationId: id(),
  policyName: 'diagnosis.safety-check',
  policyVersion: 1,
  decisionId: id(),
  outcome: 'allow',
  allowsResult: true,
  reasonCodes: ['REASON_SENTINEL'],
  evaluatedAt: NOW,
};

/** The fourteen builders over fixture records, as the commands call them (D-1). */
function producerEvents(): readonly OutboxEventInput[] {
  const draft = savedCase('DRAFT');
  const upload = asset(draft.id, 'UPLOADED');
  const processed = asset(draft.id, 'PROCESSED');
  const escalated = savedCase('REVIEW_REQUIRED');
  const escalation = analysis(escalated.id, 'SAFETY_ESCALATION');
  const decided = savedCase('CUSTOMER_DECISION');
  const recommendation: Recommendation = {
    id: id(),
    diagnosticCaseId: decided.id,
    aiAnalysisId: id(),
    humanReviewId: null,
    recommendationCode: 'RECOMMENDATION_SENTINEL',
    sourceType: 'AI_INFERRED',
    confidence: null,
    recordedAt: NOW,
    tradeCode: null,
  };
  const scope: PreliminaryScope = {
    id: id(),
    diagnosticCaseId: decided.id,
    scopeVersion: 1,
    recommendationId: recommendation.id,
    content: { note: 'SCOPE_SENTINEL' },
    finality: 'NON_FINAL',
    createdAt: NOW,
  };
  const version: EstimateVersion = {
    id: id(),
    estimateId: id(),
    diagnosticCaseId: decided.id,
    versionNumber: 1,
    preliminaryScopeId: scope.id,
    content: { note: 'ESTIMATE_SENTINEL' },
    finality: 'NON_FINAL',
    createdAt: NOW,
  };
  return [
    diagnosticCaseCreatedEvent({ actor: user, occurredAt: NOW }, draft),
    diagnosticCaseSubmittedEvent({ actor: user, occurredAt: NOW }, savedCase('SUBMITTED'), {
      verifiedMediaCount: 2,
      check,
      propertyContextVersion: 3,
    }),
    mediaUploadAuthorizedEvent({ actor: user, occurredAt: NOW }, draft, upload, NOW),
    mediaUploadedEvent({ actor: user, occurredAt: NOW }, draft, upload),
    mediaProcessingCompletedEvent(context, draft, processed, null),
    aiAnalysisStartedEvent(context, savedCase('ANALYZING')),
    aiAnalysisCompletedEvent(context, escalated, escalation),
    moreEvidenceRequestedEvent(context, savedCase('DRAFT'), {
      requestedBy: 'AI_ANALYSIS',
      analysisId: id(),
      reviewId: null,
    }),
    safetyEscalatedEvent(context, escalated, escalation, check),
    humanReviewRequestedEvent(
      context,
      escalated,
      review(escalated.id, null),
      transition({ failureReason: 'TIMEOUT', fallbackReasons: [] }),
      null,
    ),
    humanReviewCompletedEvent(
      { actor: user, occurredAt: NOW },
      savedCase('PRELIMINARY_RESULT_READY'),
      review(id(), 'RESULT_READY'),
    ),
    diagnosticResultReadyEvent(context, decided, recommendation),
    preliminaryScopeCreatedEvent(context, decided, scope),
    estimateCreatedEvent(context, decided, version),
    diagnosticCaseSafetyClosedEvent(
      { actor: user, occurredAt: NOW },
      savedCase('CLOSED'),
      review(id(), 'SAFETY_ESCALATION'),
      transition({
        operation: 'closeWithSafetyGuidance',
        from: 'REVIEWING',
        to: 'CLOSED',
        reviewRequested: false,
        closureBasis: 'SAFETY_ESCALATION_RECORDED',
        guidance: { id: 'TEST_GUIDANCE', version: 1 },
      }),
    ),
  ];
}

describe('FIX-DIAG-004 Part A: the registered Diagnosis & AI event contracts', () => {
  test('AC-01, AC-10: exactly the fourteen events of section 9 and the safety close of A-12 are registered, each with both fields', () => {
    expect(entries.map((entry) => entry.constant)).toEqual(
      DIAGNOSIS_EVENTS.map((event) => event.constant),
    );
    for (const entry of entries) {
      expect(entry.status).toBe('registered');
      expect(entry.pii_classification).toBe('INTERNAL');
      expect(entry.retention_class).toBe('delivered-outbox-event');
      expect(entry.payload_schema).toMatch(/^diagnosis-ai\/[a-z_]+\.v1\.schema\.json$/);
    }
    // the fourteen of section 9, the safety close of amendment A-12 (FIX-DIAG-005) and the two
    // deletion events of amendment A-30 (FIX-DIAG-008)
    expect(DIAGNOSIS_EVENTS).toHaveLength(17);
  });

  test('every example validates, and a required field removed or an extra field is refused', () => {
    for (const entry of entries) {
      const examples = readJson(entry.examples ?? '') as Record<string, unknown>[];
      expect(examples.length).toBeGreaterThan(0);
      for (const example of examples) {
        expect(validateEvent(contracts, example).ok).toBe(true);
        const payload = example.payload as Record<string, unknown>;
        for (const field of Object.keys(payload)) {
          const without = Object.fromEntries(Object.entries(payload).filter(([k]) => k !== field));
          expect(validateEvent(contracts, { ...example, payload: without }).ok).toBe(false);
        }
        expect(validateEvent(contracts, { ...example, payload: { ...payload, extra: 1 } }).ok).toBe(
          false,
        );
      }
    }
  });

  test('AC-01: the fourteen builders pass the real outbox validation and append once each', async () => {
    const events = producerEvents();
    // the case events only: the two deletion events of A-30 (FIX-DIAG-008) are intent events with
    // their own aggregate, built and proven in deletion-events.test.ts and the worker suite
    expect(events.map((event) => event.event_type)).toEqual(
      DIAGNOSIS_EVENTS.slice(0, 15).map((event) => event.eventType),
    );
    const outbox = createOutbox({ contracts });
    for (const event of events) {
      const recording = createRecordingTransaction({ rowCount: 1 });
      const stored = await runWithContext(
        { correlation_id: randomUUID(), request_id: randomUUID() },
        () => outbox.append(recording.tx, event),
      );
      expect(recording.calls).toHaveLength(1);
      expect(stored.aggregate_type).toBe('DiagnosticCase');
      expect(stored.metadata.producer).toBe('diagnosis-ai');
      expect(stored.market_id).toBeNull();
    }
  });

  test('redaction: no code, note, key, link, provider key or content reaches a payload', () => {
    const text = JSON.stringify(producerEvents());
    for (const sentinel of [
      'SENTINEL',
      'NOTES',
      'diagnostics/',
      'bucket',
      'fixture-provider',
      'http',
    ]) {
      expect(text).not.toContain(sentinel);
    }
  });

  test('no payload schema admits a free-form string', () => {
    for (const entry of entries) {
      const schema = readJson(entry.payload_schema ?? '') as {
        properties: Record<string, Record<string, unknown>>;
      };
      for (const [name, property] of Object.entries(schema.properties)) {
        const strings = JSON.stringify(property);
        if (!strings.includes('"string"')) continue;
        const bounded =
          property.format === 'uuid' ||
          property.format === 'date-time' ||
          property.enum !== undefined ||
          property.pattern !== undefined ||
          (property.type === 'array' && strings.includes('"enum"')) ||
          (property.type === 'array' && strings.includes('"format":"uuid"'));
        expect(bounded, `${entry.constant}.${name}`).toBe(true);
      }
    }
  });

  test('a builder refuses a record of the wrong state', () => {
    expect(() => diagnosticCaseCreatedEvent(context, savedCase('SUBMITTED'))).toThrow(TypeError);
    expect(() => aiAnalysisStartedEvent(context, savedCase('DRAFT'))).toThrow(TypeError);
    expect(() =>
      safetyEscalatedEvent(
        context,
        savedCase('REVIEW_REQUIRED'),
        analysis(id(), 'RESULT_READY'),
        undefined,
      ),
    ).toThrow(TypeError);
    expect(() =>
      humanReviewCompletedEvent(context, savedCase('DRAFT'), review(id(), null)),
    ).toThrow(TypeError);
    expect(() =>
      mediaUploadedEvent(context, savedCase('DRAFT'), asset(id(), 'PENDING_UPLOAD')),
    ).toThrow(TypeError);
    expect(() =>
      mediaProcessingCompletedEvent(context, savedCase('DRAFT'), asset(id(), 'UPLOADED'), null),
    ).toThrow(TypeError);
  });
});
