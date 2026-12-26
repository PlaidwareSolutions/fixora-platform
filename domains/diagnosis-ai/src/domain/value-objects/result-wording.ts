import { isRecord, isText } from './checks.js';
import { draft } from './placeholder-mark.js';

/**
 * The governed result wording (FIX-HO-007; specification amendment A-45). What the household reads
 * on the result screen is the founder's and counsel's content (OD-W2-04, OD-W2-07): the label that
 * says a result is preliminary, the sentences about how sure it is, what is not known, the standing
 * safety instruction, the next step and the booking position, and the words for a recommendation.
 * The set below is a draft (owner decision 2026-12-26): it reads as the finished product and ends the
 * safety and the limits sections with "(Placeholder)". It is NOT FOR RELEASE, claims nothing about
 * what was assessed and names no figure (but the emergency number), time or hazard; a release
 * composition refuses it (`assertReleaseResultWording`). The figures guard is deliberately not applied to this
 * set: an approved safety sentence may hold an emergency number, and the set is counsel's.
 */
export type ResultReleaseStatus = 'NOT_FOR_RELEASE' | 'GOVERNED';

export interface RecommendationText {
  readonly recommendation_code: string;
  readonly text: string;
}

export interface ResultWording {
  readonly wording_set_id: string;
  readonly version: number;
  readonly release_status: ResultReleaseStatus;
  /** "Preliminary, not a technician-confirmed scope" in the approved words. */
  readonly preliminary_label: string;
  /** Used for a recommendation code that has no governed text of its own. */
  readonly summary_notice: string;
  /** Governed words for recommendation codes; empty until the codes are approved (A-29). */
  readonly recommendation_texts: readonly RecommendationText[];
  /** How sure, in words. One sentence for every result: no threshold exists to word bands. */
  readonly confidence_notice: string;
  readonly limitations_notice: string;
  /** The standing safety instruction that travels with every result. */
  readonly safety_instruction: string;
  readonly next_step_notice: string;
  /** States that booking is not available yet (Wave 4). */
  readonly booking_notice: string;
  /** Shown when a person reviewed the result; no reviewer detail. */
  readonly reviewed_notice: string;
}

const PLACEHOLDER_SET_ID = 'result-placeholder-not-for-release';

/** A function, so that no other source file names the placeholder (the release-gate test). */
export function placeholderResultWording(): ResultWording {
  return Object.freeze({
    wording_set_id: PLACEHOLDER_SET_ID,
    version: 1,
    release_status: 'NOT_FOR_RELEASE' as const,
    preliminary_label: 'This is a preliminary result. A technician has not confirmed it.',
    summary_notice: 'We have a result for this case. Its full description is not ready yet.',
    recommendation_texts: Object.freeze([]),
    confidence_notice:
      'This result comes only from what was sent to us, so it may be incomplete or wrong.',
    limitations_notice: draft(
      'Nobody has seen the home in person for this result. Anything that was not sent to us is not part of it.',
    ),
    safety_instruction: draft(
      'If something feels unsafe, stop, leave the home and call 911 or the gas company. Fixora is not an emergency service.',
    ),
    next_step_notice: 'Read the result, and contact support if something does not look right.',
    booking_notice: 'If a visit can be booked for this result, you will see it here.',
    reviewed_notice: 'A person on our team reviewed this result.',
  });
}

const TEXT_FIELDS = [
  'preliminary_label',
  'summary_notice',
  'confidence_notice',
  'limitations_notice',
  'safety_instruction',
  'next_step_notice',
  'booking_notice',
  'reviewed_notice',
] as const;

/** A malformed set is a `TypeError` (a code defect); the message never names a text. */
export function assertResultWording(set: unknown, operation: string): asserts set is ResultWording {
  if (!isRecord(set)) throw new TypeError(`${operation}: the result wording must be an object`);
  const s: Record<string, unknown> = set;
  if (!isText(s.wording_set_id, 100)) throw new TypeError(`${operation}: wording_set_id`);
  if (typeof s.version !== 'number' || !Number.isSafeInteger(s.version) || s.version < 0) {
    throw new TypeError(`${operation}: version`);
  }
  if (s.release_status !== 'NOT_FOR_RELEASE' && s.release_status !== 'GOVERNED') {
    throw new TypeError(`${operation}: release_status`);
  }
  for (const field of TEXT_FIELDS) {
    if (!isText(s[field], 2000)) throw new TypeError(`${operation}: ${field}`);
  }
  const texts: unknown = s.recommendation_texts;
  if (
    !Array.isArray(texts) ||
    !texts.every(
      (e) => isRecord(e) && isText(e.recommendation_code, 200) && isText(e.text, 2000),
    ) ||
    new Set((texts as { recommendation_code: string }[]).map((e) => e.recommendation_code)).size !==
      texts.length
  ) {
    throw new TypeError(`${operation}: recommendation_texts`);
  }
}

/** Release gate: a missing or not-for-release wording set is refused. */
export function assertReleaseResultWording(set: ResultWording | undefined): void {
  if (set === undefined) {
    throw new Error(
      'assertReleaseResultWording: no governed result wording was supplied and the placeholder is not for release (OD-W2-04, OD-W2-07)',
    );
  }
  assertResultWording(set, 'assertReleaseResultWording');
  if (set.release_status !== 'GOVERNED') {
    throw new Error(
      'assertReleaseResultWording: the result wording is marked not for release (OD-W2-04, OD-W2-07)',
    );
  }
}

/** The governed text for a recommendation code, or the generic summary when none is approved. */
export function recommendationTextFor(set: ResultWording, code: string): string {
  return (
    set.recommendation_texts.find((e) => e.recommendation_code === code)?.text ?? set.summary_notice
  );
}

/** The `presentation` block of the result read (A-45): the governed words, and no reviewer detail. */
export function resultPresentation(set: ResultWording, sourceTypes: readonly string[]) {
  return Object.freeze({
    wording_set_id: set.wording_set_id,
    wording_version: set.version,
    release_status: set.release_status,
    preliminary_label: set.preliminary_label,
    confidence_notice: set.confidence_notice,
    limitations_notice: set.limitations_notice,
    safety_instruction: set.safety_instruction,
    next_step_notice: set.next_step_notice,
    booking_notice: set.booking_notice,
    // a person reviewed it only when a recommendation says so; the AI source never claims it
    reviewed_notice: sourceTypes.includes('HUMAN_REVIEWED') ? set.reviewed_notice : null,
  });
}
