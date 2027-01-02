import {
  type CaptureWording,
  placeholderCaptureWording,
} from '../value-objects/capture-requirements.js';
import {
  type IntakeQuestionSet,
  placeholderIntakeQuestionSet,
} from '../value-objects/intake-questions.js';
import { type ResultWording, placeholderResultWording } from '../value-objects/result-wording.js';
import { type StatusWording, placeholderStatusWording } from '../value-objects/status-wording.js';
import { isCode } from '../value-objects/checks.js';
import { type SafetyGuidanceRef, isSafetyGuidanceRef } from '../value-objects/vocabulary.js';

export type { SafetyGuidanceRef };

/**
 * The governed settings of FIX-DIAG-003 (OD-DIAG-003-01, decision D-16). Both are founder-owned
 * operating values; none is invented here. `null` is the placeholder: NOT FOR RELEASE. The domain
 * reads the settings from its caller, so a governed value arrives without a code change.
 *
 * - `maxEvidenceReturns`: how many times a case may return to capture for more evidence. `null`
 *   means no return is allowed, so every `MORE_EVIDENCE_REQUIRED` goes to human review.
 * - `maxWaitSeconds`: how long a case may wait in a state before it is surfaced. Held only; the
 *   surfacing job is a later requirement (`listCasesByStatus` already serves it).
 */
export interface DiagnosisSettings {
  readonly maxEvidenceReturns: number | null;
  readonly maxWaitSeconds: number | null;
  /**
   * The safety guidance references counsel has approved (FIX-DIAG-005 D-8). A reference is an id and
   * a version, never text. Absent or empty approves nothing, so a close is refused. The placeholder
   * reference is NOT FOR RELEASE: `assertReleaseSettings` refuses a list that is empty or holds it.
   */
  readonly approvedSafetyGuidance?: readonly SafetyGuidanceRef[];
  /**
   * The recommendation codes counsel and the founder have approved for invited users (FIX-DIAG-007
   * A-29, founder round 5 additions). In a release (production) composition a reviewer's code must
   * be on this list; an absent or empty list approves nothing. The internal alpha is not gated for a
   * reviewer, but an AI worker's publish needs a listed code in EVERY environment (A-51). No
   * list is written here; the placeholder code is NOT FOR RELEASE and `assertReleaseSettings`
   * refuses a list that holds it. Templates for scope content are a named hand-off (A-30): until they
   * exist a release composition refuses all scope content.
   */
  readonly approvedRecommendationCodes?: readonly string[];
}

/** NOT FOR RELEASE: a stand-in code so tests have a list entry; it carries no meaning. */
const PLACEHOLDER_RECOMMENDATION_CODE = 'RECOMMENDATION_CODE_PLACEHOLDER_NOT_FOR_RELEASE';

/** A function, so that no other source file names the placeholder (the release-gate test). */
export function placeholderRecommendationCode(): string {
  return PLACEHOLDER_RECOMMENDATION_CODE;
}

/** True when `code` is on the settings' approved list; an absent list approves nothing. */
export function isApprovedRecommendationCode(settings: DiagnosisSettings, code: string): boolean {
  return isOnApprovedCodeList(settings.approvedRecommendationCodes ?? [], code);
}

/**
 * The one predicate behind every approved-code check: the reviewer's gate (A-29), the AI publish
 * guard (A-51) and the controlled-run harness all end here, so they cannot disagree.
 */
export function isOnApprovedCodeList(list: readonly string[], code: string): boolean {
  return list.includes(code);
}

/** NOT FOR RELEASE: a stand-in so the build and the tests have a reference; it carries no wording. */
const PLACEHOLDER_GUIDANCE_ID = 'SAFETY_GUIDANCE_PLACEHOLDER_NOT_FOR_RELEASE';

/** A function, so that no other source file names the placeholder (the release-gate test). */
export function placeholderSafetyGuidance(): SafetyGuidanceRef {
  return Object.freeze({ id: PLACEHOLDER_GUIDANCE_ID, version: 0 });
}

/** True when `ref` is in the settings' approved list; an absent list approves nothing. */
export function isApprovedSafetyGuidance(settings: DiagnosisSettings, ref: unknown): boolean {
  return (
    isSafetyGuidanceRef(ref) &&
    (settings.approvedSafetyGuidance ?? []).some(
      (a) => a.id === ref.id && a.version === ref.version,
    )
  );
}

