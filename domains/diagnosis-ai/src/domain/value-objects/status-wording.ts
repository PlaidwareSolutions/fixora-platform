import { isRecord, isText } from './checks.js';

/**
 * The governed status wording (FIX-HO-006; specification amendment A-32). What the household reads
 * on the progress screen for each step, the sentence for a case that waits too long and the
 * turnaround sentence are the founder's and counsel's content (OD-W2-05, OD-W2-07). None of it is
 * invented here: the placeholder below is NOT FOR RELEASE, says so in every text, claims only what
 * the step name states, and is refused by `assertReleaseStatusWording`. A turnaround is `null`
 * until the founder sets one (OD-W2-05); no time is written anywhere.
 */
export const STATUS_STEPS = Object.freeze([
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
] as const);
export type StatusStep = (typeof STATUS_STEPS)[number];
export type StatusReleaseStatus = 'NOT_FOR_RELEASE' | 'GOVERNED';

export interface StatusStepWording {
  readonly step: StatusStep;
  readonly title: string;
  readonly text: string;
}

export interface StatusWording {
  readonly wording_set_id: string;
  readonly version: number;
  readonly release_status: StatusReleaseStatus;
  /** One entry for each step, in `STATUS_STEPS` order. */
  readonly steps: readonly StatusStepWording[];
  /** Shown beside a step that has waited longer than the governed age (`maxWaitSeconds`). */
  readonly stuck_notice: string;
  /** Shown while a person has the case, only when the founder has set a turnaround (OD-W2-05). */
  readonly turnaround_notice: string | null;
}

const PLACEHOLDER_SET_ID = 'status-placeholder-not-for-release';

const mark = (what: string): string =>
  `PLACEHOLDER (not for release): ${what}. The real wording is supplied by the founder and counsel (OD-W2-05, OD-W2-07).`;

/** What each step may claim, and no more; the sentence is a stand-in, never the real wording. */
const CLAIMS: Readonly<Record<StatusStep, string>> = Object.freeze({
  NOT_SENT: 'this case has not been sent yet',
  MORE_EVIDENCE: 'more evidence was asked for on this case',
  RECEIVED: 'this case was received',
  PROCESSING: 'the files of this case are being prepared',
  ANALYSING: 'this case is being analysed',
  WAITING_FOR_PERSON: 'this case is waiting for a person to review it',
  WITH_A_PERSON: 'a person is reviewing this case',
  PREPARING_RESULT: 'a result for this case is being prepared',
  READY: 'a result for this case is ready',
  STOPPED: 'this case was stopped',
  CANCELLED: 'this case was cancelled',
});

/** A function, so that no other source file names the placeholder (the release-gate test). */
export function placeholderStatusWording(): StatusWording {
  return Object.freeze({
    wording_set_id: PLACEHOLDER_SET_ID,
    version: 0,
    release_status: 'NOT_FOR_RELEASE' as const,
    steps: Object.freeze(
      STATUS_STEPS.map((step) =>
        Object.freeze({
          step,
          title: mark(`the title of the step ${step}`),
          text: mark(CLAIMS[step]),
        }),
      ),
    ),
    stuck_notice: mark('this case has waited longer than expected and can be sent to support'),
    turnaround_notice: null,
  });
}

/** A malformed set is a `TypeError` (a code defect); the message never names a text. */
export function assertStatusWording(set: unknown, operation: string): asserts set is StatusWording {
  if (!isRecord(set)) throw new TypeError(`${operation}: the status wording must be an object`);
  const s: Record<string, unknown> = set;
  if (!isText(s.wording_set_id, 100)) throw new TypeError(`${operation}: wording_set_id`);
  if (typeof s.version !== 'number' || !Number.isSafeInteger(s.version) || s.version < 0) {
    throw new TypeError(`${operation}: version`);
  }
  if (s.release_status !== 'NOT_FOR_RELEASE' && s.release_status !== 'GOVERNED') {
    throw new TypeError(`${operation}: release_status`);
  }
  const steps: unknown = s.steps;
  if (
    !Array.isArray(steps) ||
    steps.length !== STATUS_STEPS.length ||
    !STATUS_STEPS.every((step) =>
      (steps as unknown[]).some(
        (e) => isRecord(e) && e.step === step && isText(e.title, 300) && isText(e.text, 2000),
      ),
    )
  ) {
    throw new TypeError(`${operation}: steps must hold one title and text for each step`);
  }
  if (!isText(s.stuck_notice, 2000)) throw new TypeError(`${operation}: stuck_notice`);
  if (s.turnaround_notice !== null && !isText(s.turnaround_notice, 2000)) {
    throw new TypeError(`${operation}: turnaround_notice`);
  }
}

/** Release gate: a missing or not-for-release wording set is refused. */
export function assertReleaseStatusWording(set: StatusWording | undefined): void {
  if (set === undefined) {
    throw new Error(
      'assertReleaseStatusWording: no governed status wording was supplied and the placeholder is not for release (OD-W2-05)',
    );
  }
  assertStatusWording(set, 'assertReleaseStatusWording');
  if (set.release_status !== 'GOVERNED') {
    throw new Error(
      'assertReleaseStatusWording: the status wording is marked not for release (OD-W2-05)',
    );
  }
}
