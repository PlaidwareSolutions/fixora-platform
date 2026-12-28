import type { Database, Transaction } from '@fixora/platform-database';
import { type Histogram, defineHistogram } from '@fixora/platform-observability';
import { AppError } from '@fixora/platform-errors';
import type { ObjectStore } from '@fixora/platform-storage';

import {
  DIAGNOSIS_CASE_NOT_FOUND,
  DIAGNOSIS_CASE_NOT_UNDER_REVIEW,
  DIAGNOSIS_RESULT_NOT_READY,
  DIAGNOSIS_STORAGE_UNAVAILABLE,
} from '../../domain/errors/diagnosis-errors.js';
import type { DiagnosisSettings } from '../../domain/state-machines/settings.js';
import { isStopRecorded, isStuck, statusStep } from '../../domain/state-machines/status-step.js';
import type { CaptureWording } from '../../domain/value-objects/capture-requirements.js';
import {
  readSafetyAnswers,
  safetyAnswerRule,
  safetyAttention,
  safetyRank,
} from '../../domain/value-objects/safety-answers.js';
import { waitingSafetyAnswers } from '../../infrastructure/repositories/safety-answer-repository.js';
import type { DiagnosticCaseAggregate } from '../../domain/aggregates/model.js';
import type { IntakeQuestionSet } from '../../domain/value-objects/intake-questions.js';
import { PLACEHOLDER_MARK, withoutMark } from '../../domain/value-objects/placeholder-mark.js';
import {
  escalationRecorded,
  evidenceReturns,
} from '../../domain/state-machines/case-operations.js';
import {
  type ResultWording,
  recommendationTextFor,
  resultPresentation,
} from '../../domain/value-objects/result-wording.js';
import type { StatusWording } from '../../domain/value-objects/status-wording.js';
import type { ReviewStatus } from '../../domain/value-objects/vocabulary.js';
import {
  type AITraceResponse,
  type AnalysisStatusResponse,
  type CaptureRequirementsResponse,
  type DiagnosticCaseResponse,
  type EvidenceResponse,
  type HumanReviewQueueResponse,
  type OpenCasesResponse,
  type PreliminaryResultResponse,
  type SafetyAnswersResponse,
  type TechnicianBriefMediaResponse,
  type TechnicianDiagnosticBriefResponse,
  resultTradeCode,
  toCaseResponse,
  toResultEntry,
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
  /** The governed status wording (FIX-HO-006, A-32); the placeholder when none was composed. */
  readonly statusWording: StatusWording;
  /** The governed result wording (FIX-HO-007, A-45); the placeholder when none was composed. */
  readonly resultWording: ResultWording;
  /** The governed settings: `maxWaitSeconds` decides when a waiting case is "stuck" (A-32). */
  readonly settings: DiagnosisSettings;
  /**
   * Whether a technician may be shown the homeowner's captured media (FIX-TECH-006, OD-W4-15). False
   * until the founder and counsel decide which consent covers it: no link is then ever minted.
   */
  readonly technicianMediaReleased?: boolean;
  /** Records the time in state of each status read; no identifier is a label (FIX-HO-006 D11). */
  readonly stateAge?: Histogram;
}

/** Time in state, read by support from server metrics and never from client events (FIX-HO-006). */
export const CASE_STATE_AGE = defineHistogram({
  name: 'diagnosis.case_state_age',
  unit: 'ms',
  description:
    'Time a diagnostic case has been in its current status step, by step, per status read',
  labels: ['step'],
});

/** An engineering page size for the resume list, not a business value (FIX-HO-006 D5). */
export const OPEN_CASES_PAGE = 20;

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
 * OD-W2-03 defines how it depends on trade and problem, and holds no personal data. What a question
 * means is the server's own reading and is left out (G-HO-004-1).
 */
