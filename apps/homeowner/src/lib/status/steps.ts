import type { AnalysisStatusResponse } from '@fixora/api-client';

/**
 * The steps of the progress screen (FIX-HO-006 D7). The server derives the step from stored facts
 * (specification amendment A-32); this table says only how the screen behaves for each one: which
 * view it uses, whether it refreshes by itself and which way forward, if any, it offers. It holds
 * **no wording**: every title and sentence on the screen is the server's governed text. The table
 * is total over the generated enum (a missing step is a compile error and a failing test); a step
 * this client does not know, from a newer server, is the neutral view, never a guess.
 */
export type StatusStep = AnalysisStatusResponse['step'];

export type StepKind = 'progress' | 'action' | 'ready' | 'stop' | 'ended' | 'neutral';

export interface StepView {
  readonly kind: StepKind;
  /** The step can still change by itself, so the screen refreshes (no request stays open). */
  readonly polls: boolean;
  /** The way forward the person can take: the questions, capture, or (when ready) the result. */
  readonly action?: 'questions' | 'capture' | 'result';
}

const progress: StepView = Object.freeze({ kind: 'progress', polls: true });

export const STEP_VIEWS: Readonly<Record<StatusStep, StepView>> = Object.freeze({
  NOT_SENT: Object.freeze({ kind: 'action', polls: false, action: 'questions' }),
  MORE_EVIDENCE: Object.freeze({ kind: 'action', polls: false, action: 'capture' }),
  RECEIVED: progress,
  PROCESSING: progress,
  ANALYSING: progress,
  WAITING_FOR_PERSON: progress,
  WITH_A_PERSON: progress,
  PREPARING_RESULT: progress,
  // only `READY` leads to the result: it means the result read answers (FIX-HO-007, H-Result)
  READY: Object.freeze({ kind: 'ready', polls: false, action: 'result' }),
  STOPPED: Object.freeze({ kind: 'stop', polls: false }),
  CANCELLED: Object.freeze({ kind: 'ended', polls: false }),
});

const NEUTRAL: StepView = Object.freeze({ kind: 'neutral', polls: false });

export function viewOf(step: string): StepView {
  return Object.prototype.hasOwnProperty.call(STEP_VIEWS, step)
    ? STEP_VIEWS[step as StatusStep]
    : NEUTRAL;
}
