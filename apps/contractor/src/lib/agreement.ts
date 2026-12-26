import type { ContractorAgreementResponse } from '@fixora/api-client';

import { minuteText } from './dates';

/**
 * The agreement copy and the profile form rules (FIX-CON-002 D-5, D-7). Presentation only: the
 * server decides what can be accepted (it refuses every acceptance while no version is active,
 * OD-W3-01). No agreement wording, term or classification appears here or anywhere in the app: the
 * screen names a version only by the label the server gave.
 */

export type AgreementStatus = ContractorAgreementResponse['status'];

/** One entry per status of the contract (a missing key does not compile; a test pins the keys). */
export const AGREEMENT_STATUS_COPY: Readonly<
  Record<AgreementStatus, { readonly title: string; readonly body: string }>
> = Object.freeze({
  NOT_AVAILABLE: {
    title: 'The agreement is not available yet',
    body: 'There is nothing to accept at the moment. When the agreement is ready you will be able to review and accept it here.',
  },
  PENDING: {
    title: 'The agreement is ready to accept',
    body: 'Your company has not accepted the current version yet.',
  },
  ACCEPTED: {
    title: 'Agreement accepted',
    body: 'Your company has accepted the current version.',
  },
});

export const LEGAL_NAME_MAX = 200;

/** The moment of an acceptance: an event, so its day, time and zone are the viewer's own. */
export function acceptedAt(iso: string): string {
  const parsed = new Date(iso);
  return Number.isNaN(parsed.getTime()) ? 'an unknown date' : minuteText(parsed.getTime());
}

/** The text a legal name field may hold: not blank, at most 200 characters, no control character. */
export function legalNameProblem(value: string): string | undefined {
  const trimmed = value.trim();
  if (trimmed === '') return 'Enter the legal name of your company.';
  if (trimmed.length > LEGAL_NAME_MAX) {
    return `The legal name can be at most ${String(LEGAL_NAME_MAX)} characters.`;
  }
  // eslint-disable-next-line no-control-regex -- rejecting control characters is the point
  if (/[\u0000-\u001f\u007f-\u009f]/.test(trimmed)) return 'Remove the special characters.';
  return undefined;
}
