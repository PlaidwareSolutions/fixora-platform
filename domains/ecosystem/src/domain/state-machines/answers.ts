import { isRecord } from '../value-objects/checks.js';
import type { DeliveryFinalReason } from './common.js';

/**
 * Partner answers (FIX-ECO-003 decisions D-5 and D-6; Constitution section 23: "ambiguity is never
 * success"; specification section 17: "Provider/network ambiguity never becomes assumed success").
 *
 * The answer to an outbound delivery attempt is the transport's statement of FIX-ECO-006 (plan D-8,
 * `DeliveryOutcome` of `@fixora/platform-integrations`), read here by its shape only, so the domain
 * imports no platform transport. The classifiers are TOTAL: whatever they are given, they return a
 * class, and every value that is not exactly a confirmed answer is NOT confirmed.
 */

export type DeliveryAnswerClass = 'CONFIRMED' | 'NOT_DELIVERED' | 'REJECTED' | 'AMBIGUOUS';

const isSuccessStatus = (value: unknown): boolean =>
  typeof value === 'number' && Number.isInteger(value) && value >= 200 && value <= 299;

/**
 * `CONFIRMED` only for `{ kind: 'ACKNOWLEDGED', status: 2xx }`: the partner's own answer within the
 * deadline and the body cap (FIX-ECO-006 D-8). A timeout, a lost or invalid answer, an
 * `ACKNOWLEDGED` with a non-2xx or missing status, null, a pre-send refusal after an attempt (which
 * cannot happen once `SENT` is written) and any kind this list does not know are `AMBIGUOUS`: the
 * partner may have received it, so it is retried with the same delivery id, never acknowledged.
 */
export function classifyDeliveryAnswer(answer: unknown): DeliveryAnswerClass {
  if (!isRecord(answer)) return 'AMBIGUOUS';
  switch (answer.kind) {
    case 'ACKNOWLEDGED':
      return isSuccessStatus(answer.status) ? 'CONFIRMED' : 'AMBIGUOUS';
    case 'NOT_DELIVERED':
      return 'NOT_DELIVERED';
    case 'REJECTED':
      return 'REJECTED';
    default:
      return 'AMBIGUOUS';
  }
}

/**
 * The answer to an integration test (`PartnerPort.testConnection`, FIX-ECO-006): `PASSED` only for
 * an answer whose `healthy` is exactly `true`. A provider failure (the caller passes `null`), an
 * ambiguous one, `healthy: false` or any other shape is `NOT_PASSED`.
 */
export function classifyTestAnswer(answer: unknown): 'PASSED' | 'NOT_PASSED' {
  return isRecord(answer) && answer.healthy === true ? 'PASSED' : 'NOT_PASSED';
}

/**
 * The retry setting (OD-W10-09 A: an engineering setting FIX-ECO-006 names, `maxAttempts` counting
 * every attempt, the first included). No number is chosen here. A missing or malformed setting
 * means no retry (fail closed: nothing more leaves Fixora).
 */
export interface RetrySettings {
  readonly maxAttempts: number;
}

export function readRetrySettings(value: unknown): RetrySettings | undefined {
  if (!isRecord(value)) return undefined;
  const max = value.maxAttempts;
  return typeof max === 'number' && Number.isSafeInteger(max) && max >= 1
    ? Object.freeze({ maxAttempts: max })
    : undefined;
}

export type DeliveryAnswerStep =
  | { readonly operation: 'acknowledgeDelivery'; readonly answer: 'CONFIRMED' }
  | {
      readonly operation: 'scheduleDeliveryRetry';
      readonly answer: 'NOT_DELIVERED' | 'AMBIGUOUS';
      readonly retrySettings: RetrySettings;
    }
  | {
      readonly operation: 'failDelivery';
      readonly answer: Exclude<DeliveryAnswerClass, 'CONFIRMED'>;
      readonly finalReason: Extract<
        DeliveryFinalReason,
        'PARTNER_REJECTED' | 'RETRY_SETTINGS_UNCONFIGURED' | 'RETRY_BUDGET_EXHAUSTED'
      >;
    };

/**
 * The one move due for a `SENT` delivery once its attempt answered (decision D-6). A confirmed
 * answer acknowledges; a definite refusal ends it; a retryable or ambiguous answer is retried while
 * a retry setting is configured and fewer than `maxAttempts` attempts were made, else it ends. The
 * step names delivery operations only: a partner's answer never moves the integration (invariant 4,
 * OD-W10-11). `attemptsMade` counts this attempt; a value below 1 is the caller's error.
 */
export function deliveryAnswerStep(
  answer: unknown,
  attemptsMade: unknown,
  retrySettings: unknown,
): DeliveryAnswerStep {
  if (typeof attemptsMade !== 'number' || !Number.isSafeInteger(attemptsMade) || attemptsMade < 1) {
    throw new TypeError('deliveryAnswerStep: attemptsMade must be a positive integer');
  }
  const answerClass = classifyDeliveryAnswer(answer);
  if (answerClass === 'CONFIRMED') {
    return Object.freeze({ operation: 'acknowledgeDelivery', answer: answerClass });
  }
  if (answerClass === 'REJECTED') {
    return Object.freeze({
      operation: 'failDelivery',
      answer: answerClass,
      finalReason: 'PARTNER_REJECTED',
    });
  }
  const settings = readRetrySettings(retrySettings);
  if (settings === undefined) {
    return Object.freeze({
      operation: 'failDelivery',
      answer: answerClass,
      finalReason: 'RETRY_SETTINGS_UNCONFIGURED',
    });
  }
  if (attemptsMade >= settings.maxAttempts) {
    return Object.freeze({
      operation: 'failDelivery',
      answer: answerClass,
      finalReason: 'RETRY_BUDGET_EXHAUSTED',
    });
  }
  return Object.freeze({
    operation: 'scheduleDeliveryRetry',
    answer: answerClass,
    retrySettings: settings,
  });
}
