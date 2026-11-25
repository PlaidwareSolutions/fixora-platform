'use client';

import { type ClientState, classifyFailure, createCorrelation } from '@fixora/api-client';
import Link from 'next/link';
import { type ReactNode, type Ref, useCallback, useEffect, useRef, useState } from 'react';

import { useServices } from '../lib/app-context';
import { type BriefAnswer, isRequestId, loadBrief } from '../lib/brief';
import {
  type AcceptBody,
  type FindingBody,
  type FindingIntent,
  type FindingIntentStore,
  deviceFindingIntentStore,
} from '../lib/finding-intents';
import {
  type AcceptSettled,
  type FindingSettled,
  type FindingView,
  type FindingsView,
  correctedIds,
  findWorkOrder,
  isRefusal,
  loadFindings,
  resolvesAccept,
  resolvesFinding,
  sendAccept,
  sendFinding,
  settleAccept,
  settleFinding,
} from '../lib/findings';
import { ROUTES, briefPath } from '../lib/routes';
import { whenUtc } from '../lib/time';
import { isExpiredAnswer, useLoad } from '../lib/use-load';
import { StateView } from './state-view';

/**
 * The findings screen (FIX-TECH-007). Two regions that never mix (invariant 1): "Your findings", the
 * technician's own records as the server holds them, with the one write that records a finding, and
 * "AI hypothesis: not a finding", the preliminary result of the diagnostic brief, read in component
 * memory only and never stored (specification amendment of 2026-11-15). The form is offered exactly
 * when the server says a finding may be recorded (`can_record_finding`) and "Correct" exactly on the
 * findings it lists as correctable; every answer is the server's, and the text being written is kept
 * on every refusal and every unknown outcome.
 */

/** The text being written and the finding it corrects, if any. In memory only (D-7). */
export interface Draft {
  readonly text: string;
  readonly correcting: string | null;
}
const EMPTY_DRAFT: Draft = Object.freeze({ text: '', correcting: null });

/** The screen's whole state: a function of what the server said, plus what is in flight. */
export type Screen =
  | { readonly phase: 'loading' }
  | { readonly phase: 'error'; readonly state: ClientState; readonly reference: string }
  /** The person's own lists name no work order of this job (one answer for every reason). */
  | { readonly phase: 'absent' }
  /** The findings read was refused (403 or 404: one answer, no reason claimed). */
  | { readonly phase: 'refused' }
  /** The server answered with a body this app cannot show safely. */
  | { readonly phase: 'unreadable' }
  | { readonly phase: 'ready'; readonly view: FindingsView };

/** What happened to the last save, shown above the findings. */
/** Every answer the screen can settle on: a finding save or an accept (the lead ruling on G-TECH-007-1). */
export type Settled = FindingSettled | AcceptSettled;

export type Outcome =
  | { readonly kind: 'sending'; readonly action?: 'record' | 'accept' }
  /** A stored send whose answer is not known (or that Fixora said it could not take). */
  | {
      readonly kind: 'pending';
      readonly intent: FindingIntent;
      /** Fixora answered that it could not take it now: a definite "not saved". */
      readonly notTaken?: boolean;
      /** Found on load: it does not take focus. */
      readonly initial?: boolean;
    }
  | { readonly kind: 'settled'; readonly settled: Settled };

export interface FindingsHandlers {
  readonly edit: (draft: Draft) => void;
  readonly save: () => void;
  /** Accept the work order (which begins the review), offered only on the server's `can_accept_work_order`. */
  readonly accept: () => void;
  readonly check: () => void;
  readonly forget: () => void;
  readonly reload: () => void;
}

const VISUALLY_HIDDEN = {
  position: 'absolute',
  width: 1,
  height: 1,
  overflow: 'hidden',
  clip: 'rect(0 0 0 0)',
  whiteSpace: 'nowrap',
} as const;

