/**
 * The DRAFT wording of the `voice_input` consent (FIX-ID-010 Primary Flow 1; OD-W12-06): kept with
 * its version so that counsel has a text to change, and **not for release**. No composition uses it,
 * no entry point exports it and no app shows it (`voice-input-wording.draft.test.ts`), and a
 * composition that named its version would refuse to start (`assertWordingVersion`). Counsel's text
 * replaces it with a version of its own.
 *
 * Each sentence may be shown only when it is true of the code: the plan's section 4 names what makes
 * it so. It says nothing about a speech company, so it must be rewritten before one is connected.
 */
export const WORDING_NOT_FOR_RELEASE = 'not-for-release';

export const VOICE_INPUT_WORDING_DRAFT = Object.freeze({
  version: `voice-input-${WORDING_NOT_FOR_RELEASE}-1`,
  title: 'Speak instead of typing',
  text: 'When you press the microphone and speak, your recording is sent to Fixora and turned into text for the field you are filling in. Fixora does not keep the recording. You can read and change the text before you save it. You can always type instead, and you can turn this off at any time. (Placeholder)',
});
