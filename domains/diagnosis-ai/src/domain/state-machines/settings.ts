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
  readonly maxSizeBytes: number;
  readonly maxAssetsPerCase: number;
  readonly maxDurationSeconds: number | null;
}

/** The governed values a composition hands the application: the settings and the media limits. */
export interface DiagnosisGovernance {
  readonly settings: DiagnosisSettings;
  readonly mediaLimits: MediaLimits | null;
}

/**
 * The placeholder governance (OD-DIAG-003-01 and OD-W2-02 open): every limit unset. A function, so
 * that no other source file names `GOVERNED_SETTINGS_PLACEHOLDER` (the release-gate test).
 */
export function placeholderGovernance(): DiagnosisGovernance {
  return Object.freeze({ settings: GOVERNED_SETTINGS_PLACEHOLDER, mediaLimits: null });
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
