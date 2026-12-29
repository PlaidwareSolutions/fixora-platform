import { definePolicy } from '@fixora/platform-policy';

/**
 * When staff may close a job because its homeowner cannot be reached (G-FUL-002-1, Q7a; ADR-0010
 * PE-17, PE-22, PE-25). Structure only: how many tries without an answer, how many minutes apart, and how
 * many hours after the first of them, are parameters of a version that is entered, approved by a second person and activated
 * per environment. **No number is decided and no version exists**; until one is active nobody can
 * close a job for this reason (fail closed). A version marked `placeholder` is a sample: where the
 * composition accepts none (Production) the policy denies it.
 *
 * A try counts when it is at least that many minutes after the last one that counted: two calls in one
 * minute are one try.
 *
 * The context holds how long after the first try each one was, one count and one flag: no person, no
 * instant, no way of contact.
 */
export const contextSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['attempt_seconds', 'hours_since_first', 'placeholder_accepted'],
  properties: {
    attempt_seconds: { type: 'array', items: { type: 'integer', minimum: 0 } },
    hours_since_first: { type: 'integer', minimum: 0, maximum: 1000000 },
    placeholder_accepted: { type: 'boolean' },
  },
};

const factsOf = (
  context: unknown,
): { attempts: readonly number[]; hours: number; placeholderAccepted: boolean } | undefined => {
  if (typeof context !== 'object' || context === null) return undefined;
  const {
    attempt_seconds: attempts,
    hours_since_first: hours,
    placeholder_accepted,
  } = context as Record<string, unknown>;
  if (!Array.isArray(attempts) || !attempts.every((at) => Number.isSafeInteger(at)))
    return undefined;
  if (!Number.isSafeInteger(hours)) return undefined;
  return {
    attempts: attempts as number[],
    hours: hours as number,
    placeholderAccepted: placeholder_accepted === true,
  };
};

/** The tries that count, oldest first: each at least `seconds` after the last one that counted. */
function triesApart(attempts: readonly number[], seconds: number): number {
  let count = 0;
  let last = Number.NEGATIVE_INFINITY;
  for (const at of attempts) {
    if (at - last < seconds) continue;
    count += 1;
    last = at;
  }
  return count;
}

export const unreachedHomeownerPolicy = definePolicy({
  name: 'fulfillment.unreached-homeowner',
  owner: 'marketplace-fulfillment',
  description:
    'How many recorded tries without an answer, how many minutes apart for each to count, and how many hours after the first of them, before staff may close a job whose homeowner cannot be reached (G-FUL-002-1, Q7a). A version marked placeholder is a sample, never a decided rule, and closes nothing in Production.',
  parameters: {
    minimumAttempts: 'integer',
    minimumMinutesBetween: 'integer',
    minimumHoursSinceFirst: 'integer',
    placeholder: 'boolean',
  },
  reasons: [
    'ATTEMPTS_ENOUGH',
    'ATTEMPTS_TOO_FEW',
    'FIRST_ATTEMPT_TOO_RECENT',
    'PLACEHOLDER_NOT_FOR_RELEASE',
    'VALUES_INVALID',
  ],
  evaluate: (context, values) => {
    const facts = factsOf(context);
    if (
      facts === undefined ||
      !Number.isSafeInteger(values.minimumAttempts) ||
      values.minimumAttempts < 1 ||
      !Number.isSafeInteger(values.minimumMinutesBetween) ||
      values.minimumMinutesBetween < 1 ||
      !Number.isSafeInteger(values.minimumHoursSinceFirst) ||
      values.minimumHoursSinceFirst < 0 ||
      typeof values.placeholder !== 'boolean'
    ) {
      return { outcome: 'deny', reasons: ['VALUES_INVALID'] };
    }
    if (values.placeholder && !facts.placeholderAccepted) {
      return { outcome: 'deny', reasons: ['PLACEHOLDER_NOT_FOR_RELEASE'] };
    }
    if (triesApart(facts.attempts, values.minimumMinutesBetween * 60) < values.minimumAttempts) {
      return { outcome: 'deny', reasons: ['ATTEMPTS_TOO_FEW'] };
    }
    if (facts.hours < values.minimumHoursSinceFirst) {
      return { outcome: 'deny', reasons: ['FIRST_ATTEMPT_TOO_RECENT'] };
    }
    return { outcome: 'allow', reasons: ['ATTEMPTS_ENOUGH'] };
  },
});

/** The policy name `CloseServiceRequestBeforeWork` evaluates. */
export const UNREACHED_HOMEOWNER_POLICY_NAME = 'fulfillment.unreached-homeowner';