const BACK = (
  <p>
    <Link href={ROUTES.jobs} data-testid="back-to-jobs">
      Back to My jobs
    </Link>
  </p>
);

export const SETTLED_TITLES: Readonly<Record<Settled['kind'], string>> = Object.freeze({
  accept_started: 'Job accepted and your review started. Fixora confirmed it.',
  accept_forbidden: 'Fixora did not let you accept this job',
  accept_changed: 'The job changed before it could be accepted',
  accept_invalid: 'Fixora did not accept this request',
  accept_not_delivered: 'Fixora could not take your request right now',
  accept_unconfirmed: 'We could not confirm whether the job was accepted',
  accept_failed: 'Your request could not be sent',
  saved: 'Finding saved. Fixora confirmed it.',
  forbidden: 'Fixora did not let you record this finding',
  not_now: 'Findings cannot be recorded on this job right now',
  correction_stale: 'The finding you were correcting has already been corrected',
  changed: 'The job changed before your finding was saved',
  invalid: 'Fixora did not accept this finding as written',
  not_delivered: 'Fixora could not take your finding right now',
  unconfirmed: 'We could not confirm whether your finding was saved',
  failed: 'Your finding could not be sent',
});

const SETTLED_BODIES: Readonly<Record<Settled['kind'], string>> = Object.freeze({
  accept_started: 'You can now record your findings on this job.',
  accept_forbidden:
    'The job was not accepted. Fixora does not say why here. If you think this is wrong, contact your company or Fixora.',
  accept_changed: 'The job was not accepted. It is shown again as Fixora holds it now.',
  accept_invalid: 'The job was not accepted.',
  accept_not_delivered: 'The job was not accepted. Try again in a moment.',
  accept_unconfirmed:
    'It may or may not have been accepted. Checking with Fixora sends the same request again and cannot accept it twice.',
  accept_failed: 'The job was not accepted as far as this app knows.',
  saved: 'It is listed under Your findings as Fixora holds it.',
  forbidden:
    'Nothing was saved. Fixora does not say why here. If you think this is wrong, contact your company or Fixora.',
  not_now: 'Nothing was saved. Your text is kept below so you do not lose it.',
  correction_stale:
    'Nothing was saved. The findings are shown again as Fixora holds them; your text is kept below.',
  changed:
    'Nothing was saved. The findings are shown again as Fixora holds them; your text is kept below. Save it again when you are ready.',
  invalid: 'Nothing was saved. Your text is kept below.',
  not_delivered: 'It was not saved. Try again in a moment; your text is kept.',
  unconfirmed:
    'It may or may not have been saved. Checking with Fixora sends the same finding again and cannot record it twice.',
  failed: 'Your text is kept below.',
});

/** What the persistent live region says; empty while nothing has changed yet. */
export function announcementOf(outcome: Outcome | undefined): string {
  if (outcome === undefined) return '';
  if (outcome.kind === 'sending') {
    return outcome.action === 'accept'
      ? 'Accepting the job. It is not accepted yet.'
      : 'Saving your finding. It is not saved yet.';
  }
  if (outcome.kind === 'pending') {
    if (outcome.initial === true) return '';
    const accept = outcome.intent.action === 'accept';
    if (outcome.notTaken === true) {
      return accept
        ? 'Fixora could not take your request right now. The job was not accepted.'
        : 'Fixora could not take your finding right now. It was not saved.';
    }
    return accept
      ? 'We could not confirm whether the job was accepted. It may or may not have been accepted.'
      : 'We could not confirm whether your finding was saved. It may or may not have been saved.';
  }
  return SETTLED_TITLES[outcome.settled.kind];
}

function Result({
  kind,
  title,
  children,
  focusRef,
}: {
  readonly kind: string;
  readonly title: string;
  readonly children: ReactNode;
  readonly focusRef?: Ref<HTMLElement> | undefined;
}) {
  return (
    <section
      className="profile"
      data-finding-state={kind}
      data-testid="finding-result"
      aria-labelledby="finding-result-heading"
      tabIndex={-1}
      ref={focusRef}
    >
      <h2 id="finding-result-heading">{title}</h2>
      {children}
    </section>
  );
}

