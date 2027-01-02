import { defineError } from '@fixora/platform-errors';

const OWNER = 'FIX-COM-002';

/**
 * The stable codes of the Commerce application layer (FIX-COM-002 plan D-19). The repository codes
 * (FIX-COM-001) and the rule codes (FIX-COM-003) stay theirs. Messages are fixed text; `details`
 * hold closed values only, never an id, an amount or a provider reference. A provider failure code
 * never reaches a client: an unclear answer becomes a reconciliation item (plan D-4).
 */

export const COMMERCE_REQUEST_INVALID = defineError({
  code: 'COMMERCE_REQUEST_INVALID',
  category: 'VALIDATION',
  status: 400,
  retryable: false,
  message: 'The request is not valid.',
  owner: OWNER,
  description:
    'details.fields names the fields that are missing, malformed or not accepted. details.problem, when present, is a stable code that says why: REASON_LOOKS_LIKE_CARD_NUMBER (a reason must not hold a payment card number; staff remove the number and send it again).',
});

export const COMMERCE_IDEMPOTENCY_MISMATCH = defineError({
  code: 'COMMERCE_IDEMPOTENCY_MISMATCH',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The operation id was already used for another command.',
  owner: OWNER,
});

export const COMMERCE_PORT_UNAVAILABLE = defineError({
  code: 'COMMERCE_PORT_UNAVAILABLE',
  category: 'INTERNAL',
  status: 503,
  retryable: true,
  message: 'A fact this command needs could not be read; nothing was changed.',
  owner: OWNER,
});

/** OD-W6-17, OD-W6-09: no payment provider is composed in this deployable. */
export const COMMERCE_PROVIDER_NOT_CONFIGURED = defineError({
  code: 'COMMERCE_PROVIDER_NOT_CONFIGURED',
  category: 'PROVIDER',
  status: 503,
  retryable: false,
  message: 'No payment provider is configured in this environment; nothing was changed.',
  owner: OWNER,
});

/** Commerce section 14 (OD-W6-05, OD-W6-06): no active policy version; nothing was changed. */
export const COMMERCE_POLICY_NOT_CONFIGURED = defineError({
  code: 'COMMERCE_POLICY_NOT_CONFIGURED',
  category: 'POLICY',
  status: 409,
  retryable: false,
  message: 'The policy this command needs has no usable version; nothing was changed.',
  owner: OWNER,
  description: 'details.policy names the policy (commerce.platform-fee or commerce.refund).',
});

/** FIX-SVC-006 hand-off: the approved price could not be established; never read as zero. */
export const COMMERCE_APPROVED_PRICE_UNAVAILABLE = defineError({
  code: 'COMMERCE_APPROVED_PRICE_UNAVAILABLE',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The work order has no approved price to use; nothing was changed.',
  owner: OWNER,
  description:
    'details.reason is WORK_ORDER_UNKNOWN, SCOPE_NOT_CONFIRMED, PRICE_NOT_RECORDED, CHANGE_PENDING or CURRENCY_MISMATCH.',
});

/** Plan D-8: the payer or the payee company of the work order could not be established. */
export const COMMERCE_PARTIES_UNAVAILABLE = defineError({
  code: 'COMMERCE_PARTIES_UNAVAILABLE',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The payer or the payee of the work order could not be established.',
  owner: OWNER,
});

/** Plan D-9 (G-COM-002-1): the payer has no recorded customer reference at the provider. */
export const COMMERCE_PAYMENT_METHOD_NOT_READY = defineError({
  code: 'COMMERCE_PAYMENT_METHOD_NOT_READY',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The payer has no payment method ready at the provider.',
  owner: OWNER,
});

export const COMMERCE_INTENT_NOT_FOUND = defineError({
  code: 'COMMERCE_INTENT_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'No provider call of this payment is recorded under that operation id.',
  owner: OWNER,
});

