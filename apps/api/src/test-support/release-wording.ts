import type { DiagnosisApplicationOptions } from '@fixora/domain-diagnosis-ai/application';

type Governance = NonNullable<DiagnosisApplicationOptions['governance']>;

const SET = Object.freeze({ version: 1, release_status: 'GOVERNED' as const });
const text = (what: string): string => `Test text, approved by nobody: ${what}`;

const STEPS = [
  'NOT_SENT',
  'MORE_EVIDENCE',
  'RECEIVED',
  'PROCESSING',
  'ANALYSING',
  'WAITING_FOR_PERSON',
  'WITH_A_PERSON',
  'PREPARING_RESULT',
  'READY',
  'STOPPED',
  'CANCELLED',
] as const;

/**
 * The four wording sets a release composition refuses to start without, for the tests that need one
 * (FIX-OPSW-005 AC-18). The status says GOVERNED only so that the composition starts: the texts are
 * test text, nobody approved them, and no deployable can reach this file (`not-deployed.test.ts`).
 */
export const RELEASE_WORDING_FOR_TESTS: Required<
  Pick<Governance, 'intakeQuestions' | 'captureWording' | 'statusWording' | 'resultWording'>
> = Object.freeze({
  intakeQuestions: {
    ...SET,
    question_set_id: 'test-only',
    questions: [
      {
        question_key: 'test_question',
        section: 'intake',
        prompt: text('question'),
        answer_type: 'text',
        required: false,
      },
    ],
    outcome_notices: (['allow', 'review', 'deny'] as const).map((outcome) => ({
      outcome,
      text: text(outcome),
    })),
  },
  captureWording: {
    ...SET,
    wording_set_id: 'test-only',
    consents: (['media_capture', 'audio_narration'] as const).map((consent_type) => ({
      consent_type,
      purpose_text: text(consent_type),
    })),
    people_in_frame: { confirmation_key: 'test_people', text: text('people') },
    declined_notice: text('declined'),
    no_evidence_notice: text('no evidence'),
    guidance: [],
  },
  statusWording: {
    ...SET,
    wording_set_id: 'test-only',
    steps: STEPS.map((step) => ({ step, title: text(step), text: text(step) })),
    stuck_notice: text('stuck'),
    turnaround_notice: null,
  },
  resultWording: {
    ...SET,
    wording_set_id: 'test-only',
    preliminary_label: text('preliminary'),
    summary_notice: text('summary'),
    recommendation_texts: [],
    confidence_notice: text('confidence'),
    limitations_notice: text('limitations'),
    safety_instruction: text('safety'),
    next_step_notice: text('next step'),
    booking_notice: text('booking'),
    reviewed_notice: text('reviewed'),
  },
});