export const GOVERNED_SETTINGS_PLACEHOLDER: DiagnosisSettings = Object.freeze({
  maxEvidenceReturns: null,
  maxWaitSeconds: null,
});

const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

/** A setting that is neither `null` nor a non-negative integer is a `TypeError` (a code defect). */
export function assertSettings(settings: DiagnosisSettings, operation: string): void {
  for (const key of ['maxEvidenceReturns', 'maxWaitSeconds'] as const) {
    const value = settings[key];
    if (value !== null && !isCount(value)) {
      throw new TypeError(`${operation}: ${key} must be null or a non-negative integer`);
    }
  }
  const codes: unknown = settings.approvedRecommendationCodes;
  if (codes !== undefined && (!Array.isArray(codes) || !codes.every(isCode))) {
    throw new TypeError(`${operation}: approvedRecommendationCodes must be a list of codes`);
  }
  const approved: unknown = settings.approvedSafetyGuidance;
  if (
    approved !== undefined &&
    (!Array.isArray(approved) || !approved.every(isSafetyGuidanceRef))
  ) {
    throw new TypeError(
      `${operation}: approvedSafetyGuidance must be a list of guidance references`,
    );
  }
}

/**
 * Release gate (review fix 8). A production composition must call this with the governed values it
 * wires in: the placeholder (`maxEvidenceReturns: null`) is NOT FOR RELEASE and is refused here, so
 * a deployment cannot silently run on it. A test scans the apps for the placeholder and for a
 * composition that builds the service without this call.
 */
export function assertReleaseSettings(settings: DiagnosisSettings): void {
  assertSettings(settings, 'assertReleaseSettings');
  if (settings.maxEvidenceReturns === null) {
    throw new Error(
      'assertReleaseSettings: maxEvidenceReturns is the OD-DIAG-003-01 placeholder and is not for release',
    );
  }
  // FIX-DIAG-005 D-8: with no counsel-approved guidance a safety case could not be concluded, and
  // the placeholder reference is not guidance
  const approved = settings.approvedSafetyGuidance ?? [];
  if (approved.length === 0 || approved.some((a) => a.id === PLACEHOLDER_GUIDANCE_ID)) {
    throw new Error(
      'assertReleaseSettings: approvedSafetyGuidance is empty or holds the placeholder reference and is not for release (OD-W2-04, counsel)',
    );
  }
  // FIX-DIAG-007 A-29 (review N4): the placeholder code is not a code counsel approved
  if ((settings.approvedRecommendationCodes ?? []).includes(PLACEHOLDER_RECOMMENDATION_CODE)) {
    throw new Error(
      'assertReleaseSettings: approvedRecommendationCodes holds the placeholder code and is not for release',
    );
  }
}

/** A return to capture is allowed only while the count is under a configured limit. */
export function evidenceReturnAllowed(returnsSoFar: number, settings: DiagnosisSettings): boolean {
  return settings.maxEvidenceReturns !== null && returnsSoFar < settings.maxEvidenceReturns;
}

/**
 * The governed media limits of OD-W2-02 (FIX-DIAG-002 decision D-11). All four are the founder's
 * (types, size, number, duration); none is invented. `null` is the placeholder, NOT FOR RELEASE:
 * with it `RequestMediaUpload` refuses every request before any write. `maxDurationSeconds` is held
 * for the processing requirement (FIX-DIAG-004) and not enforced by the command layer, which sees
 * no duration.
 */
export interface MediaLimits {
  /** Lower-case `type/subtype` values a purpose may carry. */
  readonly allowedContentTypes: readonly string[];
  /** The largest single object, and the most that all videos of one case hold together (OD-W2-02 names one value). */
  readonly maxSizeBytes: number;
  /**
   * The largest photo that may be added; absent: a photo has the general limit only. It is asked when the photo is
   * added, not when it is processed: one that was accepted before is in a case where nobody can replace it.
   */
  readonly maxPhotoSizeBytes?: number;
  readonly maxAssetsPerCase: number;
  readonly maxDurationSeconds: number | null;
}

/** The largest object of this media type (OD-W2-02). */
export const maxSizeOf = (limits: MediaLimits, contentType: string): number =>
  contentType.startsWith('image/')
    ? (limits.maxPhotoSizeBytes ?? limits.maxSizeBytes)
    : limits.maxSizeBytes;