export const getIntakeQuestions = (deps: QueryDeps, caseId: string): Promise<IntakeQuestionSet> =>
  withCase(deps, caseId, () =>
    Promise.resolve({
      ...deps.intakeQuestions,
      questions: deps.intakeQuestions.questions.map((q) => ({
        question_key: q.question_key,
        section: q.section,
        prompt: q.prompt,
        answer_type: q.answer_type,
        required: q.required,
      })),
    }),
  );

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

/**
 * `GetAnalysisStatus` (A-32): the one step a household sees, from facts the domain already stores.
 * It returns identifiers-free, content-free values only: no answer, transcript, media key, note,
 * reviewer, policy name or reason. A stop is what the stored facts say (a `deny` check, a recorded
 * escalation, a safety close); the client decides nothing about danger. The wording is the
 * governed set, and the safety sentences are the A-17 wording, verbatim.
 */
export const getAnalysisStatus = (
  deps: QueryDeps,
  caseId: string,
): Promise<AnalysisStatusResponse> =>
  withCase(deps, caseId, async (tx, aggregate) => {
    const { runtime } = deps;
    const id = aggregate.case.id;
    const analyses = await runtime.analyses.listAnalyses(tx, id);
    const reviews = await runtime.reviews.listReviewsForCase(tx, id);
    const recommendations = await runtime.results.listRecommendations(tx, id);
    const check = await runtime.app.findLatestSafetyCheck(tx, id);
    const open = reviews.find((review) => review.status !== 'COMPLETED');
    const outcomes = [
      ...analyses.map((a) => a.analysis.outcome),
      ...reviews.map((review) => review.outcome),
    ];
    const step = statusStep({
      status: aggregate.case.status,
      hasRecommendation: recommendations.length > 0,
      returnedForEvidence: outcomes.includes('MORE_EVIDENCE_REQUIRED'),
      stopRecorded: isStopRecorded(check?.outcome, outcomes),
    });
    // time in the status, not time since the last save: a save that keeps the status must not reset it
    const ageMs = Math.max(0, runtime.clock().getTime() - aggregate.case.statusChangedAt.getTime());
    deps.stateAge?.record(ageMs, { step });
    const stuck = isStuck(step, ageMs, deps.settings.maxWaitSeconds);
    const wording = deps.statusWording;
    const entry = wording.steps.find((candidate) => candidate.step === step);
    if (entry === undefined) throw new TypeError('getAnalysisStatus: the wording lacks a step');
    // the step's own sentence carries the draft mark, so the notice beside it does not repeat it
    const marked = entry.text.endsWith(PLACEHOLDER_MARK);
    const noticeFor = (outcome: string): string | null => {
      const text = deps.intakeQuestions.outcome_notices.find((n) => n.outcome === outcome)?.text;
      if (text === undefined) return null;
      return marked ? withoutMark(text) : text;
    };
    let safetyNotice: string | null = null;
    if (step === 'STOPPED') safetyNotice = noticeFor('deny');
    else if (check?.outcome === 'review' && SAFETY_NOTICE_STEPS.has(step)) {
      safetyNotice = noticeFor('review');
    }
    return Object.freeze({
      diagnostic_case_id: id,
      status: aggregate.case.status,
      version: aggregate.case.version,
      latest_analysis_outcome: analyses.at(-1)?.analysis.outcome ?? null,
      review_status: open?.status ?? null,
      step,
      stuck,
      safety_notice: safetyNotice,
      wording_set_id: wording.wording_set_id,
      wording_version: wording.version,
      release_status: wording.release_status,
      notice: Object.freeze({ title: entry.title, text: entry.text }),
      stuck_notice: stuck ? wording.stuck_notice : null,
      turnaround_notice:
        step === 'WAITING_FOR_PERSON' || step === 'WITH_A_PERSON'
          ? wording.turnaround_notice
          : null,
    });
  });