/** Plan D-6: the reconciliation action does not apply to the call as it is recorded now. */
export const COMMERCE_RECONCILIATION_NOT_APPLICABLE = defineError({
  code: 'COMMERCE_RECONCILIATION_NOT_APPLICABLE',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The provider call is not in a state this reconciliation action applies to.',
  owner: OWNER,
  description:
    'details.reason is RESOLVED, NOTHING_TO_CONFIRM, NOTHING_TO_SEND (SEND_AGAIN of a first hold, or of anything but an open request the provider did not take), NOT_CONFIRMABLE, EVENT_NOT_RECORDED, OPEN (the call is still unclear), INTENT_OPEN (an item whose call is still open, settled through ReconcilePayment), ANSWER_EXPECTED (an older request for a customer record or an account that Fixora holds already may still be answered; close its item later), NOT_RECOVERABLE (an item RecoverCustomerRecord or RecoverPayeeAccount does not settle), PAYOUT_STUCK (an item about the last release of a payout still RELEASE_PENDING, or about a payout request whose outcome is undecided), PAY_UNDECIDED (an item that says that the pay of a company waits for a rule of the owners, while it still waits), OTHER_REQUEST_UNDECIDED (a payout found paid while another request of it may have paid too, or a refund that Fixora never asked for while one that it did ask for is undecided), RECORDED_REFUND_FAILED (a refund that Fixora never asked for, while the list shows as failed another one that was recorded that way: that record is taken back first), AMOUNT_DIFFERS (an item that shows another captured amount than Fixora recorded, while no payout is set up), NOTHING_TO_CHECK (no such difference is left to check again) CONFIRMATION_WAITING (the last item that tells of a refund the provider shows as paid, until it is confirmed), READ_REPLACED, REPORT_DISAGREES, TOO_EARLY (a request that may still arrive), CHARGE_REPORTED (the hold said to be gone was reported as charged), FEES_DIFFER (a charge that was sent more than once with different platform fees), JOB_UNKNOWN (nobody can tell what became of the job, so not what the charge is for), SECOND_PERSON_NEEDED (a confirmation of what the provider was seen to show, or of how an alert about money ended outside Fixora), OUTSIDE_NEEDS_TWO (an alert that money may be in the wrong place, which one person cannot close), or, from SettleReconciliationItemOutside, ONE_PERSON_CLOSES, ALREADY_STATED, STATEMENT_REPLACED, FINDING_NOT_AS_SEEN (whoever confirms had another finding on the screen), STATEMENT_VOID, OWN_ACT (whoever confirms asked for that money or recorded what became of it) or NOT_YOUR_STATEMENT, or NOT_UNMATCHED (an item of a payment, or of another kind, closed through its own command).',
});

/**
 * G-COM-002-1 (plan D-10): the provider could not be reached, did not take the call, or the
 * outcome of the payment entry is unclear. Nothing was recorded that a retry would repeat: a retry
 * asks for a new entry (an unused one expires at the provider).
 */
export const COMMERCE_PAYMENT_ENTRY_UNAVAILABLE = defineError({
  code: 'COMMERCE_PAYMENT_ENTRY_UNAVAILABLE',
  category: 'PROVIDER',
  status: 503,
  retryable: true,
  message: 'The payment entry could not be prepared now; try again.',
  owner: OWNER,
});

/**
 * G-COM-002-1 (plan D-3, D-9; ADR-0019 PC-5): an earlier request to set up the payer at the
 * provider has an unclear outcome. Nothing is sent again until a person settles it.
 */
export const COMMERCE_PAYMENT_ENTRY_HELD = defineError({
  code: 'COMMERCE_PAYMENT_ENTRY_HELD',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The payment entry is waiting for a person to check an earlier request.',
  owner: OWNER,
});

/**
 * G-COM-002-7: the provider does not say, or did not say recently, that the company of the job may take
 * payments. Nothing was asked of the card provider and nothing was charged; a person at Fixora has an
 * item about the company before this is answered.
 */
export const COMMERCE_PAYEE_NOT_READY = defineError({
  code: 'COMMERCE_PAYEE_NOT_READY',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'A payment for this company cannot be taken yet. Nothing was charged.',
  owner: OWNER,
});

/** FIX-COM-002 Part 11 (G-COM-002-7): the company named is not a contractor company. */
export const COMMERCE_PAYEE_NOT_FOUND = defineError({
  code: 'COMMERCE_PAYEE_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The contractor company was not found.',
  owner: OWNER,
});

/** FIX-COM-002 Part 11: the company already has its account at the payment provider. */
export const COMMERCE_PAYEE_ALREADY_ONBOARDED = defineError({
  code: 'COMMERCE_PAYEE_ALREADY_ONBOARDED',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The contractor company already has an account at the payment provider.',
  owner: OWNER,
});

/**
 * FIX-COM-002 Part 11 (ADR-0019 PC-3): the provider did not take the onboarding request, or
 * another request for the same company is in flight. Nothing was created; ask again.
 */
export const COMMERCE_PAYEE_ONBOARDING_UNAVAILABLE = defineError({
  code: 'COMMERCE_PAYEE_ONBOARDING_UNAVAILABLE',
  category: 'PROVIDER',
  status: 503,
  retryable: true,
  message: 'The onboarding could not be started now; try again.',
  owner: OWNER,
});

/**
 * FIX-COM-002 Part 11 (ADR-0019 PC-5): an earlier onboarding request for the company has an
 * unclear outcome. Nothing is sent again until a person settles it.
 */
