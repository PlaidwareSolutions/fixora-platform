import { type ApiFailure, isOutcomeUnknown } from '@fixora/api-client';

/** The step of `/waitlist` that did not finish: one Leave, or a step of the withdrawal. */
export type WaitlistStep = 'leave' | 'withdraw-leave' | 'withdraw';

const NOT_DONE: Readonly<Record<WaitlistStep, string>> = {
  leave: 'We could not remove that waitlist entry.',
  'withdraw-leave': 'We could not remove a waitlist entry, so your consent was not changed.',
  withdraw: 'Your entries were removed, but withdrawing your consent did not finish.',
};

const NOT_CONFIRMED: Readonly<Record<WaitlistStep, string>> = {
  leave: 'We could not confirm whether that waitlist entry was removed.',
  'withdraw-leave':
    'We could not confirm whether a waitlist entry was removed, so your consent was not changed.',
  withdraw:
    'Your entries were removed, but we could not confirm whether your consent was withdrawn.',
};

/** What is said of a step that did not finish: without a clear answer it is never said to have failed. */
export const waitlistStepText = (step: WaitlistStep, failure: ApiFailure): string =>
  (isOutcomeUnknown(failure) ? NOT_CONFIRMED : NOT_DONE)[step];

/** Shown when an answer said that the person joined and the server's list does not. */
export const JOIN_NOT_CONFIRMED =
  'We could not confirm that you are on the waitlist. To join, make sure the box above is checked and try again.';
