import type { CaptureRequirementsResponse, EffectiveConsentResponse } from '@fixora/api-client';

import type { MediaState } from './media-state';
import { isBusy } from './media-state';

/**
 * Which step of capture a person is on, and whether the case may be sent (FIX-HO-005 D3, D4). Pure
 * and derived from server data only, so a reload resumes where the person was: nothing about a
 * consent or a confirmation is remembered by the client. Consent comes first (AC-01), the
 * people-in-frame confirmation second (AC-03), capture last, and the send is the last action.
 */
export type CaptureStep = 'unavailable' | 'consent' | 'people' | 'capture';

type Consents = EffectiveConsentResponse['consents'];
type Requirements = Pick<CaptureRequirementsResponse, 'media_limits' | 'people_in_frame'>;

export function consentGranted(
  consents: Consents,
  type: 'media_capture' | 'audio_narration',
): boolean {
  return consents.some((row) => row.consent_type === type && row.status === 'GRANTED');
}

export function peopleConfirmed(
  answers: readonly { readonly question_key: string; readonly answer: unknown }[],
  confirmationKey: string,
): boolean {
  return answers.some((row) => row.question_key === confirmationKey && row.answer === true);
}

export function currentStep(input: {
  readonly requirements: Requirements;
  /** Whether the page may connect to storage at all (`PUBLIC_STORAGE_ORIGIN` is set). */
  readonly storageConfigured: boolean;
  readonly consents: Consents;
  readonly answers: readonly { readonly question_key: string; readonly answer: unknown }[];
}): CaptureStep {
  // no limits stated by the server (OD-W2-02): nothing can be validated, so nothing is offered
  if (input.requirements.media_limits === null) return 'unavailable';
  // limits set but no storage origin: the CSP would block every upload, so offer nothing (m-3)
  if (!input.storageConfigured) return 'unavailable';
  if (!consentGranted(input.consents, 'media_capture')) return 'consent';
  if (!peopleConfirmed(input.answers, input.requirements.people_in_frame.confirmation_key)) {
    return 'people';
  }
  return 'capture';
}

/** Whether the microphone may be asked for: only after the audio narration consent (AC-02). */
export function microphoneAllowed(consents: Consents): boolean {
  return consentGranted(consents, 'audio_narration');
}

/**
 * Whether the case may be sent now. Submit is the last step and happens once: not while an asset is
 * in flight or unfinished, not offline, not while a send is running, not after one was accepted.
 */
export function canSubmit(input: {
  readonly states: readonly MediaState[];
  readonly unfinishedOnServer: number;
  readonly online: boolean;
  readonly submitting: boolean;
  readonly submitted: boolean;
}): boolean {
  if (input.submitted || input.submitting || !input.online) return false;
  if (input.unfinishedOnServer > 0) return false;
  return !input.states.some((state) => isBusy(state) || state === 'FAILED');
}