function OutcomeView({
  outcome,
  handlers,
  focusRef,
}: {
  readonly outcome: Outcome;
  readonly handlers: FindingsHandlers;
  readonly focusRef?: Ref<HTMLElement> | undefined;
}) {
  if (outcome.kind === 'sending') {
    return outcome.action === 'accept' ? (
      <Result kind="accept_sending" title="Accepting the job" focusRef={focusRef}>
        <p>It is not accepted yet.</p>
      </Result>
    ) : (
      <Result kind="sending" title="Saving your finding" focusRef={focusRef}>
        <p>It is not saved yet.</p>
      </Result>
    );
  }
  if (outcome.kind === 'pending') {
    const notTaken = outcome.notTaken === true;
    const { intent } = outcome;
    const kind: Settled['kind'] =
      intent.action === 'accept'
        ? notTaken
          ? 'accept_not_delivered'
          : 'accept_unconfirmed'
        : notTaken
          ? 'not_delivered'
          : 'unconfirmed';
    return (
      <Result kind={kind} title={SETTLED_TITLES[kind]} focusRef={focusRef}>
        <p>{SETTLED_BODIES[kind]}</p>
        {intent.action === 'accept' ? (
          <p data-testid="accept-sent">You asked to accept this job and start your review.</p>
        ) : (
          <>
            <p>You sent:</p>
            <blockquote data-testid="finding-sent-text">
              {(intent.body as FindingBody).description}
            </blockquote>
          </>
        )}
        <p>
          <button type="button" onClick={handlers.check} data-testid="finding-check">
            {notTaken ? 'Try again' : 'Check with Fixora'}
          </button>{' '}
          <button type="button" onClick={handlers.forget} data-testid="finding-forget">
            Forget it on this device
          </button>
        </p>
        <p className="notice">
          Forgetting it removes it from this device only. If Fixora already took it, it stays done.
        </p>
      </Result>
    );
  }
  const { settled } = outcome;
  return (
    <Result kind={settled.kind} title={SETTLED_TITLES[settled.kind]} focusRef={focusRef}>
      <p>{SETTLED_BODIES[settled.kind]}</p>
      {settled.kind === 'failed' || settled.kind === 'accept_failed' ? (
        <p>
          Support reference: <code data-testid="support-reference">{settled.reference}</code>
        </p>
      ) : null}
    </Result>
  );
}

function FindingItem({
  finding,
  corrected,
  correctable,
  onCorrect,
}: {
  readonly finding: FindingView;
  readonly corrected: boolean;
  readonly correctable: boolean;
  readonly onCorrect: () => void;
}) {
  return (
    <li data-testid="finding" data-corrected={corrected ? 'yes' : 'no'}>
      <p className="finding-text" data-testid="finding-text">
        {finding.text}
      </p>
      <p className="notice">
        Observed <time dateTime={finding.observedAt}>{whenUtc(finding.observedAt)}</time>; recorded{' '}
        <time dateTime={finding.recordedAt}>{whenUtc(finding.recordedAt)}</time>
      </p>
      {finding.corrects === null ? null : (
        <p className="notice" data-testid="finding-corrects">
          This corrects an earlier finding.
        </p>
      )}
      {corrected ? (
        <p data-testid="finding-corrected">
          <strong>Corrected by a later finding.</strong>
        </p>
      ) : null}
      {correctable ? (
        <p>
          <button type="button" onClick={onCorrect} data-testid="correct-finding">
            Correct this finding
          </button>
        </p>
      ) : null}
    </li>
  );
}

