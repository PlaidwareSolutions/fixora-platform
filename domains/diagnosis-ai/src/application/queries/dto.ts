import type {
  SafetyAnswerKind,
  SafetyAnswerValue,
  SafetyAttention,
} from '../../domain/value-objects/safety-answers.js';
import type {
  AIAnalysisAggregate,
  DiagnosticCaseAggregate,
  HumanReview,
  Recommendation,
} from '../../domain/aggregates/model.js';
import type { SafetyCheck } from '../../infrastructure/repositories/application-repository.js';
import type { StatusStep } from '../../domain/value-objects/status-wording.js';

/**
 * The purpose-built response DTOs (API & Contract Specification section 25; FIX-DIAG-002). Snake
 * case on the wire, like every other domain. A DTO never carries an object key, a bucket, a
 * checksum, a transcript, an intake answer, reviewer notes, a user id or a signed link, other than
 * the one link a response hands the client on purpose.
 */
export interface MediaAssetResponse {
  readonly asset_id: string;
  readonly content_type: string;
  readonly size_bytes: number;
  readonly processing_status: string;
  readonly verified: boolean;
  /** Set only on the confirmation of an object that does not match: the asset was rejected. */
  readonly rejection?: 'DIAGNOSIS_MEDIA_MISMATCH';
  readonly mismatch_fields?: readonly string[];
}

export interface SafetyCheckResponse {
  /** `allow`, `deny` or `review`; `review` with no policy when none was active (fail closed). */
  readonly outcome: 'allow' | 'deny' | 'review';
  readonly allows_result: boolean;
  readonly reason_codes: readonly string[];
}

export interface DiagnosticCaseResponse {
  readonly diagnostic_case_id: string;
  readonly property_id: string;
  readonly equipment_id: string | null;
  readonly status: string;
  readonly version: number;
  readonly created_at: string;
  readonly intake_answer_count: number;
  /**
   * The household's own answers (CONFIDENTIAL): returned to a caller authorised to read the case,
   * never logged, never audited, never in an event (FIX-DIAG-002 F12).
   */
  readonly intake_answers: readonly { readonly question_key: string; readonly answer: unknown }[];
  readonly media: readonly MediaAssetResponse[];
}

/** The answer of `CheckCaseSafety` (A-18): the outcome of the deterministic check, nothing stored. */
export interface CheckedSafetyResponse {
  readonly diagnostic_case_id: string;
  readonly safety_check: SafetyCheckResponse;
}

export interface SubmittedResponse {
  readonly diagnostic_case_id: string;
  readonly status: string;
  readonly version: number;
  readonly status_url: string;
  readonly safety_check: SafetyCheckResponse;
}

export interface UploadRequestResponse {
  readonly asset_id: string;
  readonly upload_url: string;
  readonly method: 'PUT';
  readonly expires_at: string;
  readonly required_headers: Readonly<Record<string, string>>;
}

export interface AnalysisStatusResponse {
  readonly diagnostic_case_id: string;
  readonly status: string;
  readonly version: number;
  readonly latest_analysis_outcome: string | null;
  readonly review_status: string | null;
  /** FIX-HO-006 (A-32): the one step a household sees; derived from stored facts, decides nothing. */
  readonly step: StatusStep;
  /** True only in an automatic step older than the governed `maxWaitSeconds` (`null` = never). */
  readonly stuck: boolean;
  /** The governed A-17 wording for a stop, or for a stored `review`; `null` otherwise. Never an all-clear. */
  readonly safety_notice: string | null;
  readonly wording_set_id: string;
  readonly wording_version: number;
  readonly release_status: 'NOT_FOR_RELEASE' | 'GOVERNED';
  /** The governed title and text of the current step. */
  readonly notice: { readonly title: string; readonly text: string };
  readonly stuck_notice: string | null;
  /** `null` until the founder sets a turnaround (OD-W2-05). */
  readonly turnaround_notice: string | null;
}

/** One open case of a property (A-33): enough to resume it; the status page owns the step. */
export interface OpenCaseResponse {
  readonly diagnostic_case_id: string;
  readonly status: string;
  readonly version: number;
  readonly created_at: string;
}

export interface OpenCasesResponse {
  readonly cases: readonly OpenCaseResponse[];
}