/** The steps in which a stored `review` is still worth stating; never in a final or idle step. */
const SAFETY_NOTICE_STEPS: ReadonlySet<string> = new Set([
  'RECEIVED',
  'PROCESSING',
  'ANALYSING',
  'WAITING_FOR_PERSON',
  'WITH_A_PERSON',
  'PREPARING_RESULT',
]);

/**
 * `ListDiagnosticCases` (A-33): the open cases of one property, newest first, so a household can
 * resume one. The route has authorised the caller on the property; the list holds no content.
 */
export function listDiagnosticCases(
  deps: QueryDeps,
  propertyId: string,
): Promise<OpenCasesResponse> {
  const id = readId(propertyId, 'property_id');
  return deps.database.transaction(async (tx) => {
    const cases = await deps.runtime.cases.listOpenCasesForProperty(tx, id, OPEN_CASES_PAGE);
    return Object.freeze({
      cases: cases.map((c) =>
        Object.freeze({
          diagnostic_case_id: c.id,
          status: c.status,
          version: c.version,
          created_at: c.createdAt.toISOString(),
        }),
      ),
    });
  });
}

const PUBLISHED = new Set(['CUSTOMER_DECISION', 'CLOSED']);

/** A-46: a recorded stop (stored `deny` check, escalated analysis or review) overrides any result. */
export async function stopRecordedIn(
  repositories: Pick<DiagnosisRuntime, 'analyses' | 'reviews' | 'app'>,
  tx: Transaction,
  caseId: string,
): Promise<boolean> {
  const analyses = await repositories.analyses.listAnalyses(tx, caseId);
  const reviews = await repositories.reviews.listReviewsForCase(tx, caseId);
  const check = await repositories.app.findLatestSafetyCheck(tx, caseId);
  const outcomes = [
    ...analyses.map((a) => a.analysis.outcome),
    ...reviews.map((review) => review.outcome),
  ];
  return isStopRecorded(check?.outcome, outcomes);
}

const stopRecorded = (deps: QueryDeps, tx: Transaction, caseId: string): Promise<boolean> =>
  stopRecordedIn(deps.runtime, tx, caseId);

/**
 * Labelled preliminary and not technician-confirmed; carries no figure (AC-08). FIX-HO-007 (A-45,
 * A-46): the governed words travel with it (`presentation`, and a `text` for each recommendation),
 * a case with a recorded stop is never served (it answers the same "not ready" as a safety close),
 * and a release composition returns no scope prose (round 5 additions: approved templates only).
 */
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
    // A-46: safety overrides everything (invariant 3). The rule is the status read's own.
    const id = aggregate.case.id;
    if (await stopRecorded(deps, tx, id)) throw new AppError(DIAGNOSIS_RESULT_NOT_READY);
    const scopes = await deps.runtime.results.listPreliminaryScopes(tx, id);
    const scope = scopes.at(-1);
    const wording = deps.resultWording;
    return Object.freeze({
      label: 'PRELIMINARY' as const,
      technician_confirmed: false as const,
      diagnostic_case_id: id,
      status: aggregate.case.status,
      recommendations: recommendations.map((r) => ({
        recommendation_code: r.recommendationCode,
        source_type: r.sourceType,
        confidence: r.confidence,
        text: recommendationTextFor(wording, r.recommendationCode),
      })),
      scope:
        scope === undefined
          ? null
          : {
              scope_version: scope.scopeVersion,
              content: deps.runtime.release ? null : scope.content,
            },
      // A-52: the reviewer's bookable trade, or null; the same rule as the booking read
      trade_code: resultTradeCode(recommendations),
      presentation: resultPresentation(
        wording,
        recommendations.map((r) => r.sourceType),
      ),
    });
  });

type MediaAsset = NonNullable<
  Awaited<ReturnType<DiagnosisRuntime['cases']['loadCase']>>
>['mediaAssets'][number];