function FindingForm({
  draft,
  view,
  handlers,
  problem,
  inputRef,
}: {
  readonly draft: Draft;
  readonly view: FindingsView;
  readonly handlers: FindingsHandlers;
  readonly problem: boolean;
  readonly inputRef: Ref<HTMLTextAreaElement>;
}) {
  const correcting =
    draft.correcting === null ? undefined : view.findings.find((f) => f.id === draft.correcting);
  return (
    <form
      data-testid="finding-form"
      aria-labelledby="finding-form-heading"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        handlers.save();
      }}
    >
      <h3 id="finding-form-heading">
        {correcting === undefined ? 'Record a finding' : 'Correct a finding'}
      </h3>
      {correcting === undefined ? null : (
        <p data-testid="finding-correcting">
          You are correcting your finding observed {whenUtc(correcting.observedAt)}. The earlier one
          stays in the history, marked as corrected.{' '}
          <button
            type="button"
            onClick={() => {
              handlers.edit({ text: draft.text, correcting: null });
            }}
            data-testid="finding-correct-cancel"
          >
            Record a new finding instead
          </button>
        </p>
      )}
      <label htmlFor="finding-input">What you found</label>
      <p id="finding-input-help" className="notice">
        Your own observation on site. It is recorded as observed at the time you save it. Text that
        is not saved is lost if you leave this page.
      </p>
      <textarea
        id="finding-input"
        data-testid="finding-input"
        rows={6}
        value={draft.text}
        aria-describedby={problem ? 'finding-input-help finding-problem' : 'finding-input-help'}
        aria-invalid={problem ? true : undefined}
        ref={inputRef}
        onChange={(event) => {
          handlers.edit({ text: event.target.value, correcting: draft.correcting });
        }}
      />
      {problem ? (
        <p id="finding-problem" className="notice" data-testid="finding-problem">
          Write what you found before saving.
        </p>
      ) : null}
      <p>
        <button type="submit" data-testid="save-finding">
          {correcting === undefined ? 'Save finding' : 'Save the correction'}
        </button>
      </p>
    </form>
  );
}

/** The technician's own findings and the form, from the server's read. */
export function FindingsRegion({
  view,
  draft,
  outcome,
  handlers,
  problem = false,
  inputRef,
}: {
  readonly view: FindingsView;
  readonly draft: Draft;
  readonly outcome: Outcome | undefined;
  readonly handlers: FindingsHandlers;
  readonly problem?: boolean;
  readonly inputRef?: Ref<HTMLTextAreaElement>;
}) {
  const corrected = correctedIds(view.findings);
  const busy = outcome?.kind === 'sending' || outcome?.kind === 'pending';
  return (
    <section className="profile" aria-labelledby="findings-heading" data-testid="findings">
      <h2 id="findings-heading">Your findings</h2>
      {view.findings.length === 0 ? (
        <p data-testid="findings-empty">You have not recorded a finding on this job yet.</p>
      ) : (
        <ul className="plain" data-testid="findings-list">
          {view.findings.map((finding) => (
            <FindingItem
              key={finding.id}
              finding={finding}
              corrected={corrected.has(finding.id)}
              correctable={!busy && view.correctable.includes(finding.id)}
              onCorrect={() => {
                handlers.edit({ text: finding.text, correcting: finding.id });
              }}
            />
          ))}
        </ul>
      )}
      {busy ? null : view.canRecord ? (
        <FindingForm
          draft={draft}
          view={view}
          handlers={handlers}
          problem={problem}
          inputRef={inputRef ?? null}
        />
      ) : view.canAccept ? (
        <>
          <section aria-labelledby="accept-heading" data-testid="accept-offer">
            <h3 id="accept-heading">Accept this job to record findings</h3>
            <p>
              Accepting tells Fixora you take on this job and starts your review of it. You can
              record your findings after that.
            </p>
            <p>
              <button type="button" onClick={handlers.accept} data-testid="accept-work-order">
                Accept this job and start your review
              </button>
            </p>
          </section>
          <UnsavedText draft={draft} />
        </>
      ) : (
        <>
          <p data-testid="findings-closed">
            Findings cannot be recorded on this job right now. Fixora decides when they can be.
          </p>
          <UnsavedText draft={draft} />
        </>
      )}
    </section>
  );
}

