import { isRecord, isText, isToken } from './checks.js';
import { draft } from './placeholder-mark.js';

/**
 * The governed capture wording (FIX-HO-005; specification amendment A-23). The purpose text of the
 * two media consents, the people-in-frame statement, the capture guidance prompts and the sentence
 * shown when a homeowner declines media capture are counsel's and the founder's content (FD-14
 * statements 1 and 4, OD-W2-07). The set below is a draft (owner decision 2026-12-26): it reads as
 * the finished product, ends each card with "(Placeholder)", says that the final consent wording is
 * being prepared, is NOT FOR RELEASE and is refused by `assertReleaseCaptureWording`. The media
 * limits are not part of this set: they stay the separate governed value (OD-W2-02).
 *
 * A consent is recorded with the set id and version, and the people statement under its own key: a
 * changed text gets the next version, and a changed statement a new key.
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

/** How to film, in the order shown; the last one carries the mark of the list. */
const GUIDANCE = Object.freeze({
  framing: 'Start with the whole item in the picture, then move closer to the problem.',
  steady_hold: 'Hold the camera still on each part.',
  slow_pan: 'Move slowly from one side to the other.',
  context: draft(
    'Show what is around it. Keep a safe distance, and do not open or touch anything to film it.',
  ),
});

/** A function, so that no other source file names the placeholder (the release-gate test). */
export function placeholderCaptureWording(): CaptureWording {
  return Object.freeze({
    wording_set_id: PLACEHOLDER_SET_ID,
    version: 2,
    release_status: 'NOT_FOR_RELEASE' as const,
    consents: Object.freeze([
      Object.freeze({
        consent_type: 'media_capture' as const,
        purpose_text:
          'We use your photos and video to look into this problem and prepare your result. A person and automated analysis may look at them.',
      }),
      Object.freeze({
        consent_type: 'audio_narration' as const,
        purpose_text: draft(
          'We use your recording to write down what you say, so that it can be read with your photos and video. The final wording of both choices is being prepared.',
        ),
      }),
    ]),
    people_in_frame: Object.freeze({
      confirmation_key: 'people_in_frame_agreed',
      text: draft(
        'I will film the problem and not people. If somebody can be seen or heard, I have asked them and they agree.',
      ),
    }),
    declined_notice: draft(
      'Your case has not been sent, and it cannot be sent from here without this choice. No photos or video will be taken. You can change your choice below.',
    ),
    no_evidence_notice: draft(
      'You are sending this case with no photos or video. There is less for us to look at, and we may ask you for more.',
    ),
    guidance: Object.freeze(
      Object.entries(GUIDANCE).map(([key, text]) => Object.freeze({ key, text })),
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