/** The assets a reader may be given a link for: verified, accepted, active originals and audio. */
function verifiedOriginals(assets: readonly MediaAsset[]): readonly MediaAsset[] {
  return assets.filter(
    (a) =>
      a.sourceAssetId === null &&
      a.verifiedAt !== null &&
      // a rejected object (wrong type, corrupt) is never evidence, so it gets no signed link
      a.processingStatus !== 'REJECTED' &&
      a.deletionStatus === 'ACTIVE' &&
      /\/(original|audio)\//.test(a.objectKey),
  );
}

/** One signed read link with an explicit short lifetime (M3; the store may shorten it). */
function signedAsset(store: ObjectStore, a: MediaAsset) {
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
}

/** L4: a reviewer reads a case while it waits for or is under review, not at will. */
async function assertUnderReview(
  deps: QueryDeps,
  tx: Transaction,
  aggregate: DiagnosticCaseAggregate,
): Promise<void> {
  const { id, status } = aggregate.case;
  if (status === 'REVIEW_REQUIRED' || status === 'REVIEWING') return;
  if ((await deps.runtime.reviews.findOpenReview(tx, id)) === undefined) {
    throw new AppError(DIAGNOSIS_CASE_NOT_UNDER_REVIEW);
  }
}

/**
 * `GetSafetyAnswers` (G-HO-004-1): each safety question of a case under review with its answer, for
 * the reviewer. It needs no storage, so it answers while the photos cannot be read. The audit row says
 * that the answers were read and how many there are, never which question or what was answered.
 */
export function getSafetyAnswers(
  deps: QueryDeps,
  input: { readonly caseId: string; readonly actor: UserActor },
): Promise<SafetyAnswersResponse> {
  const actor = assertUserActor(input.actor, 'GetSafetyAnswers');
  return withCase(deps, input.caseId, async (tx, aggregate) => {
    await assertUnderReview(deps, tx, aggregate);
    const set = deps.intakeQuestions;
    const stored = new Map(aggregate.intakeAnswers.map((a) => [a.questionKey, a]));
    const answers = readSafetyAnswers(deps.runtime.safetyQuestions, aggregate.intakeAnswers);
    await deps.runtime.audit(tx, {
      actor: auditActor(actor),
      action: 'diagnostic-safety-answers.read',
      resource: { type: 'diagnostic_case', id: aggregate.case.id },
      after: { question_count: answers.length },
    });
    return Object.freeze({
      diagnostic_case_id: aggregate.case.id,
      question_set_id: set.question_set_id,
      question_set_version: set.version,
      answers: answers.map((a) => {
        const row = stored.get(a.questionKey);
        const under = row?.questionSet ?? null;
        return Object.freeze({
          question_key: a.questionKey,
          prompt: a.prompt,
          kind: a.kind,
          answer: a.answer,
          earlier_answers: a.earlier,
          attention: a.attention,
          answered_at: row?.answeredAt.toISOString() ?? null,
          answered_under:
            under === null
              ? null
              : { question_set_id: under.id, question_set_version: under.version },
        });
      }),
    });
  });
}

/** The reviewer evidence read (D-21): verified private media, short-lived links, audited. */
export function getDiagnosticEvidence(
  deps: QueryDeps,
  store: ObjectStore | undefined,
  input: { readonly caseId: string; readonly actor: UserActor },
): Promise<EvidenceResponse> {
  const actor = assertUserActor(input.actor, 'GetDiagnosticEvidence');
  return withCase(deps, input.caseId, async (tx, aggregate) => {
    if (store === undefined) throw new AppError(DIAGNOSIS_STORAGE_UNAVAILABLE);
    await assertUnderReview(deps, tx, aggregate);
    const assets = verifiedOriginals(aggregate.mediaAssets);
    await deps.runtime.audit(tx, {
      actor: auditActor(actor),
      action: 'diagnostic-evidence.read',
      resource: { type: 'diagnostic_case', id: aggregate.case.id },
      after: { asset_count: assets.length },
    });
    return Object.freeze({
      diagnostic_case_id: aggregate.case.id,
      assets: assets.map((a) => signedAsset(store, a)),
    });
  });
}