/** Text the person wrote that was not saved, kept visible where no form is offered (a refusal loses no draft). */
function UnsavedText({ draft }: { readonly draft: Draft }) {
  if (draft.text.trim() === '') return null;
  return (
    <section aria-labelledby="unsaved-heading" data-testid="finding-unsaved">
      <h3 id="unsaved-heading">Your text that was not saved</h3>
      <p className="notice">It is kept on this page only, so you can copy it.</p>
      <blockquote data-testid="finding-unsaved-text">{draft.text}</blockquote>
    </section>
  );
}

/** The preliminary result of the brief, labelled as not a finding; every state is said here only. */
export function AiHypothesis({
  answer,
  failed,
  requestId,
}: {
  readonly answer: BriefAnswer | undefined;
  /** The read failed (an outage, a timeout): said, never blocking the findings. */
  readonly failed: boolean;
  readonly requestId: string;
}) {
  const brief = briefPath(requestId);
  let body: ReactNode;
  if (failed) {
    body = <p data-testid="ai-failed">The AI hypothesis could not be loaded right now.</p>;
  } else if (answer === undefined) {
    body = <p>Loading the AI hypothesis.</p>;
  } else if (answer.kind === 'ready') {
    const { presentation, recommendations } = answer.brief;
    body = (
      <>
        <p data-testid="ai-safety">{answer.brief.safetyNotice}</p>
        <p data-testid="ai-preliminary">
          Preliminary: this is not a confirmed finding and not a scope of work.
        </p>
        {presentation === null ? null : (
          <>
            <p data-testid="ai-label">{presentation.preliminaryLabel}</p>
            {recommendations.length > 0 ? (
              <ul>
                {recommendations.map((item, index) => (
                  <li key={`${String(index)}-${item.text}`}>{item.text}</li>
                ))}
              </ul>
            ) : null}
            <p>{presentation.confidenceNotice}</p>
            <p>{presentation.limitationsNotice}</p>
            {presentation.reviewedNotice === null ? null : <p>{presentation.reviewedNotice}</p>}
          </>
        )}
      </>
    );
  } else if (answer.kind === 'stopped') {
    body = <p data-testid="ai-safety">{answer.notice}</p>;
  } else if (answer.kind === 'not_ready') {
    body = <p data-testid="ai-not-ready">No AI hypothesis is ready for this job yet.</p>;
  } else if (answer.kind === 'refused') {
    body = <p data-testid="ai-refused">The AI hypothesis is not available to you.</p>;
  } else {
    body = <p data-testid="ai-unreadable">The AI hypothesis could not be shown safely.</p>;
  }
  return (
    <section
      className="profile ai-hypothesis"
      aria-labelledby="ai-heading"
      data-testid="ai-hypothesis"
    >
      <h2 id="ai-heading">AI hypothesis: not a finding</h2>
      <p className="notice">
        This comes from the diagnostic brief. It is not your finding and is never saved as one.
      </p>
      {body}
      {brief === undefined ? null : (
        <p>
          <Link href={brief} data-testid="ai-open-brief">
            Open the full diagnostic brief
          </Link>
        </p>
      )}
    </section>
  );
}

