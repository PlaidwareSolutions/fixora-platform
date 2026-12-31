import type { TechnicianResponse } from '@fixora/api-client';

/**
 * How a technician status reads (FIX-TECH-001 D6). The status is the server's closed value
 * (the Supply onboarding machine); this module only gives it words. It decides nothing: whether
 * the technician is approved, active or blocked is what the server reported.
 *
 * `TRAINING_PENDING` and `SANDBOX_TEST` have no content described anywhere yet (OD-W3-10 is open),
 * so their copy says the step exists and nothing more.
 */
export type TechnicianStatus = TechnicianResponse['status'];

export type StatusTone = 'progress' | 'ready' | 'blocked';

export interface StatusCopy {
  readonly heading: string;
  readonly meaning: string;
  /** What the person does next; absent where `meaning` already says whom to ask. */
  readonly next?: string;
  readonly tone: StatusTone;
}

/** The onboarding path in the order the contract lists it; the terminal statuses sit outside it. */
export const ONBOARDING_PATH: readonly TechnicianStatus[] = Object.freeze([
  'INVITED',
  'PROFILE_STARTED',
  'IDENTITY_PENDING',
  'DOCUMENTS_PENDING',
  'PAYMENT_PENDING',
  'TRAINING_PENDING',
  'SANDBOX_TEST',
  'REVIEW',
  'APPROVED',
  'ACTIVE',
]);

export const STATUS_COPY: Readonly<Record<TechnicianStatus, StatusCopy>> = Object.freeze({
  INVITED: {
    heading: 'Invited',
    meaning: 'Your company added you. Your profile has not been started yet.',
    next: 'Start your technician profile.',
    tone: 'progress',
  },
  PROFILE_STARTED: {
    heading: 'Profile started',
    meaning: 'Your profile is started, but Fixora does not have it yet.',
    next: 'Press “Submit profile for review” above.',
    tone: 'progress',
  },
  IDENTITY_PENDING: {
    heading: 'Identity check pending',
    meaning: 'Fixora has not confirmed your identity yet.',
    next: 'Nothing right now. Fixora does this step.',
    tone: 'progress',
  },
  DOCUMENTS_PENDING: {
    heading: 'Documents pending',
    meaning: 'Fixora has not confirmed your documents yet.',
    next: 'Ask your company if it has sent Fixora all your credentials. You cannot send them in this app.',
    tone: 'progress',
  },
  PAYMENT_PENDING: {
    heading: 'Payment setup pending',
    meaning: 'Fixora has not confirmed your payment setup yet.',
    next: 'Nothing right now. Fixora does this step.',
    tone: 'progress',
  },
  TRAINING_PENDING: {
    heading: 'Training pending',
    meaning: 'A training step is pending. Its content is not available in this app yet.',
    next: 'Nothing in this app. Fixora confirms this step.',
    tone: 'progress',
  },
  SANDBOX_TEST: {
    heading: 'Practice test pending',
    meaning: 'A practice test step is pending. Its content is not available in this app yet.',
    next: 'Nothing in this app. Fixora confirms this step.',
    tone: 'progress',
  },
  REVIEW: {
    heading: 'In review',
    meaning: 'Fixora is reviewing your profile.',
    next: 'Nothing, unless Fixora contacts you.',
    tone: 'progress',
  },
  APPROVED: {
    heading: 'Approved',
    meaning: 'Your profile is approved. It is not active until Fixora activates it.',
    next: 'Nothing right now. Fixora does this step.',
    tone: 'ready',
  },
  ACTIVE: {
    heading: 'Active',
    meaning: 'Your profile is active.',
    next: 'Keep the times you can work up to date under Availability, and look at Job offers.',
    tone: 'ready',
  },
  REJECTED: {
    heading: 'Not approved',
    meaning:
      'Your profile was not approved, and you cannot start again at this company yet. Ask your company or Fixora support what happens next.',
    tone: 'blocked',
  },
  SUSPENDED: {
    heading: 'Suspended',
    meaning:
      'Your profile is suspended and you cannot take work. Ask your company or Fixora support why.',
    tone: 'blocked',
  },
  INACTIVE: {
    heading: 'Inactive',
    meaning:
      'Your profile is inactive, and you cannot start again at this company yet. Ask your company or Fixora support what happens next.',
    tone: 'blocked',
  },
});

const UNKNOWN: StatusCopy = Object.freeze({
  heading: 'Status not recognised',
  meaning: 'This app does not recognise the status the server reported. Contact support.',
  tone: 'blocked',
});

/** The copy for a status the server reported; an unknown future value is shown honestly, never guessed. */
export function copyFor(status: string): StatusCopy {
  return Object.prototype.hasOwnProperty.call(STATUS_COPY, status)
    ? STATUS_COPY[status as TechnicianStatus]
    : UNKNOWN;
}

/** The position of a status on the onboarding path, or -1 outside it. */
export function pathIndex(status: string): number {
  return ONBOARDING_PATH.indexOf(status as TechnicianStatus);
}

/** A step's name in the list of steps, where "(done)" or "(now)" says how it stands: never "pending (done)". */
export function stepName(step: TechnicianStatus): string {
  return copyFor(step).heading.replace(/ pending$/, '');
}
