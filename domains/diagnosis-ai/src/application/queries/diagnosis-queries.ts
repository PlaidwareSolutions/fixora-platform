import type { Database, Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import type { ObjectStore } from '@fixora/platform-storage';

import {
  DIAGNOSIS_CASE_NOT_FOUND,
  DIAGNOSIS_CASE_NOT_UNDER_REVIEW,
  DIAGNOSIS_RESULT_NOT_READY,
  DIAGNOSIS_STORAGE_UNAVAILABLE,
} from '../../domain/errors/diagnosis-errors.js';
import type { CaptureWording } from '../../domain/value-objects/capture-requirements.js';
import type { IntakeQuestionSet } from '../../domain/value-objects/intake-questions.js';
import {
  escalationRecorded,
  evidenceReturns,
} from '../../domain/state-machines/case-operations.js';
import type { ReviewStatus } from '../../domain/value-objects/vocabulary.js';
import {
  type AITraceResponse,
  type AnalysisStatusResponse,
  type CaptureRequirementsResponse,
  type DiagnosticCaseResponse,
  type EvidenceResponse,
  type HumanReviewQueueResponse,
  type PreliminaryResultResponse,
  type TechnicianDiagnosticBriefResponse,
  toCaseResponse,
  toReviewResponse,
  toTraceEntry,
} from './dto.js';
import { holdSummary } from './orchestration-queries.js';
import {
  EVIDENCE_LINK_SECONDS,
  type DiagnosisRuntime,
  type UserActor,
  assertUserActor,
  auditActor,
  readId,
  withLifetime,
} from '../commands/runtime.js';

/**
 * The seven queries (specification section 8; FIX-DIAG-002 decisions D-4, D-21). Each reads on its
 * own transaction of `database`; authorisation was the route's. A case that does not exist answers
 * `DIAGNOSIS_CASE_NOT_FOUND`. The reviewer evidence read writes its audit row in the read's own
 * transaction before returning any link.
 */
export interface QueryDeps {
  readonly runtime: DiagnosisRuntime;
  readonly database: Database;
  /** The governed intake questions (FIX-HO-004, A-17); the placeholder when none was composed. */
  readonly intakeQuestions: IntakeQuestionSet;
  /** The governed capture wording (FIX-HO-005, A-23); the placeholder when none was composed. */
  readonly captureWording: CaptureWording;
}

async function withCase<T>(
  deps: QueryDeps,
  caseId: string,
  work: (
    tx: Transaction,
    aggregate: NonNullable<Awaited<ReturnType<DiagnosisRuntime['cases']['loadCase']>>>,
  ) => Promise<T>,
): Promise<T> {
  const id = readId(caseId, 'diagnostic_case_id');
  return deps.database.transaction(async (tx) => {
    const aggregate = await deps.runtime.cases.loadCase(tx, id);
    if (aggregate === undefined) throw new AppError(DIAGNOSIS_CASE_NOT_FOUND);
    return work(tx, aggregate);
  });
}

export function resolveCaseProperty(deps: QueryDeps, caseId: string): Promise<string | undefined> {
  return deps.database.transaction((tx) =>
    deps.runtime.app.findCasePropertyId(tx, readId(caseId, 'diagnostic_case_id')),
  );
}

export const getDiagnosticCase = (
  deps: QueryDeps,
  caseId: string,
): Promise<DiagnosticCaseResponse> =>
  withCase(deps, caseId, (_tx, aggregate) => Promise.resolve(toCaseResponse(aggregate)));

/**
 * `GetIntakeQuestions` (A-17): the governed question set for a case. The case must exist (the route
 * has already authorised the caller on its property); the set is the same for every case until
 * OD-W2-03 defines how it depends on trade and problem, and holds no personal data.
 */
export const getIntakeQuestions = (deps: QueryDeps, caseId: string): Promise<IntakeQuestionSet> =>
  withCase(deps, caseId, () => Promise.resolve(deps.intakeQuestions));

/**
 * `GetCaptureRequirements` (A-23): what a client needs before and during capture, all of it server
 * data: the media limits (`null` while OD-W2-02 is open), the purpose text of the two media
 * consents, the people-in-frame statement and the guidance prompts. The case must exist; the set is
 * the same for every case and holds no personal data.
 */
export const getCaptureRequirements = (
  deps: QueryDeps,
  caseId: string,
): Promise<CaptureRequirementsResponse> =>
  withCase(deps, caseId, () => {
    const limits = deps.runtime.mediaLimits;
    const wording = deps.captureWording;
    return Promise.resolve(
      Object.freeze({
        wording_set_id: wording.wording_set_id,
        version: wording.version,
        release_status: wording.release_status,
        media_limits:
          limits === null
            ? null
            : Object.freeze({
                allowed_content_types: [...limits.allowedContentTypes],
                max_size_bytes: limits.maxSizeBytes,
                max_assets_per_case: limits.maxAssetsPerCase,
                max_duration_seconds: limits.maxDurationSeconds,
              }),
        consents: wording.consents,
        people_in_frame: wording.people_in_frame,
        declined_notice: wording.declined_notice,
        no_evidence_notice: wording.no_evidence_notice,
        guidance: wording.guidance,
      }),
    );
  });

export const getAnalysisStatus = (
  deps: QueryDeps,
  caseId: string,
): Promise<AnalysisStatusResponse> =>
  withCase(deps, caseId, async (tx, aggregate) => {
    const analyses = await deps.runtime.analyses.listAnalyses(tx, aggregate.case.id);
    const open = await deps.runtime.reviews.findOpenReview(tx, aggregate.case.id);
    return Object.freeze({
      diagnostic_case_id: aggregate.case.id,
      status: aggregate.case.status,
      version: aggregate.case.version,
      latest_analysis_outcome: analyses.at(-1)?.analysis.outcome ?? null,
      review_status: open?.status ?? null,
    });
  });

const PUBLISHED = new Set(['CUSTOMER_DECISION', 'CLOSED']);

/** Labelled preliminary and not technician-confirmed; carries no figure (AC-08). */
export const getPreliminaryResult = (
  deps: QueryDeps,
  caseId: string,
): Promise<PreliminaryResultResponse> =>
  withCase(deps, caseId, async (tx, aggregate) => {
    if (!PUBLISHED.has(aggregate.case.status)) throw new AppError(DIAGNOSIS_RESULT_NOT_READY);
    const recommendations = await deps.runtime.results.listRecommendations(tx, aggregate.case.id);
    // FIX-DIAG-005 A-12: a case closed by the safety close is CLOSED but was never presented a
    // result. With no recommendation there is no result, whatever the status, so it is not served.
    if (recommendations.length === 0) throw new AppError(DIAGNOSIS_RESULT_NOT_READY);
    const scopes = await deps.runtime.results.listPreliminaryScopes(tx, aggregate.case.id);
    const scope = scopes.at(-1);
    return Object.freeze({
      label: 'PRELIMINARY' as const,
      technician_confirmed: false as const,
      diagnostic_case_id: aggregate.case.id,
      status: aggregate.case.status,
      recommendations: recommendations.map((r) => ({
        recommendation_code: r.recommendationCode,
        source_type: r.sourceType,
        confidence: r.confidence,
      })),
      scope:
        scope === undefined ? null : { scope_version: scope.scopeVersion, content: scope.content },
    });
  });

/** The reviewer evidence read (D-21): verified private media, short-lived links, audited. */
export function getDiagnosticEvidence(
  deps: QueryDeps,
  store: ObjectStore | undefined,
  input: { readonly caseId: string; readonly actor: UserActor },
): Promise<EvidenceResponse> {
  const actor = assertUserActor(input.actor, 'GetDiagnosticEvidence');
  return withCase(deps, input.caseId, async (tx, aggregate) => {
    if (store === undefined) throw new AppError(DIAGNOSIS_STORAGE_UNAVAILABLE);
    // L4: a reviewer reads evidence while the case waits for or is under review, not at will
    const open = await deps.runtime.reviews.findOpenReview(tx, aggregate.case.id);
    if (
      open === undefined &&
      aggregate.case.status !== 'REVIEW_REQUIRED' &&
      aggregate.case.status !== 'REVIEWING'
    ) {
      throw new AppError(DIAGNOSIS_CASE_NOT_UNDER_REVIEW);
    }
    const assets = aggregate.mediaAssets.filter(
      (a) =>
        a.sourceAssetId === null &&
        a.verifiedAt !== null &&
        // a rejected object (wrong type, corrupt) is never evidence, so it gets no signed link
        a.processingStatus !== 'REJECTED' &&
        a.deletionStatus === 'ACTIVE' &&
        /\/(original|audio)\//.test(a.objectKey),
    );
    await deps.runtime.audit(tx, {
      actor: auditActor(actor),
      action: 'diagnostic-evidence.read',
      resource: { type: 'diagnostic_case', id: aggregate.case.id },
      after: { asset_count: assets.length },
    });
    return Object.freeze({
      diagnostic_case_id: aggregate.case.id,
      assets: assets.map((a) => {
        // M3: an explicit short lifetime (the store may shorten it)
        const signed = withLifetime(
          (expiresInSeconds) =>
            store.signRead({
              key: a.objectKey,
              ...(expiresInSeconds === undefined ? {} : { expiresInSeconds }),
            }),
          EVIDENCE_LINK_SECONDS,
        );
        return {
          asset_id: a.id,
          content_type: a.contentType,
          read_url: signed.url.reveal(),
          expires_at: signed.expiresAt.toISOString(),
        };
      }),
    });
  });
}

export const getAITrace = (deps: QueryDeps, caseId: string): Promise<AITraceResponse> =>
  withCase(deps, caseId, async (tx, aggregate) =>
    Object.freeze({
      diagnostic_case_id: aggregate.case.id,
      analyses: (await deps.runtime.analyses.listAnalyses(tx, aggregate.case.id)).map(toTraceEntry),
    }),
  );

export function listHumanReviewQueue(
  deps: QueryDeps,
  limit = 100,
): Promise<HumanReviewQueueResponse> {
  return deps.database.transaction(async (tx) => {
    const statuses: ReviewStatus[] = ['REQUESTED', 'IN_PROGRESS'];
    const lists = await Promise.all(
      statuses.map((status) => deps.runtime.reviews.listReviewsByStatus(tx, status, limit)),
    );
    const reviews = lists
      .flat()
      .sort((a, b) => a.requestedAt.getTime() - b.requestedAt.getTime())
      .slice(0, limit);
    const entries = [];
    for (const review of reviews) {
      const found = await deps.runtime.cases.loadCase(tx, review.diagnosticCaseId);
      const summary = found === undefined ? undefined : await holdSummary(deps.runtime, tx, found);
      // A-40: what decides the legal actions of a review, read from the case's own history
      const analyses =
        found === undefined
          ? []
          : await deps.runtime.analyses.listAnalyses(tx, review.diagnosticCaseId);
      const reviewsOfCase =
        found === undefined
          ? []
          : await deps.runtime.reviews.listReviewsForCase(tx, review.diagnosticCaseId);
      entries.push(
        Object.freeze({
          ...toReviewResponse(review, found?.case.version ?? 0),
          hold_reasons: summary?.reasons ?? [],
          usable_media_count: summary?.usableMedia ?? 0,
          uploads_in_progress_count: summary?.uploadsInProgress ?? 0,
          reviewer_user_id: review.reviewerUserId,
          safety_escalation_recorded: escalationRecorded(analyses),
          evidence_returns_used: evidenceReturns(analyses, reviewsOfCase),
        }),
      );
    }
    return Object.freeze({ reviews: entries });
  });
}

/** The DTO contract only: no consumer exists in Wave 2 (requirement step 8). */
export const getTechnicianDiagnosticBrief = (
  deps: QueryDeps,
  caseId: string,
): Promise<TechnicianDiagnosticBriefResponse> =>
  withCase(deps, caseId, async (tx, aggregate) => {
    if (!PUBLISHED.has(aggregate.case.status)) throw new AppError(DIAGNOSIS_RESULT_NOT_READY);
    const recommendations = await deps.runtime.results.listRecommendations(tx, aggregate.case.id);
    // FIX-DIAG-005 A-12: a safety-closed case has no result to brief a technician on
    if (recommendations.length === 0) throw new AppError(DIAGNOSIS_RESULT_NOT_READY);
    return Object.freeze({
      label: 'PRELIMINARY' as const,
      technician_confirmed: false as const,
      diagnostic_case_id: aggregate.case.id,
      property_id: aggregate.case.propertyId,
      equipment_id: aggregate.case.equipmentId,
      recommendation_codes: recommendations.map((r) => r.recommendationCode),
    });
  });

/** The case a review belongs to, for the reviewer routes' resource; `undefined` for an unknown review. */
export function resolveReviewCase(deps: QueryDeps, reviewId: string): Promise<string | undefined> {
  return deps.database.transaction(async (tx) => {
    const review = await deps.runtime.reviews.loadReview(tx, readId(reviewId, 'review_id'));
    return review?.diagnosticCaseId;
  });
}
