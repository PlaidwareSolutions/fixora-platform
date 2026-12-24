import { isDate, isRecord } from '../value-objects/checks.js';

/**
 * The facts a recipient move is decided on, and the two decisions (FIX-GROW-003 decisions D-7 to
 * D-10; specification section 17: "If consent/eligibility is uncertain, suppress"; invariants 2 and
 * 3; OD-W9-05). FIX-GROW-002 reads the facts in the command's transaction (consent, preference and
 * suppression live through the Customer & Identity port; the audience match through the owning
 * domains) and evaluates the policies; these rules only classify what they are given. They are
 * TOTAL: whatever they receive, they return a decision, and every value that is not exactly a known,
 * authoritative, permitting fact leads to `SUPPRESSED`, never to `ELIGIBLE` or `SEND_REQUESTED`.
 *
 * No threshold, window or count is held here (Constitution section 13 rule 5): the consent-read
 * freshness bound, the frequency decision and the attribution window are inputs, and an absent or
 * malformed input fails closed.
 */

/**
 * Where a fact came from (invariant 3; Constitution section 24: "An LLM MUST NOT independently
 * decide whom Fixora is legally or operationally allowed to contact"). Only a read of the owning
 * domain's record counts; a model output, a suggestion, a cache or anything else does not.
 */
export const AUTHORITATIVE_READ = 'OWNING_DOMAIN_READ';

/** The reasons a recipient is `SUPPRESSED`, `INELIGIBLE` or `FAILED`: closed codes (decision D-9). */
export const SUPPRESSION_REASONS = Object.freeze([
  'ELIGIBILITY_UNKNOWN',
  'ELIGIBILITY_SOURCE_NOT_AUTHORITATIVE',
  'CONSENT_UNKNOWN',
  'CONSENT_SOURCE_NOT_AUTHORITATIVE',
  'CONSENT_NOT_GRANTED',
  'PREFERENCE_OPTED_OUT',
  'SUPPRESSION_LISTED',
  'FREQUENCY_POLICY_UNDECIDED',
  'FREQUENCY_DECISION_UNKNOWN',
  'FREQUENCY_LIMIT_REACHED',
  // FIX-GROW-004 D-5: the person's account erasure is due (USER_DELETION_DUE, ADR-0017)
  'ERASURE_REQUESTED',
] as const);
export type SuppressionReason = (typeof SUPPRESSION_REASONS)[number];

export const INELIGIBILITY_REASONS = Object.freeze(['OUTSIDE_AUDIENCE'] as const);
export type IneligibilityReason = (typeof INELIGIBILITY_REASONS)[number];

export const FAILURE_REASONS = Object.freeze(['ENGAGEMENT_REFUSED', 'ENGAGEMENT_FAILED'] as const);
export type FailureReason = (typeof FAILURE_REASONS)[number];

/** The live consent, preference and suppression read of one person (FD-14 statement 1). */
export interface ContactRead {
  readonly origin: typeof AUTHORITATIVE_READ;
  readonly readAt: Date;
  readonly marketingConsent: 'GRANTED' | 'NOT_GRANTED';
  readonly preference: 'ALLOWED' | 'OPTED_OUT';
  readonly suppressed: boolean;
}

/** Whether the person matches the campaign version's audience, read from the owning domains. */
export interface AudienceRead {
  readonly origin: typeof AUTHORITATIVE_READ;
  readonly readAt: Date;
  readonly matchesAudience: boolean;
}

/** A versioned policy reference (specification section 14). */
export interface PolicyReference {
  readonly policyName: string;
  readonly policyVersion: number;
}

/** The frequency policy decision FIX-GROW-002 evaluated (OD-W9-05; outline A-7). */
export interface FrequencyDecision extends PolicyReference {
  readonly decision: 'PERMIT' | 'DENY';
}

/**
 * How old a contact read may be when a send is requested (invariant 2: "immediately before"). NOT
 * DECIDED: no source names the bound, so none is chosen; the governed value is an input and its
 * absence suppresses (decision D-8).
 */
export interface ConsentFreshness extends PolicyReference {
  readonly maxReadAgeMs: number;
}

const isPolicyReference = (value: unknown): value is PolicyReference =>
  isRecord(value) &&
  typeof value.policyName === 'string' &&
  value.policyName.trim() !== '' &&
  typeof value.policyVersion === 'number' &&
  Number.isSafeInteger(value.policyVersion) &&
  value.policyVersion >= 1;