/** The presentational body (static-markup testable). */
export function FindingsBody({
  screen,
  draft,
  outcome,
  handlers,
  problem = false,
  focusRef,
  inputRef,
}: {
  readonly screen: Screen;
  readonly draft: Draft;
  readonly outcome: Outcome | undefined;
  readonly handlers: FindingsHandlers;
  readonly problem?: boolean;
  readonly focusRef?: Ref<HTMLElement> | undefined;
  readonly inputRef?: Ref<HTMLTextAreaElement>;
}) {
  const result =
    outcome === undefined ? null : (
      <OutcomeView outcome={outcome} handlers={handlers} focusRef={focusRef} />
    );
  let content: ReactNode;
  switch (screen.phase) {
    case 'loading':
      content = <StateView state="loading" />;
      break;
    case 'error':
      content = (
        <>
          {result}
          <StateView
            state={screen.state}
            reference={screen.reference}
            onRetry={handlers.reload}
            alwaysRetry
          />
          <UnsavedText draft={draft} />
        </>
      );
      break;
    case 'absent':
    case 'refused':
    case 'unreadable':
      content = (
        <>
          {result}
          <section
            className="profile"
            data-testid={`findings-${screen.phase}`}
            aria-labelledby="findings-closed-heading"
          >
            <h2 id="findings-closed-heading">
              {screen.phase === 'unreadable'
                ? 'The findings could not be shown'
                : 'The findings of this job are not available to you'}
            </h2>
            <p>
              {screen.phase === 'absent'
                ? 'Fixora lists no work order of this job for you, so no finding can be recorded here.'
                : screen.phase === 'refused'
                  ? 'Fixora is not showing the findings of this job to you.'
                  : 'Fixora sent an answer this app cannot show safely. Nothing from it is displayed.'}
            </p>
            {screen.phase === 'unreadable' ? (
              <p>
                <button type="button" onClick={handlers.reload} data-testid="findings-retry">
                  Try again
                </button>
              </p>
            ) : null}
          </section>
          <UnsavedText draft={draft} />
        </>
      );
      break;
    case 'ready':
      content = (
        <>
          {result}
          <FindingsRegion
            view={screen.view}
            draft={draft}
            outcome={outcome}
            handlers={handlers}
            problem={problem}
            {...(inputRef === undefined ? {} : { inputRef })}
          />
          {outcome?.kind === 'sending' ? null : (
            <p>
              <button type="button" onClick={handlers.reload} data-testid="findings-refresh">
                Read the findings again
              </button>
            </p>
          )}
        </>
      );
      break;
  }
  // a live region mounted from the first render whose text changes; it reuses no app-wide selector
  return (
    <>
      <div
        aria-live="polite"
        aria-atomic="true"
        data-testid="findings-live"
        style={VISUALLY_HIDDEN}
      >
        {announcementOf(outcome)}
      </div>
      {content}
    </>
  );
}

/** Whether an outcome replaced the controls and so should take focus. */
export function takesFocus(outcome: Outcome | undefined): boolean {
  if (outcome === undefined) return false;
  return outcome.kind !== 'pending' || outcome.initial !== true;
}