export interface PreliminaryResultResponse {
  /** Always `PRELIMINARY`: the result is not technician-confirmed (invariant 5). */
  readonly label: 'PRELIMINARY';
  readonly technician_confirmed: false;
  readonly diagnostic_case_id: string;
  readonly status: string;
  readonly recommendations: readonly {
    readonly recommendation_code: string;
    readonly source_type: string;
    readonly confidence: number | null;
    /** Governed words for this recommendation (A-45); never the raw code. */
    readonly text: string;
  }[];
  /** `content` is `null` in a release composition: approved templates only (A-45, A-46). */
  readonly scope: { readonly scope_version: number; readonly content: unknown } | null;
  /**
   * A-52 (FIX-DIAG-010): the bookable trade the named reviewer gave this result, an opaque code of
   * Marketplace Supply's trades, or `null` (no trade: the result offers no booking). No trade name
   * and no booking data: the booking offer is Fulfillment's read (FIX-FUL-006).
   */
  readonly trade_code: string | null;
  /** The governed wording of the result screen (A-45). No client-side wording. */
  readonly presentation: {
    readonly wording_set_id: string;
    readonly wording_version: number;
    readonly release_status: string;
    readonly preliminary_label: string;
    readonly confidence_notice: string;
    readonly limitations_notice: string;
    readonly safety_instruction: string;
    readonly next_step_notice: string;
    readonly booking_notice: string;
    /** Present only when a person reviewed the result; no reviewer detail. */
    readonly reviewed_notice: string | null;
  };
}

export interface EvidenceResponse {
  readonly diagnostic_case_id: string;
  readonly assets: readonly {
    readonly asset_id: string;
    readonly content_type: string;
    readonly read_url: string;
    readonly expires_at: string;
  }[];
}

export interface AITraceResponse {
  readonly diagnostic_case_id: string;
  readonly analyses: readonly {
    readonly analysis_id: string;
    readonly outcome: string;
    readonly provider_key: string;
    readonly model_version_id: string;
    readonly prompt_version_id: string;
    readonly rule_version_id: string;
    readonly property_context_version: number;
    readonly recorded_at: string;
  }[];
  /**
   * A-52 (FIX-DIAG-010): the recorded results of the case, so a reviewer reads back what was stored:
   * identifiers and codes only (no scope, no notes, no wording).
   */
  readonly results: readonly {
    readonly recommendation_id: string;
    readonly recommendation_code: string;
    readonly source_type: string;
    readonly human_review_id: string | null;
    readonly trade_code: string | null;
    readonly recorded_at: string;
  }[];
}

export interface HumanReviewResponse {
  readonly review_id: string;
  readonly diagnostic_case_id: string;
  readonly status: string;
  readonly outcome: string | null;
  readonly version: number;
  /** The case version a reviewer sends as `expected_version` on start and complete. */
  readonly case_version: number;
  readonly requested_at: string;
}

/** A review in the queue, with what a reviewer needs to see before acting (A-27): why the case is held and its evidence. */
export interface HumanReviewQueueEntry extends HumanReviewResponse {
  readonly hold_reasons: readonly HoldReason[];
  readonly usable_media_count: number;
  readonly uploads_in_progress_count: number;
  /**
   * A-40: the user the review names (null until it is started), whether any analysis recorded a
   * safety escalation, and how many times the case already went back for more evidence. Derived
   * from rows the query loads; they let a reviewer screen offer only what the server will accept.
   */
  readonly reviewer_user_id: string | null;
  readonly safety_escalation_recorded: boolean;
  readonly evidence_returns_used: number;
  readonly safety_answer_attention: SafetyAttention | null;
}

export interface HumanReviewQueueResponse {
  /** The cases with a safety answer that needs a person come first, then the oldest request. */
  readonly reviews: readonly HumanReviewQueueEntry[];
  /**
   * G-HO-004-1: every submitted case with a yes to a safety question that no reviewer has taken yet,
   * counted beyond the limit of the lists. A number and a time only: no case and no answer.
   */
  readonly safety_answers: {
    readonly waiting_count: number;
    /** How many of them no reviewer can open or route yet. */
    readonly not_ready_count: number;
    /** When the newest of them was submitted; `null` when there is none. */
    readonly newest_submitted_at: string | null;
  };
}

/**
 * The safety questions of a case under review and what was answered (G-HO-004-1), for its reviewer
 * only: what needs a person first. Nothing here says that a case is safe.
 */
