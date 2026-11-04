/**
 * Governed placeholder wording of the waitlist consent and the privacy statements of the waitlist
 * screens (FIX-HO-002 D6, D7; FD-14 F-1: counsel reviews the wording before the beta). Everything
 * here is marked "not for release"; no value is a founder, legal or commercial decision.
 */
export const WAITLIST_CONSENT_VERSION = 'waitlist-consent-placeholder-0-not-for-release';
export const WAITLIST_CONSENT_TYPE = 'waitlist';

const PLACEHOLDER_NOTE =
  'Placeholder wording, not for release; for counsel review under FD-14 F-1.';

export const WAITLIST_COPY = Object.freeze({
  consentLabel: 'Contact me when Fixora serves my area',
  consentNote: PLACEHOLDER_NOTE,
  nothingKept: 'Without your consent we do not add you to the waitlist.',
  joinedPromise: 'We will tell you when Fixora serves your area.',
  promiseNote: PLACEHOLDER_NOTE,
  leaveExplainer:
    'Leaving the waitlist does not withdraw your consent. Withdrawing your consent removes your waitlist entries first.',
  explainerNote: PLACEHOLDER_NOTE,
});
