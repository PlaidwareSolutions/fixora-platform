/**
 * The wording of the Account / Privacy screen (FIX-ID-006 Part A). The consent purposes, the closure
 * and deletion explanations and every legal sentence are the founder's and counsel's (OD-W2-07,
 * brief questions 1, 2 and 8): what is written here is a DRAFT the screen ends with
 * "(Placeholder)", never released as it is (AC-11, release gate RG-19). Nothing here states a
 * period, a deadline, a right or a legal consequence: no figure is invented.
 */

export const CONSENTS_BEING_PREPARED =
  'You can give or withdraw each consent here at any time. The final wording is being prepared.';

/** The five FD-14 consent types in the order the screen lists them. */
export const CONSENT_TYPES = [
  'media_capture',
  'audio_narration',
  'ai_training_evaluation',
  'marketing',
  'waitlist',
] as const;

/**
 * The set of purposes below and its version: a consent given on this screen is recorded with both
 * (`policy_or_terms_version`), so it is known which words the person read. The version goes up
 * whenever a word of `CONSENT_COPY` or `CONSENTS_BEING_PREPARED` changes (a test holds the pair).
 */
export const CONSENT_WORDING = Object.freeze({
  wording_set_id: 'privacy-placeholder-not-for-release',
  version: 1,
});

export type ConsentTypeKey = (typeof CONSENT_TYPES)[number];

/** A name for each type and a draft purpose; the final purpose text arrives from counsel. */
export const CONSENT_COPY: Readonly<
  Record<ConsentTypeKey, { readonly name: string; readonly purpose: string }>
> = Object.freeze({
  media_capture: {
    name: 'Photos and video',
    purpose: 'Fixora may use the photos and video you add to look into the problem you describe.',
  },
  audio_narration: {
    name: 'Audio narration',
    purpose: 'You may record your voice to describe the problem, and Fixora may listen to it.',
  },
  ai_training_evaluation: {
    name: 'AI training and evaluation',
    purpose:
      'Fixora may use what you send to train and check its AI. It is not needed for a diagnosis.',
  },
  marketing: {
    name: 'Marketing messages',
    purpose: 'Fixora may send you news and offers.',
  },
  waitlist: {
    name: 'Waitlist contact',
    purpose: 'Fixora may contact you when it serves your area.',
  },
});

export const CLOSE_COPY = Object.freeze({
  heading: 'Close your account',
  /** What closing does today (ADR-0011 "Account closure"): it changes the account state and deletes nothing. */
  body: 'Closing your account counts as a request to delete it. Closing changes its state and deletes nothing yet, and you can cancel the request. If you are the only owner of a household, the member who joined first becomes its owner.',
  confirm: 'Close my account',
  closed: 'This page shows what happens with your deletion request.',
});

export const DELETION_COPY = Object.freeze({
  heading: 'Ask for your account to be deleted',
  body: 'You can ask for deletion and cancel the request until it is due. For now, Fixora records your request and deletes nothing.',
  request: 'Request deletion',
  cancel: 'Cancel the deletion request',
  requested: 'Your deletion request is recorded. You can cancel it until it is due.',
  due: 'Your deletion request is being handled. It can no longer be cancelled here.',
  completed: 'Your deletion request is complete.',
  needsClosure:
    'A deletion request goes ahead only once your account is closed. Closing is permanent.',
  closedAskAgain: 'You can ask for deletion again. Your account stays closed either way.',
  closedPending:
    'Closing your account opened a deletion request. You can cancel it until it is due; cancelling does not reopen the account.',
});

export const STEP_UP_COPY = Object.freeze({
  heading: 'Sign in again to continue',
  body: 'For your security, closing your account or asking for its deletion needs a sign-in from the last 15 minutes. Sign in again, then choose the action once more.',
});

/**
 * The data export section (FIX-ID-006 Part C; founder round 15). The file format, timing and retention
 * values are the founder's and are not restated here as promises: no period, deadline or size is
 * written on the screen (a source scan holds that). Draft wording.
 */
export const EXPORT_COPY = Object.freeze({
  heading: 'Get a copy of your data',
  body: 'You can ask for a copy of your account data and your own records. Shared household records are not included. It is prepared as one archive of JSON files and is ready to download when this page says so.',
  request: 'Request a copy',
  requestAgain: 'Request a new copy',
  preparing:
    'Your copy is being prepared. Come back to this page: the download appears here once it is complete.',
  ready: 'Your copy is ready.',
  download: 'Download my copy',
  failed:
    'Your copy could not be completed. Nothing partial is offered. You can request it again or contact support.',
  expired: 'Your earlier copy is no longer available. You can request a new one.',
  unavailable: 'Requesting a copy is not available yet.',
});

/**
 * An answer said that a change was made, and the server's state read afterwards does not say so
 * (`read`), or that state could not be read.
 */
export const changeNotConfirmed = (read: boolean): string =>
  read
    ? 'We could not confirm this change. This page shows what Fixora holds now.'
    : 'We could not confirm this change.';
