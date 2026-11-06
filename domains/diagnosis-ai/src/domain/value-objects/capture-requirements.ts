import { isRecord, isText, isToken } from './checks.js';

/**
 * The governed capture wording (FIX-HO-005; specification amendment A-23). The purpose text of the
 * two media consents, the people-in-frame statement, the capture guidance prompts and the sentence
 * shown when a homeowner declines media capture are counsel's and the founder's content (FD-14
 * statements 1 and 4, OD-W2-07). None of it is invented here: the placeholder below is NOT FOR
 * RELEASE, says so in every text, and is refused by `assertReleaseCaptureWording`. The media limits
 * are not part of this set: they stay the separate governed value (OD-W2-02).
 */
export type CaptureConsentType = 'media_capture' | 'audio_narration';
export type CaptureReleaseStatus = 'NOT_FOR_RELEASE' | 'GOVERNED';

export interface CaptureConsentText {
  readonly consent_type: CaptureConsentType;
  readonly purpose_text: string;
}

export interface CaptureGuidancePrompt {
  readonly key: string;
  readonly text: string;
}

export interface CaptureWording {
  readonly wording_set_id: string;
  readonly version: number;
  readonly release_status: CaptureReleaseStatus;
  readonly consents: readonly CaptureConsentText[];
  readonly people_in_frame: { readonly confirmation_key: string; readonly text: string };
  readonly declined_notice: string;
  /** Shown, with an explicit confirmation, before a case with no verified asset is sent (FIX-HO-005 M-4). */
  readonly no_evidence_notice: string;
  readonly guidance: readonly CaptureGuidancePrompt[];
}

const CONSENT_TYPES: readonly CaptureConsentType[] = ['media_capture', 'audio_narration'];
const PLACEHOLDER_SET_ID = 'capture-placeholder-not-for-release';

const mark = (what: string): string =>
  `PLACEHOLDER (not for release): ${what}. The real wording is supplied by counsel (OD-W2-07).`;

/** A function, so that no other source file names the placeholder (the release-gate test). */
export function placeholderCaptureWording(): CaptureWording {
  return Object.freeze({
    wording_set_id: PLACEHOLDER_SET_ID,
    version: 0,
    release_status: 'NOT_FOR_RELEASE' as const,
    consents: Object.freeze([
      Object.freeze({
        consent_type: 'media_capture' as const,
        purpose_text: mark('the purpose of the media capture consent'),
      }),
      Object.freeze({
        consent_type: 'audio_narration' as const,
        purpose_text: mark('the purpose of the audio narration consent'),
      }),
    ]),
    people_in_frame: Object.freeze({
      confirmation_key: 'people_in_frame_confirmed',
      text: mark('the people-in-frame guidance and the permission confirmation'),
    }),
    declined_notice: mark('what a homeowner who declines media capture is told'),
    no_evidence_notice: mark(
      'what a homeowner confirms before sending a case with no photos or video',
    ),
    guidance: Object.freeze(
      ['framing', 'steady_hold', 'slow_pan', 'context'].map((key) =>
        Object.freeze({ key, text: mark(`capture guidance prompt ${key}`) }),
      ),
    ),
  });
}

/** A malformed set is a `TypeError` (a code defect); the message never names a text. */
export function assertCaptureWording(
  set: unknown,
  operation: string,
): asserts set is CaptureWording {
  if (!isRecord(set)) throw new TypeError(`${operation}: the capture wording must be an object`);
  const s: Record<string, unknown> = set;
  if (!isText(s.wording_set_id, 100)) throw new TypeError(`${operation}: wording_set_id`);
  if (typeof s.version !== 'number' || !Number.isSafeInteger(s.version) || s.version < 0) {
    throw new TypeError(`${operation}: version`);
  }
  if (s.release_status !== 'NOT_FOR_RELEASE' && s.release_status !== 'GOVERNED') {
    throw new TypeError(`${operation}: release_status`);
  }
  const consents: unknown = s.consents;
  if (
    !Array.isArray(consents) ||
    consents.length !== CONSENT_TYPES.length ||
    !CONSENT_TYPES.every((type) =>
      (consents as unknown[]).some(
        (c) => isRecord(c) && c.consent_type === type && isText(c.purpose_text, 2000),
      ),
    )
  ) {
    throw new TypeError(`${operation}: consents must hold one text for each consent type`);
  }
  const people: unknown = s.people_in_frame;
  if (!isRecord(people) || !isToken(people.confirmation_key) || !isText(people.text, 2000)) {
    throw new TypeError(`${operation}: people_in_frame`);
  }
  if (!isText(s.declined_notice, 2000)) throw new TypeError(`${operation}: declined_notice`);
  if (!isText(s.no_evidence_notice, 2000)) throw new TypeError(`${operation}: no_evidence_notice`);
  const guidance: unknown = s.guidance;
  const keys = new Set<string>();
  if (
    !Array.isArray(guidance) ||
    !(guidance as unknown[]).every((g) => {
      if (!isRecord(g) || !isToken(g.key) || keys.has(g.key) || !isText(g.text, 1000)) {
        return false;
      }
      keys.add(g.key);
      return true;
    })
  ) {
    throw new TypeError(`${operation}: guidance prompts are malformed or repeated`);
  }
}

/** Release gate: a missing or not-for-release wording set is refused. */
export function assertReleaseCaptureWording(set: CaptureWording | undefined): void {
  if (set === undefined) {
    throw new Error(
      'assertReleaseCaptureWording: no governed capture wording was supplied and the placeholder is not for release (OD-W2-07)',
    );
  }
  assertCaptureWording(set, 'assertReleaseCaptureWording');
  if (set.release_status !== 'GOVERNED') {
    throw new Error(
      'assertReleaseCaptureWording: the capture wording is marked not for release (OD-W2-07)',
    );
  }
}
