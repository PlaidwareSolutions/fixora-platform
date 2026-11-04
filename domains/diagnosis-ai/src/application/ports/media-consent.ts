import { isUuid } from '../../domain/value-objects/checks.js';

/**
 * The media-consent port (FIX-DIAG-002 decision D-2; ADR-0011 S2, S6, P1). What `RequestMediaUpload`
 * needs to decide, in Diagnosis & AI's own vocabulary: whether the user has granted the media
 * capture consent and the audio narration consent (FD-14 statement 1). The composition root
 * implements it over Customer & Identity's `GetEffectiveConsent` on the decision pool
 * (`apps/api/src/composition/diagnosis.ts`) and the manifest declares it under `ports`. Read at
 * decision time, never cached. A rejection, of any kind, means "unknown": the command refuses with
 * `DIAGNOSIS_CONSENT_UNAVAILABLE` and writes nothing.
 */
export const CONSENT_STATUSES = Object.freeze(['GRANTED', 'NOT_GRANTED'] as const);
export type ConsentStatus = (typeof CONSENT_STATUSES)[number];

export interface MediaConsentView {
  readonly mediaCapture: ConsentStatus;
  readonly audioNarration: ConsentStatus;
}

export interface MediaConsentPort {
  readMediaConsent(userId: string): Promise<MediaConsentView>;
}

export function isMediaConsentPort(value: unknown): value is MediaConsentPort {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { readMediaConsent?: unknown }).readMediaConsent === 'function'
  );
}

/** The consumer's fake. */
export interface StaticMediaConsent extends MediaConsentPort {
  grant(userId: string, types?: { mediaCapture?: boolean; audioNarration?: boolean }): void;
  withdraw(userId: string): void;
  /** Every later read rejects with `error`, or answers again when `undefined`. */
  fail(error: Error | undefined): void;
  readonly reads: number;
}

export function createStaticMediaConsent(): StaticMediaConsent {
  const granted = new Map<string, MediaConsentView>();
  let failure: Error | undefined;
  let reads = 0;
  return {
    get reads() {
      return reads;
    },
    readMediaConsent(userId: string): Promise<MediaConsentView> {
      reads += 1;
      if (failure !== undefined) return Promise.reject(failure);
      if (!isUuid(userId)) {
        return Promise.reject(new TypeError('readMediaConsent: userId must be a uuid'));
      }
      return Promise.resolve(
        granted.get(userId) ?? { mediaCapture: 'NOT_GRANTED', audioNarration: 'NOT_GRANTED' },
      );
    },
    grant(userId, types = {}) {
      granted.set(userId, {
        mediaCapture: types.mediaCapture === false ? 'NOT_GRANTED' : 'GRANTED',
        audioNarration: types.audioNarration === true ? 'GRANTED' : 'NOT_GRANTED',
      });
    },
    withdraw(userId) {
      granted.delete(userId);
    },
    fail(error) {
      failure = error;
    },
  };
}