/** Whether the case has room for one more video of this size. An upload that was asked for holds its room. */
export function hasRoomForVideo(
  limits: MediaLimits,
  /** The uploads that count: those the household sent, without the rejected ones. */
  held: readonly { readonly contentType: string; readonly sizeBytes: number }[],
  sizeBytes: number,
): boolean {
  const used = held
    .filter(({ contentType }) => contentType.startsWith('video/'))
    .reduce((total, asset) => total + asset.sizeBytes, 0);
  return used + sizeBytes <= limits.maxSizeBytes;
}

/** The governed values a composition hands the application: the settings and the media limits. */
export interface DiagnosisGovernance {
  readonly settings: DiagnosisSettings;
  readonly mediaLimits: MediaLimits | null;
  /**
   * The governed intake questions and the wording per safety outcome (FIX-HO-004, A-17). Absent
   * means the placeholder set, which is NOT FOR RELEASE (OD-W2-03, OD-W2-04).
   */
  readonly intakeQuestions?: IntakeQuestionSet;
  /**
   * The governed capture wording (FIX-HO-005, A-23): consent purposes, people in frame, guidance
   * prompts. Absent means the placeholder wording, which is NOT FOR RELEASE (OD-W2-07).
   */
  readonly captureWording?: CaptureWording;
  /**
   * The governed status wording (FIX-HO-006, A-32): the sentence for each step of the progress
   * screen. Absent means the placeholder, which is NOT FOR RELEASE (OD-W2-05, OD-W2-07).
   */
  readonly statusWording?: StatusWording;
  /**
   * The governed result wording (FIX-HO-007, A-45): the label, summary, confidence, limits, safety
   * instruction, next step and booking sentences of the result screen. Absent means the
   * placeholder, which is NOT FOR RELEASE (OD-W2-04, OD-W2-07).
   */
  readonly resultWording?: ResultWording;
}

/**
 * The placeholder governance (OD-DIAG-003-01 and OD-W2-02 open): every limit unset. A function, so
 * that no other source file names `GOVERNED_SETTINGS_PLACEHOLDER` (the release-gate test).
 */
export function placeholderGovernance(): DiagnosisGovernance {
  return Object.freeze({
    settings: Object.freeze({
      ...GOVERNED_SETTINGS_PLACEHOLDER,
      approvedSafetyGuidance: Object.freeze([placeholderSafetyGuidance()]),
    }),
    mediaLimits: null,
    intakeQuestions: placeholderIntakeQuestionSet(),
    captureWording: placeholderCaptureWording(),
    statusWording: placeholderStatusWording(),
    resultWording: placeholderResultWording(),
  });
}

/** The result wording a composition serves: the governed one, or the placeholder when none was given. */
export function resultWordingOf(governance: DiagnosisGovernance): ResultWording {
  return governance.resultWording ?? placeholderResultWording();
}

/** The status wording a composition serves: the governed one, or the placeholder when none was given. */
export function statusWordingOf(governance: DiagnosisGovernance): StatusWording {
  return governance.statusWording ?? placeholderStatusWording();
}

/** The capture wording a composition serves: the governed one, or the placeholder when none was given. */
export function captureWordingOf(governance: DiagnosisGovernance): CaptureWording {
  return governance.captureWording ?? placeholderCaptureWording();
}

/** The question set a composition serves: the governed one, or the placeholder when none was given. */
export function intakeQuestionsOf(governance: DiagnosisGovernance): IntakeQuestionSet {
  return governance.intakeQuestions ?? placeholderIntakeQuestionSet();
}

const CONTENT_TYPE_VALUE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/;

/** A malformed limit is a `TypeError` (a code defect); `null` is the placeholder. */
export function assertMediaLimits(limits: MediaLimits | null, operation: string): void {
  if (limits === null) return;
  const types: unknown = limits.allowedContentTypes;
  if (
    !Array.isArray(types) ||
    types.length === 0 ||
    !types.every((t) => typeof t === 'string' && CONTENT_TYPE_VALUE.test(t))
  ) {
    throw new TypeError(
      `${operation}: allowedContentTypes must be a non-empty list of media types`,
    );
  }
  for (const key of ['maxSizeBytes', 'maxAssetsPerCase'] as const) {
    const value = limits[key];
    if (!Number.isSafeInteger(value) || value < 1) {
      throw new TypeError(`${operation}: ${key} must be a positive integer`);
    }
  }
  if (
    limits.maxDurationSeconds !== null &&
    (!Number.isSafeInteger(limits.maxDurationSeconds) || limits.maxDurationSeconds < 1)
  ) {
    throw new TypeError(`${operation}: maxDurationSeconds must be null or a positive integer`);
  }
  const photo = limits.maxPhotoSizeBytes;
  if (
    photo !== undefined &&
    (!Number.isSafeInteger(photo) || photo < 1 || photo > limits.maxSizeBytes)
  ) {
    throw new TypeError(
      `${operation}: maxPhotoSizeBytes must be a positive integer, at most maxSizeBytes`,
    );
  }
}

