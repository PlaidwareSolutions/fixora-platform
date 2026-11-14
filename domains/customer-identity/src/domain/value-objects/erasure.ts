/**
 * The vocabulary of Identity's side of the two-phase deletion protocol (FIX-ID-006 Part B;
 * ADR-0017): names only, no founder or legal value. The veto window is Trust & Risk's policy data
 * (`trust-risk.deletion-veto-window`) and the timing of real erasure is OD-0011-2 (open).
 */

/** Consumers (ADR-0012: a consumer's key is its name when it needs an actor). */
export const DELETION_DUE_CONSUMER = 'customer-identity.deletion-due';
export const DELETION_CLEARED_CONSUMER = 'customer-identity.deletion-cleared';
export const DELETION_VETOED_CONSUMER = 'customer-identity.deletion-vetoed';
export const DELETION_REOPENED_CONSUMER = 'customer-identity.deletion-reopened';
/** The system actor of the hard-delete pass (a job). */
export const HARD_DELETE_ACTOR_KEY = 'customer-identity.hard-delete';
/** The `source_domain` of this domain's intents in a Trust & Risk decision (the event producer). */
export const IDENTITY_SOURCE_DOMAIN = 'customer-identity';
/** The closed trigger carried by the intent event: the only one Identity has. */
export const ERASURE_TRIGGER = 'ACCOUNT_DELETION';
