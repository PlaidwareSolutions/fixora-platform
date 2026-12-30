import { isRecord } from '@fixora/shared-types';

import { isProviderReference } from './answers.js';

/**
 * A verified payment webhook Fixora acknowledges and does not apply (FIX-COM-006 Part 2 review;
 * G-COM-006-3). A provider's verifier answers this payload, `{ acknowledged_only: <REASON> }` and
 * nothing else, for an event it proved authentic and current but that carries no fact Fixora acts
 * on yet: a payout the provider's own schedule made (no Fixora call asked for it), a refund still
 * pending (its final status arrives as its own event). The ingress then marks the receipt, answers
 * the provider with a 2xx so it stops retrying, writes no business record and changes no state, and
 * makes the event observable by its type and id only. Anything the verifier cannot read exactly is
 * still `WEBHOOK_PAYLOAD_INVALID`; this is never a way to swallow a malformed event.
 */
export const PAYMENT_WEBHOOK_ACKNOWLEDGED_ONLY = 'acknowledged_only';

const REASON = /^[A-Z][A-Z0-9_]{0,63}$/;

/** The payload of an acknowledged-only event; a reason not in `UPPER_SNAKE` form is a defect. */
export function acknowledgedOnlyPayload(reason: string): {
  readonly [PAYMENT_WEBHOOK_ACKNOWLEDGED_ONLY]: string;
} {
  if (!REASON.test(reason)) {
    throw new TypeError('acknowledgedOnlyPayload: the reason is an UPPER_SNAKE label');
  }
  return Object.freeze({ [PAYMENT_WEBHOOK_ACKNOWLEDGED_ONLY]: reason });
}

/** The reason of an acknowledged-only payload, or `null` for any other payload. */
export function acknowledgedOnlyReason(payload: unknown): string | null {
  if (!isRecord(payload)) return null;
  const keys = Object.keys(payload);
  if (keys.length !== 1 || keys[0] !== PAYMENT_WEBHOOK_ACKNOWLEDGED_ONLY) return null;
  const reason = payload[PAYMENT_WEBHOOK_ACKNOWLEDGED_ONLY];
  return typeof reason === 'string' && REASON.test(reason) ? reason : null;
}

/**
 * A verified report that something about a payee's account changed (G-COM-002-7). It carries the account
 * and nothing else: the report is only a reason to ask the provider again, so nothing it says about the
 * account crosses. The ingress marks the receipt, answers a 2xx and asks after the commit.
 */
export const PAYMENT_WEBHOOK_PAYEE_CHANGED = 'payee_changed';

export function payeeChangedPayload(payeeReference: string): {
  readonly [PAYMENT_WEBHOOK_PAYEE_CHANGED]: string;
} {
  if (!isProviderReference(payeeReference)) {
    throw new TypeError('payeeChangedPayload: the account is a provider reference');
  }
  return Object.freeze({ [PAYMENT_WEBHOOK_PAYEE_CHANGED]: payeeReference });
}

/** The account of a payee-changed payload, or `null` for any other payload. */
export function payeeChangedReference(payload: unknown): string | null {
  if (!isRecord(payload)) return null;
  const keys = Object.keys(payload);
  if (keys.length !== 1 || keys[0] !== PAYMENT_WEBHOOK_PAYEE_CHANGED) return null;
  const reference = payload[PAYMENT_WEBHOOK_PAYEE_CHANGED];
  return isProviderReference(reference) ? reference : null;
}