export const getAITrace = (deps: QueryDeps, caseId: string): Promise<AITraceResponse> =>
  withCase(deps, caseId, async (tx, aggregate) =>
    Object.freeze({
      diagnostic_case_id: aggregate.case.id,
      analyses: (await deps.runtime.analyses.listAnalyses(tx, aggregate.case.id)).map(toTraceEntry),
      // A-52: the recorded results, so the reviewer reads back the trade they named
      results: (await deps.runtime.results.listRecommendations(tx, aggregate.case.id)).map(
        toResultEntry,
      ),
    }),
  );

export function listHumanReviewQueue(
  deps: QueryDeps,
  limit = 100,
): Promise<HumanReviewQueueResponse> {
  return deps.database.transaction(async (tx) => {
    const statuses: ReviewStatus[] = ['REQUESTED', 'IN_PROGRESS'];
    const rule = safetyAnswerRule(deps.runtime.safetyQuestions);
    const lists = await Promise.all(
      statuses.map((status) => deps.runtime.reviews.listReviewsByStatus(tx, status, limit, rule)),
    );
    const found = [];
    for (const review of lists.flat()) {
      const aggregate = await deps.runtime.cases.loadCase(tx, review.diagnosticCaseId);
      const attention =
        aggregate === undefined
          ? null
          : safetyAttention(deps.runtime.safetyQuestions, aggregate.intakeAnswers);
      found.push({ review, aggregate, rank: safetyRank(attention) });
    }
    const waiting = await waitingSafetyAnswers(tx, rule);
    const reviews = found
      .sort(
        (a, b) =>
          a.rank - b.rank || a.review.requestedAt.getTime() - b.review.requestedAt.getTime(),
      )
      .slice(0, limit);
    const entries = [];
    for (const { review, aggregate: found } of reviews) {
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
          safety_answer_attention: summary?.safetyAnswers ?? null,
          reviewer_user_id: review.reviewerUserId,
          safety_escalation_recorded: escalationRecorded(analyses),
          evidence_returns_used: evidenceReturns(analyses, reviewsOfCase),
        }),
      );
    }
    return Object.freeze({
      reviews: entries,
      safety_answers: Object.freeze({
        waiting_count: waiting.count,
        not_ready_count: waiting.notReady,
        newest_submitted_at: waiting.newestAt?.toISOString() ?? null,
      }),
    });
  });
}

/**
 * `GetTechnicianDiagnosticBrief` (FIX-TECH-006, A-6): the result part of the technician's brief. The
 * caller (the API composition) has proved the assigned technician; this read decides nothing about
 * access. A recorded stop (A-46) is served as `STOPPED` with the A-17 `deny` notice alone, never as a
 * result and never as an error; a case with no readable result answers `DIAGNOSIS_RESULT_NOT_READY`.
 * The words are the governed ones (HO-007), never a raw code; the homeowner-voiced next-step and
 * booking sentences, scope prose, the case id and the property id are never part of it.
 */