export function readConsentFreshness(value: unknown): ConsentFreshness | undefined {
  if (!isPolicyReference(value)) return undefined;
  const max = (value as unknown as Record<string, unknown>).maxReadAgeMs;
  return typeof max === 'number' && Number.isSafeInteger(max) && max >= 0
    ? Object.freeze({
        policyName: value.policyName,
        policyVersion: value.policyVersion,
        maxReadAgeMs: max,
      })
    : undefined;
}

/** `PERMITTED`, or the suppression reason (unknown, non-authoritative, or refusing). */
export function classifyContactRead(read: unknown): 'PERMITTED' | SuppressionReason {
  if (!isRecord(read)) return 'CONSENT_UNKNOWN';
  if (read.origin !== AUTHORITATIVE_READ) {
    return typeof read.origin === 'string' ? 'CONSENT_SOURCE_NOT_AUTHORITATIVE' : 'CONSENT_UNKNOWN';
  }
  if (!isDate(read.readAt)) return 'CONSENT_UNKNOWN';
  if (read.marketingConsent !== 'GRANTED' && read.marketingConsent !== 'NOT_GRANTED') {
    return 'CONSENT_UNKNOWN';
  }
  if (read.preference !== 'ALLOWED' && read.preference !== 'OPTED_OUT') return 'CONSENT_UNKNOWN';
  if (typeof read.suppressed !== 'boolean') return 'CONSENT_UNKNOWN';
  if (read.marketingConsent !== 'GRANTED') return 'CONSENT_NOT_GRANTED';
  if (read.preference !== 'ALLOWED') return 'PREFERENCE_OPTED_OUT';
  if (read.suppressed) return 'SUPPRESSION_LISTED';
  return 'PERMITTED';
}

/** OD-W9-05 placeholder: no active frequency policy version means every recipient is suppressed. */
export function classifyFrequency(decision: unknown): 'PERMITTED' | SuppressionReason {
  if (decision === undefined || decision === null) return 'FREQUENCY_POLICY_UNDECIDED';
  if (!isPolicyReference(decision)) return 'FREQUENCY_DECISION_UNKNOWN';
  const verdict = (decision as unknown as Record<string, unknown>).decision;
  if (verdict === 'PERMIT') return 'PERMITTED';
  if (verdict === 'DENY') return 'FREQUENCY_LIMIT_REACHED';
  return 'FREQUENCY_DECISION_UNKNOWN';
}

/** The audience read: `MATCH`, `NO_MATCH`, or the suppression reason when it is uncertain. */
export function classifyAudienceRead(
  read: unknown,
):
  | 'MATCH'
  | 'NO_MATCH'
  | Extract<SuppressionReason, 'ELIGIBILITY_UNKNOWN' | 'ELIGIBILITY_SOURCE_NOT_AUTHORITATIVE'> {
  if (!isRecord(read)) return 'ELIGIBILITY_UNKNOWN';
  if (read.origin !== AUTHORITATIVE_READ) {
    return typeof read.origin === 'string'
      ? 'ELIGIBILITY_SOURCE_NOT_AUTHORITATIVE'
      : 'ELIGIBILITY_UNKNOWN';
  }
  if (!isDate(read.readAt) || typeof read.matchesAudience !== 'boolean') {
    return 'ELIGIBILITY_UNKNOWN';
  }
  return read.matchesAudience ? 'MATCH' : 'NO_MATCH';
}

export interface EvaluationFacts {
  readonly audience: unknown;
  readonly contact: unknown;
  readonly frequency: unknown;
}

export type EvaluationStep =
  | { readonly operation: 'markEligible' }
  | { readonly operation: 'markIneligible'; readonly reason: IneligibilityReason }
  | { readonly operation: 'suppressRecipient'; readonly reason: SuppressionReason };

/**
 * `EvaluateRecipient` for a `CANDIDATE` (decision D-7). An uncertain audience read suppresses; a
 * definite non-match is `INELIGIBLE`; then consent, preference and suppression, then the frequency
 * decision; only when every fact is known and permits is the recipient `ELIGIBLE`.
 */
