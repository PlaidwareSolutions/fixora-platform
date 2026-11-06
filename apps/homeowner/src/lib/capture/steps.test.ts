import { describe, expect, it } from 'vitest';

import {
  canSubmit,
  consentGranted,
  currentStep,
  microphoneAllowed,
  peopleConfirmed,
} from './steps';

const LIMITS = {
  allowed_content_types: ['video/webm'],
  max_size_bytes: 10,
  max_assets_per_case: 2,
  max_duration_seconds: null,
};
const KEY = 'people_in_frame_confirmed';
const requirements = (limits: typeof LIMITS | null = LIMITS) => ({
  media_limits: limits,
  people_in_frame: { confirmation_key: KEY, text: 't' },
});
const granted = (type: string) => ({
  consent_type: type,
  scope: 'homeowner_account',
  status: 'GRANTED' as const,
});
const withdrawn = (type: string) => ({
  consent_type: type,
  scope: 'homeowner_account',
  status: 'WITHDRAWN' as const,
});

describe('consent gating and the order of the steps (AC-01, AC-02, AC-03)', () => {
  it('consent comes first, then the people confirmation, then capture', () => {
    const base = { requirements: requirements(), answers: [] };
    expect(currentStep({ storageConfigured: true, ...base, consents: [] })).toBe('consent');
    expect(
      currentStep({ storageConfigured: true, ...base, consents: [granted('media_capture')] }),
    ).toBe('people');
    expect(
      currentStep({
        storageConfigured: true,
        requirements: requirements(),
        consents: [granted('media_capture')],
        answers: [{ question_key: KEY, answer: true }],
      }),
    ).toBe('capture');
  });

  it('a withdrawn consent puts the person back at the consent step, whatever else is done', () => {
    expect(
      currentStep({
        storageConfigured: true,
        requirements: requirements(),
        consents: [withdrawn('media_capture')],
        answers: [{ question_key: KEY, answer: true }],
      }),
    ).toBe('consent');
  });

  it('the audio consent alone does not open capture', () => {
    expect(
      currentStep({
        storageConfigured: true,
        requirements: requirements(),
        consents: [granted('audio_narration')],
        answers: [{ question_key: KEY, answer: true }],
      }),
    ).toBe('consent');
  });

  it('only a true answer under the key counts as the confirmation', () => {
    expect(peopleConfirmed([{ question_key: KEY, answer: false }], KEY)).toBe(false);
    expect(peopleConfirmed([{ question_key: 'other', answer: true }], KEY)).toBe(false);
    expect(peopleConfirmed([{ question_key: KEY, answer: true }], KEY)).toBe(true);
  });

  it('no limits from the server means nothing is offered', () => {
    expect(
      currentStep({
        storageConfigured: true,
        requirements: requirements(null),
        consents: [granted('media_capture')],
        answers: [{ question_key: KEY, answer: true }],
      }),
    ).toBe('unavailable');
  });

  it('limits without a storage origin offer nothing, so the person is not led to a blocked upload', () => {
    expect(
      currentStep({
        storageConfigured: false,
        requirements: requirements(),
        consents: [granted('media_capture')],
        answers: [{ question_key: KEY, answer: true }],
      }),
    ).toBe('unavailable');
  });

  it('the microphone may be asked for only after the audio narration consent (AC-02)', () => {
    expect(microphoneAllowed([granted('media_capture')])).toBe(false);
    expect(microphoneAllowed([withdrawn('audio_narration')])).toBe(false);
    expect(microphoneAllowed([granted('audio_narration')])).toBe(true);
    expect(consentGranted([], 'media_capture')).toBe(false);
  });
});

describe('canSubmit: submit is the last step and happens once', () => {
  const ready = {
    states: ['UPLOADED' as const],
    unfinishedOnServer: 0,
    online: true,
    submitting: false,
    submitted: false,
  };

  it('is allowed when everything is finished', () => {
    expect(canSubmit(ready)).toBe(true);
    expect(canSubmit({ ...ready, states: [] })).toBe(true);
  });

  it('is refused while any asset is in flight, failed, or unfinished on the server', () => {
    for (const state of [
      'SELECTED_OR_CAPTURED',
      'VALIDATING',
      'UPLOAD_AUTHORIZED',
      'UPLOADING',
      'FAILED',
    ] as const) {
      expect(canSubmit({ ...ready, states: ['UPLOADED', state] }), state).toBe(false);
    }
    expect(canSubmit({ ...ready, unfinishedOnServer: 1 })).toBe(false);
  });

  it('is refused offline, while a send runs, and after one was accepted', () => {
    expect(canSubmit({ ...ready, online: false })).toBe(false);
    expect(canSubmit({ ...ready, submitting: true })).toBe(false);
    expect(canSubmit({ ...ready, submitted: true })).toBe(false);
  });
});