/** The configured values of the media limits, as a deployable reads them (the first four together or none). */
export interface MediaLimitValues {
  /** Comma-separated lower-case `type/subtype` values. */
  readonly allowedContentTypes: string | undefined;
  readonly maxSizeBytes: number | undefined;
  readonly maxAssetsPerCase: number | undefined;
  readonly maxDurationSeconds: number | undefined;
  /** Optional, and only beside the others: a release that does not have it yet starts as before. */
  readonly maxPhotoSizeBytes?: number | undefined;
}

/**
 * The media limits from configured values (OD-W2-02, decided 2026-11-08). All four absent is the
 * `null` placeholder, so a composition without them keeps refusing; all four present are validated
 * by the same rules as `assertMediaLimits`. A partial set is refused: a limit is never guessed. A
 * refusal is a `TypeError` that names the field, never a value.
 */
export function mediaLimitsFromValues(values: MediaLimitValues): MediaLimits | null {
  const { allowedContentTypes, maxSizeBytes, maxAssetsPerCase, maxDurationSeconds } = values;
  const { maxPhotoSizeBytes } = values;
  if (
    allowedContentTypes === undefined &&
    maxSizeBytes === undefined &&
    maxAssetsPerCase === undefined &&
    maxDurationSeconds === undefined &&
    maxPhotoSizeBytes === undefined
  ) {
    return null;
  }
  if (
    allowedContentTypes === undefined ||
    maxSizeBytes === undefined ||
    maxAssetsPerCase === undefined ||
    maxDurationSeconds === undefined
  ) {
    throw new TypeError(
      'mediaLimitsFromValues: allowedContentTypes, maxSizeBytes, maxAssetsPerCase and maxDurationSeconds are set together or not at all, and maxPhotoSizeBytes only beside them',
    );
  }
  const types = allowedContentTypes.split(',').map((type) => type.trim());
  if (new Set(types).size !== types.length) {
    throw new TypeError('mediaLimitsFromValues: allowedContentTypes must not repeat a type');
  }
  const limits: MediaLimits = Object.freeze({
    allowedContentTypes: Object.freeze(types),
    maxSizeBytes,
    maxAssetsPerCase,
    maxDurationSeconds,
    ...(maxPhotoSizeBytes === undefined ? {} : { maxPhotoSizeBytes }),
  });
  assertMediaLimits(limits, 'mediaLimitsFromValues');
  return limits;
}

/** Release gate for the media limits (OD-W2-02): the `null` placeholder is refused. */
export function assertReleaseMediaLimits(limits: MediaLimits | null): void {
  assertMediaLimits(limits, 'assertReleaseMediaLimits');
  if (limits === null) {
    throw new Error(
      'assertReleaseMediaLimits: the media limits are the OD-W2-02 placeholder and are not for release',
    );
  }
}

/**
 * The governance a composition uses while only the evidence-return count is decided (OD-DIAG-003-01,
 * founder decision of 2026-11-06): the placeholder governance with `maxEvidenceReturns` set. Every
 * other value stays the placeholder, so a release composition still refuses it until the rest is
 * governed. A function in this file so no other source names the placeholder.
 */
export function governanceWithEvidenceReturns(maxEvidenceReturns: number): DiagnosisGovernance {
  const base = placeholderGovernance();
  const governed: DiagnosisGovernance = Object.freeze({
    ...base,
    settings: Object.freeze({ ...base.settings, maxEvidenceReturns }),
  });
  assertSettings(governed.settings, 'governanceWithEvidenceReturns');
  return governed;
}

/**
 * The governance a composition uses when only the media limits are decided (OD-W2-02, founder
 * decision of 2026-11-08): the placeholder governance with `mediaLimits` set. Every other value
 * stays the placeholder, so a release composition still refuses it until the rest is governed.
 */
export function governanceWithMediaLimits(limits: MediaLimits | null): DiagnosisGovernance {
  assertMediaLimits(limits, 'governanceWithMediaLimits');
  return Object.freeze({ ...placeholderGovernance(), mediaLimits: limits });
}
