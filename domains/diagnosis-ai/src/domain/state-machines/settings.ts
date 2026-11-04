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