export interface SafetyAnswersResponse {
  readonly diagnostic_case_id: string;
  /** The question set in force, whose wording `prompt` is. */
  readonly question_set_id: string;
  readonly question_set_version: number;
  readonly answers: readonly {
    readonly question_key: string;
    /** `null` for a question the set in force does not hold. */
    readonly prompt: string | null;
    /** `statement`: something to confirm, never a danger. `unknown`: not in the set in force. */
    readonly kind: SafetyAnswerKind;
    readonly answer: SafetyAnswerValue;
    /** What it was before a change after the case was first sent; each counts for `attention`. */
    readonly earlier_answers: readonly SafetyAnswerValue[];
    /** `YES` or `UNCLEAR` when the answer needs a person; `null` otherwise. */
    readonly attention: SafetyAttention | null;
    /** `null` when there is no answer. */
    readonly answered_at: string | null;
    /** The set the answer was given under; `null` when that was not recorded, or there is no answer. */
    readonly answered_under: {
      readonly question_set_id: string;
      readonly question_set_version: number;
    } | null;
  }[];
}

/**
 * The result part of the technician diagnostic brief (FIX-TECH-006, ambiguity A-6): governed words
 * only, never a raw recommendation code, a case id or a property id. `state` is the server's word:
 * a recorded stop (A-46) is `STOPPED` and carries the safety notice alone. `equipment_id` is for the
 * API composition, which asks Home Intelligence for the equipment's facts; it is never forwarded.
 */
export interface TechnicianDiagnosticBriefResponse {
  readonly state: 'READY' | 'STOPPED';
  readonly label: 'PRELIMINARY';
  readonly technician_confirmed: false;
  readonly safety: { readonly notice: string };
  /** Empty when `STOPPED`. */
  readonly recommendations: readonly {
    readonly text: string;
    readonly source_type: string;
    readonly confidence: number | null;
  }[];
  /** The audience-neutral governed words of the result; `null` when `STOPPED`. */
  readonly presentation: {
    readonly wording_set_id: string;
    readonly wording_version: number;
    readonly release_status: string;
    readonly preliminary_label: string;
    readonly confidence_notice: string;
    readonly limitations_notice: string;
    readonly reviewed_notice: string | null;
  } | null;
  readonly equipment_id: string | null;
}

/** The media of a brief: links only while released, short-lived and assignment-scoped (D2). */
export interface TechnicianBriefMediaResponse {
  readonly state: 'AVAILABLE' | 'NOT_RELEASED';
  readonly assets: readonly {
    readonly asset_id: string;
    readonly content_type: string;
    readonly read_url: string;
    readonly expires_at: string;
  }[];
}

export interface AnalysisRecordedResponse {
  /** False when the output was malformed and the case was routed to review instead (invariant 4). */
  readonly accepted: boolean;
  readonly code: 'DIAGNOSIS_ANALYSIS_REJECTED' | null;
  readonly diagnostic_case_id: string;
  readonly status: string;
  readonly version: number;
  readonly analysis_id: string | null;
  readonly review_id: string | null;
}

export interface CaseTransitionResponse {
  readonly diagnostic_case_id: string;
  readonly status: string;
  readonly version: number;
  readonly review_id: string | null;
}

export interface EstimateVersionResponse {
  readonly diagnostic_case_id: string;
  readonly estimate_id: string;
  readonly version_number: number;
  readonly finality: 'NON_FINAL';
}

export const toMediaResponse = (
  asset: DiagnosticCaseAggregate['mediaAssets'][number],
): MediaAssetResponse =>
  Object.freeze({
    asset_id: asset.id,
    content_type: asset.contentType,
    size_bytes: asset.sizeBytes,
    processing_status: asset.processingStatus,
    verified: asset.verifiedAt !== null,
  });

export const toCaseResponse = (aggregate: DiagnosticCaseAggregate): DiagnosticCaseResponse =>
  Object.freeze({
    diagnostic_case_id: aggregate.case.id,
    property_id: aggregate.case.propertyId,
    equipment_id: aggregate.case.equipmentId,
    status: aggregate.case.status,
    version: aggregate.case.version,
    created_at: aggregate.case.createdAt.toISOString(),
    intake_answer_count: aggregate.intakeAnswers.length,
    intake_answers: Object.freeze(
      aggregate.intakeAnswers.map((a) => ({ question_key: a.questionKey, answer: a.answer })),
    ),
    // the objects the media jobs derived (FIX-DIAG-006) are not the homeowner's uploads
    media: Object.freeze(
      aggregate.mediaAssets.filter((a) => a.sourceAssetId === null).map(toMediaResponse),
    ),
  });