export const COMMERCE_PAYEE_ONBOARDING_HELD = defineError({
  code: 'COMMERCE_PAYEE_ONBOARDING_HELD',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The onboarding is waiting for a person to check an earlier request.',
  owner: OWNER,
});

/** G-COM-002-11 (a): a new setup address needs an account that Fixora has recorded. */
export const COMMERCE_PAYEE_NOT_ONBOARDED = defineError({
  code: 'COMMERCE_PAYEE_NOT_ONBOARDED',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The contractor company has no account at the payment provider yet.',
  owner: OWNER,
});

/** G-COM-002-11 (a): the provider needs nothing more from the company, so no address is given out. */
export const COMMERCE_PAYEE_SETUP_FINISHED = defineError({
  code: 'COMMERCE_PAYEE_SETUP_FINISHED',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The contractor company has finished its setup at the payment provider.',
  owner: OWNER,
});

/**
 * G-COM-002-11 (a): the provider did not answer the company's status or a new address. Nothing lasting
 * was made; ask again.
 */
export const COMMERCE_PAYEE_SETUP_ADDRESS_UNAVAILABLE = defineError({
  code: 'COMMERCE_PAYEE_SETUP_ADDRESS_UNAVAILABLE',
  category: 'PROVIDER',
  status: 503,
  retryable: true,
  message: 'No setup address was received from the payment provider; try again.',
  owner: OWNER,
});

/**
 * G-COM-002-11 (a): the provider refused the request for good, or setup is withheld in this environment.
 * Asking again does not help while nothing else has changed: the account at the provider, or the setting.
 */
export const COMMERCE_PAYEE_SETUP_ADDRESS_REFUSED = defineError({
  code: 'COMMERCE_PAYEE_SETUP_ADDRESS_REFUSED',
  category: 'PROVIDER',
  status: 503,
  retryable: false,
  message: 'No setup address can be given out for this company now; asking again will not help.',
  owner: OWNER,
});

/**
 * G-COM-002-11 (a): the company finished its setup, but the provider does not confirm that only Fixora
 * starts its payouts (OD-W6-07 A). No setup address mends that; a person changes it at the provider.
 */
export const COMMERCE_PAYEE_PAYOUTS_NOT_HELD = defineError({
  code: 'COMMERCE_PAYEE_PAYOUTS_NOT_HELD',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message:
    'The company has finished its setup, but the payment provider does not confirm that it waits for Fixora before it pays the company out.',
  owner: OWNER,
});

/**
 * FIX-CON-013 Part 2: what the company itself is told while a person at Fixora settles something about its account,
 * or a setting of the account. It names neither.
 */
export const COMMERCE_PAYEE_SETUP_BEING_PREPARED = defineError({
  code: 'COMMERCE_PAYEE_SETUP_BEING_PREPARED',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The payment setup of the company is being prepared. There is nothing to do now.',
  owner: OWNER,
});

export const COMMERCE_APPLICATION_ERRORS = Object.freeze([
  COMMERCE_PAYEE_SETUP_BEING_PREPARED,
  COMMERCE_REQUEST_INVALID,
  COMMERCE_IDEMPOTENCY_MISMATCH,
  COMMERCE_PORT_UNAVAILABLE,
  COMMERCE_PROVIDER_NOT_CONFIGURED,
  COMMERCE_POLICY_NOT_CONFIGURED,
  COMMERCE_APPROVED_PRICE_UNAVAILABLE,
  COMMERCE_PARTIES_UNAVAILABLE,
  COMMERCE_PAYMENT_METHOD_NOT_READY,
  COMMERCE_INTENT_NOT_FOUND,
  COMMERCE_RECONCILIATION_NOT_APPLICABLE,
  COMMERCE_PAYMENT_ENTRY_UNAVAILABLE,
  COMMERCE_PAYMENT_ENTRY_HELD,
  COMMERCE_PAYEE_NOT_READY,
  COMMERCE_PAYEE_NOT_FOUND,
  COMMERCE_PAYEE_ALREADY_ONBOARDED,
  COMMERCE_PAYEE_ONBOARDING_UNAVAILABLE,
  COMMERCE_PAYEE_ONBOARDING_HELD,
  COMMERCE_PAYEE_NOT_ONBOARDED,
  COMMERCE_PAYEE_SETUP_FINISHED,
  COMMERCE_PAYEE_PAYOUTS_NOT_HELD,
  COMMERCE_PAYEE_SETUP_ADDRESS_REFUSED,
  COMMERCE_PAYEE_SETUP_ADDRESS_UNAVAILABLE,
]);