export const getTechnicianDiagnosticBrief = (
  deps: QueryDeps,
  caseId: string,
): Promise<TechnicianDiagnosticBriefResponse> =>
  withCase(deps, caseId, async (tx, aggregate) => {
    if (!PUBLISHED.has(aggregate.case.status)) throw new AppError(DIAGNOSIS_RESULT_NOT_READY);
    const id = aggregate.case.id;
    const recommendations = await deps.runtime.results.listRecommendations(tx, id);
    // FIX-DIAG-005 A-12: a safety-closed case has no result to brief a technician on
    if (recommendations.length === 0) throw new AppError(DIAGNOSIS_RESULT_NOT_READY);
    const wording = deps.resultWording;
    if (await stopRecorded(deps, tx, id)) {
      const deny = deps.intakeQuestions.outcome_notices.find((n) => n.outcome === 'deny')?.text;
      return Object.freeze({
        state: 'STOPPED' as const,
        label: 'PRELIMINARY' as const,
        technician_confirmed: false as const,
        safety: Object.freeze({ notice: deny ?? wording.safety_instruction }),
        recommendations: Object.freeze([]),
        presentation: null,
        equipment_id: null,
      });
    }
    const presentation = resultPresentation(
      wording,
      recommendations.map((r) => r.sourceType),
    );
    return Object.freeze({
      state: 'READY' as const,
      label: 'PRELIMINARY' as const,
      technician_confirmed: false as const,
      safety: Object.freeze({ notice: wording.safety_instruction }),
      recommendations: Object.freeze(
        recommendations.map((r) =>
          Object.freeze({
            text: recommendationTextFor(wording, r.recommendationCode),
            source_type: r.sourceType,
            confidence: r.confidence,
          }),
        ),
      ),
      presentation: Object.freeze({
        wording_set_id: presentation.wording_set_id,
        wording_version: presentation.wording_version,
        release_status: presentation.release_status,
        preliminary_label: presentation.preliminary_label,
        confidence_notice: presentation.confidence_notice,
        limitations_notice: presentation.limitations_notice,
        reviewed_notice: presentation.reviewed_notice,
      }),
      equipment_id: aggregate.case.equipmentId,
    });
  });

/**
 * `GetTechnicianBriefMedia` (FIX-TECH-006, D2): the verified private media of a case as short-lived
 * signed links, for a technician the caller has just proved assigned. Built and tested, and off
 * until `technicianMediaReleased` (OD-W4-15): while off, or while the case is not a readable,
 * un-stopped result, the answer is `NOT_RELEASED` with no link, no store call and no audit row. The
 * asset filter, the 300-second lifetime and the audit-before-link order are the reviewer read's.
 * Every call mints fresh links; nothing is stored or refreshable.
 */
export function getTechnicianBriefMedia(
  deps: QueryDeps,
  store: ObjectStore | undefined,
  input: {
    readonly caseId: string;
    readonly actor: UserActor;
    readonly serviceRequestId: string;
  },
): Promise<TechnicianBriefMediaResponse> {
  const actor = assertUserActor(input.actor, 'GetTechnicianBriefMedia');
  const serviceRequestId = readId(input.serviceRequestId, 'service_request_id');
  const notReleased: TechnicianBriefMediaResponse = Object.freeze({
    state: 'NOT_RELEASED' as const,
    assets: Object.freeze([]),
  });
  if (deps.technicianMediaReleased !== true) return Promise.resolve(notReleased);
  return withCase(deps, input.caseId, async (tx, aggregate) => {
    if (!PUBLISHED.has(aggregate.case.status)) return notReleased;
    const id = aggregate.case.id;
    const recommendations = await deps.runtime.results.listRecommendations(tx, id);
    if (recommendations.length === 0 || (await stopRecorded(deps, tx, id))) return notReleased;
    if (store === undefined) throw new AppError(DIAGNOSIS_STORAGE_UNAVAILABLE);
    const assets = verifiedOriginals(aggregate.mediaAssets);
    // the audit row is written in this read's own transaction before any link is returned
    await deps.runtime.audit(tx, {
      actor: auditActor(actor),
      action: 'technician-brief.media-read',
      resource: { type: 'diagnostic_case', id },
      after: { asset_count: assets.length, service_request_id: serviceRequestId },
    });
    return Object.freeze({
      state: 'AVAILABLE' as const,
      assets: Object.freeze(assets.map((a) => signedAsset(store, a))),
    });
  });
}

/** The case a review belongs to, for the reviewer routes' resource; `undefined` for an unknown review. */
export function resolveReviewCase(deps: QueryDeps, reviewId: string): Promise<string | undefined> {
  return deps.database.transaction(async (tx) => {
    const review = await deps.runtime.reviews.loadReview(tx, readId(reviewId, 'review_id'));
    return review?.diagnosticCaseId;
  });
}