export function evaluationStep(facts: EvaluationFacts): EvaluationStep {
  const f: Partial<EvaluationFacts> = isRecord(facts) ? facts : {};
  const audience = classifyAudienceRead(f.audience);
  if (audience === 'NO_MATCH') {
    return Object.freeze({ operation: 'markIneligible', reason: 'OUTSIDE_AUDIENCE' });
  }
  if (audience !== 'MATCH')
    return Object.freeze({ operation: 'suppressRecipient', reason: audience });
  const contact = classifyContactRead(f.contact);
  if (contact !== 'PERMITTED') {
    return Object.freeze({ operation: 'suppressRecipient', reason: contact });
  }
  const frequency = classifyFrequency(f.frequency);
  if (frequency !== 'PERMITTED') {
    return Object.freeze({ operation: 'suppressRecipient', reason: frequency });
  }
  return Object.freeze({ operation: 'markEligible' });
}

export interface SendFacts {
  readonly contact: unknown;
  readonly frequency: unknown;
  readonly consentFreshness: unknown;
}

export type SendStep =
  | { readonly operation: 'requestSend'; readonly consentCheckedAt: Date }
  | { readonly operation: 'suppressRecipient'; readonly reason: SuppressionReason }
  /** The read is older than the bound or later than `at`: read again; nothing is written. */
  | { readonly operation: 'rereadContact' }
  /** No freshness bound is decided (review m-4): nothing is sent and nothing moves. */
  | { readonly operation: 'holdSend'; readonly reason: 'CONSENT_FRESHNESS_UNDECIDED' };

/**
 * The recheck immediately before a send request (invariant 2; Constitution section 24; decision
 * D-8). `at` is the command's instant. A failed or unknown contact read suppresses; an undecided
 * freshness bound holds the send (the recipient stays `ELIGIBLE`, review m-4); a read older than the bound (or dated after `at`) is read again; a
 * refusing read or frequency decision suppresses; otherwise the send is requested with the instant
 * of the read.
 */
export function sendStep(facts: SendFacts, at: Date): SendStep {
  if (!isDate(at)) throw new TypeError('sendStep: at must be a valid Date');
  const f: Partial<SendFacts> = isRecord(facts) ? facts : {};
  const contact = classifyContactRead(f.contact);
  if (contact === 'CONSENT_UNKNOWN' || contact === 'CONSENT_SOURCE_NOT_AUTHORITATIVE') {
    return Object.freeze({ operation: 'suppressRecipient', reason: contact });
  }
  const freshness = readConsentFreshness(f.consentFreshness);
  if (freshness === undefined) {
    return Object.freeze({ operation: 'holdSend', reason: 'CONSENT_FRESHNESS_UNDECIDED' });
  }
  const readAt = (f.contact as ContactRead).readAt;
  const age = at.getTime() - readAt.getTime();
  if (age < 0 || age > freshness.maxReadAgeMs) return Object.freeze({ operation: 'rereadContact' });
  if (contact !== 'PERMITTED') {
    return Object.freeze({ operation: 'suppressRecipient', reason: contact });
  }
  const frequency = classifyFrequency(f.frequency);
  if (frequency !== 'PERMITTED') {
    return Object.freeze({ operation: 'suppressRecipient', reason: frequency });
  }
  return Object.freeze({ operation: 'requestSend', consentCheckedAt: readAt });
}

/** Engagement's answer to a send request (FIX-GROW-004 binds the event): `ACCEPTED` only exactly. */
export type SendOutcomeClass = 'ACCEPTED' | 'REFUSED' | 'FAILED' | 'AMBIGUOUS';

/**
 * Specification section 17: "Provider/network ambiguity never becomes assumed success". TOTAL:
 * anything not exactly `{ kind: 'ACCEPTED' }`, `{ kind: 'REFUSED' }` or `{ kind: 'FAILED' }` is
 * `AMBIGUOUS`, and an ambiguous answer moves nothing.
 */
export function classifySendOutcome(outcome: unknown): SendOutcomeClass {
  if (!isRecord(outcome)) return 'AMBIGUOUS';
  switch (outcome.kind) {
    case 'ACCEPTED':
    case 'REFUSED':
    case 'FAILED':
      return outcome.kind;
    default:
      return 'AMBIGUOUS';
  }
}

/** The attribution rule (OD-W9-10 A: facts only, no rule): NOT DECIDED; an input, absent until a founder names it. */
export interface AttributionPolicy extends PolicyReference {
  readonly windowMs: number;
}

export function readAttributionPolicy(value: unknown): AttributionPolicy | undefined {
  if (!isPolicyReference(value)) return undefined;
  const window = (value as unknown as Record<string, unknown>).windowMs;
  return typeof window === 'number' && Number.isSafeInteger(window) && window >= 0
    ? Object.freeze({
        policyName: value.policyName,
        policyVersion: value.policyVersion,
        windowMs: window,
      })
    : undefined;
}