export const toSafetyCheckResponse = (check: SafetyCheck): SafetyCheckResponse =>
  Object.freeze({
    outcome: check.outcome,
    allows_result: check.allowsResult,
    reason_codes: check.reasonCodes,
  });

export const toReviewResponse = (review: HumanReview, caseVersion: number): HumanReviewResponse =>
  Object.freeze({
    review_id: review.id,
    diagnostic_case_id: review.diagnosticCaseId,
    status: review.status,
    outcome: review.outcome,
    version: review.version,
    case_version: caseVersion,
    requested_at: review.requestedAt.toISOString(),
  });

export const toTraceEntry = (a: AIAnalysisAggregate): AITraceResponse['analyses'][number] =>
  Object.freeze({
    analysis_id: a.analysis.id,
    outcome: a.analysis.outcome,
    provider_key: a.analysis.providerKey,
    model_version_id: a.analysis.modelVersionId,
    prompt_version_id: a.analysis.promptVersionId,
    rule_version_id: a.analysis.ruleVersionId,
    property_context_version: a.analysis.propertyContextVersion,
    recorded_at: a.analysis.recordedAt.toISOString(),
  });

/**
 * A-52 (FIX-DIAG-010, plan D-7): the bookable trade of a published result, the one rule for the
 * household's result read and the booking read. The recommendations are in recorded order (a case
 * has one result); the latest one's trade, and only a person's (`HUMAN_REVIEWED`): an AI result
 * never names a bookable trade.
 */
export function resultTradeCode(recommendations: readonly Recommendation[]): string | null {
  const latest = recommendations.at(-1);
  if (latest?.sourceType !== 'HUMAN_REVIEWED') return null;
  return latest.tradeCode;
}

export const toResultEntry = (r: Recommendation): AITraceResponse['results'][number] =>
  Object.freeze({
    recommendation_id: r.id,
    recommendation_code: r.recommendationCode,
    source_type: r.sourceType,
    human_review_id: r.humanReviewId,
    trade_code: r.tradeCode,
    recorded_at: r.recordedAt.toISOString(),
  });

/** Why a case is held (amendments A-13, A-20, A-21): closed values, never free text. */
export type HoldReason =
  | 'SAFETY_CHECK_REFUSED'
  | 'NO_ACTIVE_SAFETY_POLICY'
  | 'SAFETY_POLICY_REVIEW_REQUIRED'
  | 'MEDIA_FAILED';

/** One held case a reviewer can route (amendment A-22): identifiers, the version to act on, closed reasons. */
export interface HeldCaseResponse {
  readonly diagnostic_case_id: string;
  /** The case version a reviewer sends to `RouteHeldCaseToReview`. */
  readonly version: number;
  readonly status: string;
  readonly hold_reasons: readonly HoldReason[];
  /** Verified, processed, active uploads: the floor of a written result needs at least one (A-27). */
  readonly usable_media_count: number;
  /** Uploads still arriving: a written result needs none (A-27). */
  readonly uploads_in_progress_count: number;
  /** G-HO-004-1: a safety question answered yes, or one with no readable answer. */
  readonly safety_answer_attention: SafetyAttention | null;
  readonly updated_at: string;
}

export interface HeldCasesResponse {
  readonly cases: readonly HeldCaseResponse[];
}

/** The media limits as the server states them (OD-W2-02); `null` while they are not set. */
export interface MediaLimitsResponse {
  readonly allowed_content_types: readonly string[];
  readonly max_size_bytes: number;
  readonly max_assets_per_case: number;
  readonly max_duration_seconds: number | null;
}

/** What a client needs for capture (amendment A-23); every text is the server's. */
export interface CaptureRequirementsResponse {
  readonly wording_set_id: string;
  readonly version: number;
  readonly release_status: 'NOT_FOR_RELEASE' | 'GOVERNED';
  readonly media_limits: MediaLimitsResponse | null;
  readonly consents: readonly {
    readonly consent_type: 'media_capture' | 'audio_narration';
    readonly purpose_text: string;
  }[];
  readonly people_in_frame: { readonly confirmation_key: string; readonly text: string };
  readonly declined_notice: string;
  readonly no_evidence_notice: string;
  readonly guidance: readonly { readonly key: string; readonly text: string }[];
}
