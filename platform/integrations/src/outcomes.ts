import type { OutboundDeliverySettings } from './settings.js';
import type { DestinationRefusal } from './transport/guard.js';

/**
 * What one outbound delivery attempt came to (FIX-ECO-006 plan D-8): the transport's statement, which
 * FIX-ECO-003's `WebhookDelivery` machine binds to through `deliveryStateAfter`. Every outcome is a
 * static code; none carries a URL, an address, a header, a body or a secret.
 */
export type DeliveryOutcome =
  /** A 2xx answer within the deadline and the cap: the only outcome that is delivered. */
  | { readonly kind: 'ACKNOWLEDGED'; readonly status: number }
  /**
   * Nothing was sent and no attempt is counted: the guard refused the destination, the caller stated
   * the integration or endpoint is not deliverable, or the signing secret is not available.
   */
  | {
      readonly kind: 'REFUSED_BEFORE_SEND';
      readonly reason: 'DESTINATION_REFUSED' | 'NOT_DELIVERABLE' | 'SECRET_UNAVAILABLE';
      readonly refusal?: DestinationRefusal;
    }
  /** Not delivered, and retrying may help: a failed or empty lookup or connect (`CONNECT_FAILED`), 408, 429 or 5xx. */
  | {
      readonly kind: 'NOT_DELIVERED';
      readonly reason: 'CONNECT_FAILED' | 'RETRYABLE_STATUS';
      readonly status?: number;
    }
  /** A definite refusal by the partner: another 4xx, or a redirect (never followed). */
  | { readonly kind: 'REJECTED'; readonly reason: 'STATUS' | 'REDIRECT'; readonly status: number }
  /** The partner may have received it: never delivered, never acknowledged (Constitution section 23). */
  | { readonly kind: 'AMBIGUOUS'; readonly reason: 'TIMEOUT' | 'LOST_ANSWER' | 'INVALID_ANSWER' };

export type DeliveryOutcomeKind = DeliveryOutcome['kind'];

/** The `WebhookDelivery` states of Ecosystem specification section 5. */
export type WebhookDeliveryState =
  'PENDING' | 'SENT' | 'ACKNOWLEDGED' | 'RETRYING' | 'FAILED_FINAL';

/** True when the attempt counts towards `maxAttempts` (anything but a pre-send refusal). */
export function countsAsAttempt(outcome: DeliveryOutcome): boolean {
  return outcome.kind !== 'REFUSED_BEFORE_SEND';
}

/** True only for `ACKNOWLEDGED`. */
export function isDelivered(outcome: DeliveryOutcome): boolean {
  return outcome.kind === 'ACKNOWLEDGED';
}

/**
 * The state a delivery moves to after an attempt (amendment A-2): a pre-send refusal ends it
 * `FAILED_FINAL` without passing through `SENT`; a 2xx is `ACKNOWLEDGED`; a retryable or ambiguous
 * outcome is `RETRYING` while attempts remain (counting this one) and `FAILED_FINAL` after the last;
 * a definite refusal is `FAILED_FINAL`.
 */
export function deliveryStateAfter(
  outcome: DeliveryOutcome,
  attemptsMade: number,
  settings: Pick<OutboundDeliverySettings, 'maxAttempts'>,
): Exclude<WebhookDeliveryState, 'PENDING' | 'SENT'> {
  switch (outcome.kind) {
    case 'ACKNOWLEDGED':
      return 'ACKNOWLEDGED';
    case 'REFUSED_BEFORE_SEND':
    case 'REJECTED':
      return 'FAILED_FINAL';
    case 'NOT_DELIVERED':
    case 'AMBIGUOUS':
      return attemptsMade < settings.maxAttempts ? 'RETRYING' : 'FAILED_FINAL';
  }
}

/** Classifies a partner's HTTP status (D-8). */
export function outcomeOfStatus(status: number, bodyExceeded: boolean): DeliveryOutcome {
  if (status >= 200 && status < 300) {
    return bodyExceeded
      ? Object.freeze({ kind: 'AMBIGUOUS', reason: 'INVALID_ANSWER' })
      : Object.freeze({ kind: 'ACKNOWLEDGED', status });
  }
  if (status >= 300 && status < 400)
    return Object.freeze({ kind: 'REJECTED', reason: 'REDIRECT', status });
  if (status === 408 || status === 429 || (status >= 500 && status < 600)) {
    return Object.freeze({ kind: 'NOT_DELIVERED', reason: 'RETRYABLE_STATUS', status });
  }
  if (status >= 400 && status < 500)
    return Object.freeze({ kind: 'REJECTED', reason: 'STATUS', status });
  return Object.freeze({ kind: 'AMBIGUOUS', reason: 'INVALID_ANSWER' });
}