/** Findings of one job: find its work order, read the findings, save one at a time, show the server's answer. */
export function FindingsScreen({ requestId }: { readonly requestId: string }) {
  const { api, session, reporter } = useServices();
  const valid = isRequestId(requestId);
  const [screen, setScreen] = useState<Screen>({ phase: 'loading' });
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [outcome, setOutcome] = useState<Outcome | undefined>(undefined);
  const [problem, setProblem] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [focusTick, setFocusTick] = useState(0);
  const [store] = useState<FindingIntentStore>(() => deviceFindingIntentStore());
  const live = useRef(true);
  const sendingRef = useRef(false);
  const viewRef = useRef<FindingsView | undefined>(undefined);
  const focusRef = useRef<HTMLElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const route = '/jobs/[requestId]/findings';

  // the brief, in component memory only, read on every visit (FIX-TECH-006 D6); it never blocks the findings
  const brief = useLoad(
    (correlationId) =>
      valid
        ? loadBrief(api, requestId, correlationId)
        : Promise.resolve({
            ok: true as const,
            status: 200,
            replayed: false,
            correlationId,
            data: { kind: 'refused' } satisfies BriefAnswer,
          }),
    `findings-brief:${requestId}`,
  );

  const announce = useCallback((next: Outcome | undefined) => {
    if (!live.current) return;
    setOutcome(next);
    setFocusTick((n) => n + 1);
  }, []);

  /** Sends the stored intent; the screen only ever shows what the server answered. */
  const run = useCallback(async () => {
    const intent = store.get(requestId);
    if (intent === undefined || sendingRef.current) return;
    sendingRef.current = true;
    announce({ kind: 'sending', action: intent.action });
    try {
      if (intent.action === 'accept') {
        // the lead ruling on G-TECH-007-1: the same discipline as a finding (stored key and body)
        const accepted = settleAccept(await sendAccept(api, session, intent));
        if (resolvesAccept(accepted)) store.resolve(requestId);
        if (accepted.kind === 'accept_unconfirmed' || accepted.kind === 'accept_not_delivered') {
          announce({
            kind: 'pending',
            intent,
            ...(accepted.kind === 'accept_not_delivered' ? { notTaken: true } : {}),
          });
          return;
        }
        if (accepted.kind === 'accept_started') {
          reporter.report({ kind: 'funnel', name: 'work_order_accepted', route });
        }
        announce({ kind: 'settled', settled: accepted });
        // read again: the server now says whether a finding may be recorded (the form appears)
        setAttempt((n) => n + 1);
        return;
      }
      const settled = settleFinding(await sendFinding(api, session, intent));
      if (resolvesFinding(settled)) store.resolve(requestId);
      if (settled.kind === 'unconfirmed' || settled.kind === 'not_delivered') {
        announce({
          kind: 'pending',
          intent,
          ...(settled.kind === 'not_delivered' ? { notTaken: true } : {}),
        });
        return;
      }
      if (settled.kind === 'saved') {
        reporter.report({ kind: 'funnel', name: 'technician_finding_saved', route });
        if (live.current) setDraft(EMPTY_DRAFT);
      } else if (isRefusal(settled) && live.current) {
        // a refusal loses no draft: the text sent is the text kept (also after a reload)
        const sent = intent.body as FindingBody;
        setDraft({ text: sent.description, correcting: sent.supersedes_finding_id });
      }
      announce({ kind: 'settled', settled });
      // the findings are read again so the page shows the server's record and what it accepts now
      setAttempt((n) => n + 1);
    } finally {
      sendingRef.current = false;
    }
  }, [api, session, reporter, requestId, store, announce]);

  useEffect(() => {
    live.current = true;
    const isLive = (): boolean => live.current;
    const { correlationId } = createCorrelation();
    void (async () => {
      if (!valid) {
        setScreen({ phase: 'absent' });
        return;
      }
      const found = await session.withRenewal(
        () => findWorkOrder(api, requestId, correlationId),
        isExpiredAnswer,
      );
      if (!isLive()) return;
      if (!found.ok) {
        const state = classifyFailure(found.failure);
        reporter.report({ kind: 'error', name: 'load_failed', route, state, correlationId });
        setScreen({ phase: 'error', state, reference: found.failure.correlationId });
        const held = store.get(requestId);
        if (held !== undefined && !sendingRef.current) {
          setOutcome({ kind: 'pending', intent: held, initial: true });
        }
        return;
      }
      // a stored send is shown first (never resent by itself), even when the job is gone; read
      // the store again NOW: a send that settled while this read ran is no longer pending, and a
      // send still in flight keeps its own outcome (never a stale "may or may not" over "saved")
      const still = store.get(requestId);
      if (still !== undefined && !sendingRef.current) {
        setOutcome((current) =>
          current?.kind === 'pending' ? current : { kind: 'pending', intent: still, initial: true },
        );
      }
      if (found.data.kind === 'absent') {
        setScreen({ phase: 'absent' });
        return;
      }
      const { workOrderId } = found.data;
      const read = await session.withRenewal(
        () => loadFindings(api, workOrderId, correlationId),
        isExpiredAnswer,
      );
      if (!isLive()) return;
      if (!read.ok) {
        const state = classifyFailure(read.failure);
        reporter.report({ kind: 'error', name: 'load_failed', route, state, correlationId });
        setScreen({ phase: 'error', state, reference: read.failure.correlationId });
        return;
      }
      if (read.data.kind !== 'findings') {
        setScreen({ phase: read.data.kind });
        return;
      }
      const { view } = read.data;
      viewRef.current = view;
      // a correction whose target the server no longer offers starts over as a new finding (text kept)
      setDraft((current) =>
        current.correcting !== null && !view.correctable.includes(current.correcting)
          ? { text: current.text, correcting: null }
          : current,
      );
      reporter.report({ kind: 'funnel', name: 'findings_viewed', route });
      setScreen({ phase: 'ready', view });
    })();
    return () => {
      live.current = false;
    };
  }, [api, session, reporter, requestId, attempt, store, valid]);

  // the controls that had focus are gone once a result replaces them: focus moves to the result
  const focusKey = takesFocus(outcome)
    ? `${outcome?.kind ?? ''}:${outcome?.kind === 'settled' ? outcome.settled.kind : ''}:${String(focusTick)}`
    : '';
  useEffect(() => {
    if (focusKey !== '') focusRef.current?.focus();
  }, [focusKey]);

  const handlers: FindingsHandlers = {
    edit: (next) => {
      setDraft(next);
      if (next.text.trim() !== '') setProblem(false);
    },
    save: () => {
      const view = viewRef.current;
      if (view === undefined || !view.canRecord || sendingRef.current) return;
      if (draft.text.trim() === '') {
        setProblem(true);
        inputRef.current?.focus();
        return;
      }
      const body: FindingBody = {
        expected_version: view.version,
        description: draft.text,
        // the time of the tap, fixed in the intent so every retry sends the same instant
        observed_at: new Date().toISOString(),
        supersedes_finding_id:
          draft.correcting !== null && view.correctable.includes(draft.correcting)
            ? draft.correcting
            : null,
      };
      const begun = store.begin(requestId, view.workOrderId, 'record', body);
      if (begun.kind === 'blocked') {
        // another finding of this job is unresolved on this device: show it, send nothing new
        const held = store.get(requestId);
        if (held !== undefined) announce({ kind: 'pending', intent: held });
        return;
      }
      void run();
    },
    accept: () => {
      const view = viewRef.current;
      if (view === undefined || !view.canAccept || sendingRef.current) return;
      const body: AcceptBody = { expected_version: view.version };
      const begun = store.begin(requestId, view.workOrderId, 'accept', body);
      if (begun.kind === 'blocked') {
        // another send of this job is unresolved on this device: show it, send nothing new
        const held = store.get(requestId);
        if (held !== undefined) announce({ kind: 'pending', intent: held });
        return;
      }
      void run();
    },
    // "Check with Fixora" / "Try again": the same stored key and body, so the server returns the prior result
    check: () => {
      if (store.get(requestId) !== undefined) void run();
      else setAttempt((n) => n + 1);
    },
    // the person may drop a stored send; it undoes nothing on the server
    forget: () => {
      const held = store.get(requestId);
      store.resolve(requestId);
      if (held?.action === 'record' && draft.text.trim() === '') {
        setDraft({ text: (held.body as FindingBody).description, correcting: null });
      }
      announce(undefined);
      setAttempt((n) => n + 1);
    },
    reload: () => {
      setScreen({ phase: 'loading' });
      setAttempt((n) => n + 1);
    },
  };

  return (
    <>
      <FindingsBody
        screen={screen}
        draft={draft}
        outcome={outcome}
        handlers={handlers}
        problem={problem}
        focusRef={focusRef}
        inputRef={inputRef}
      />
      <AiHypothesis
        answer={brief.result.phase === 'success' ? brief.result.data : undefined}
        failed={brief.result.phase === 'error'}
        requestId={requestId}
      />
      {BACK}
    </>
  );
}
