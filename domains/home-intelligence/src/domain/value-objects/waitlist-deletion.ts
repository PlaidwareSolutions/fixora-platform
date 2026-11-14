/**
 * The vocabulary of the waitlist deletion protocol of FIX-HOME-007 (ADR-0017): closed sets and
 * names, no founder or legal value. The veto window is Trust & Risk's policy data
 * (`trust-risk.deletion-veto-window`) and the timing of real erasure is OD-0011-2 (open); neither is
 * a constant of this domain.
 */
export const WAITLIST_DELETION_REASONS = Object.freeze([
  'CONSENT_WITHDRAWN',
  'ACCOUNT_DELETION',
] as const);
export type WaitlistDeletionReason = (typeof WAITLIST_DELETION_REASONS)[number];

export const WAITLIST_DELETION_STATES = Object.freeze([
  'REQUESTED',
  'CLEARED',
  'VETOED',
  'DELETED',
] as const);
export type WaitlistDeletionState = (typeof WAITLIST_DELETION_STATES)[number];

/** The consent type whose withdrawal removes the user's waitlist entries (OD-0011-3). */
export const WAITLIST_CONSENT_TYPE = 'waitlist';

/** Consumers (ADR-0012: a consumer's key is its name, when it needs an actor). */
export const ACCOUNT_DELETED_CONSUMER = 'home-intelligence.account-deleted';
export const CONSENT_WITHDRAWN_CONSUMER = 'home-intelligence.consent-withdrawn';
export const DELETION_CLEARED_CONSUMER = 'home-intelligence.deletion-cleared';
export const DELETION_VETOED_CONSUMER = 'home-intelligence.deletion-vetoed';
export const DELETION_REOPENED_CONSUMER = 'home-intelligence.deletion-reopened';
/** The system actor of the hard-delete pass (a job). */
export const HARD_DELETE_ACTOR_KEY = 'home-intelligence.hard-delete';
/** The `source_domain` of this domain's intents in a Trust & Risk decision (the event producer). */
export const HOME_SOURCE_DOMAIN = 'home-intelligence';
