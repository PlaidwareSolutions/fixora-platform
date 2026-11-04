import type { Database, Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import type { ObjectStore } from '@fixora/platform-storage';

import {
  DIAGNOSIS_CASE_NOT_FOUND,
  DIAGNOSIS_RESULT_NOT_READY,
  DIAGNOSIS_STORAGE_UNAVAILABLE,
} from '../../domain/errors/diagnosis-errors.js';
import type { ReviewStatus } from '../../domain/value-objects/vocabulary.js';
import {
  type AITraceResponse,
  type AnalysisStatusResponse,
  type DiagnosticCaseResponse,
  type EvidenceResponse,
  type HumanReviewQueueResponse,
  type PreliminaryResultResponse,
  type TechnicianDiagnosticBriefResponse,
  toCaseResponse,
  toReviewResponse,
  toTraceEntry,
} from './dto.js';
import {
  type DiagnosisRuntime,
  type UserActor,
  assertUserActor,
  auditActor,
  readId,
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
    const assets = aggregate.mediaAssets.filter(
      (a) =>
        a.verifiedAt !== null &&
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
        const signed = store.signRead({ key: a.objectKey });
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
    return Object.freeze({ reviews: reviews.map(toReviewResponse) });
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
