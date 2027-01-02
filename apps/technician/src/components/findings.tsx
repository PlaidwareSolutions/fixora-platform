'use client';

import { type ClientState, classifyFailure, createCorrelation } from '@fixora/api-client';
import Link from 'next/link';
import {
  type ReactNode,
  type Ref,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import { useMountBinding, useServices } from '../lib/app-context';
import { type BriefAnswer, isRequestId, loadBrief } from '../lib/brief';
import { isOnline } from '../lib/connectivity';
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
  type NamedField,
  MAX_DESCRIPTION,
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
import type { OfflineOperation } from '../lib/offline-queue';
import {
  FORGET_NOT_DONE,
  type FindingStores,
  ONLY_BY_TAP,
  draftOfQueued,
  earlierTry,
  recordAsNew,
  routeAccept,
  routeSave,
  sameWords,
  shownAfterReplay,
  shownAfterSave,
  toldEarlierTries,
} from '../lib/offline-findings';
import type { ReplayResult } from '../lib/offline-replay';
import { jobSendRefusal, ownerAllows } from '../lib/owner';
import { type ReadGate, createReadGate } from '../lib/read-gate';
import {
  type AccountRefusal,
  accountRefusalOf,
  isAccountRefusal,
  isReadRefusal,
} from '../lib/refusal';
import { ROUTES, briefPath, scopePath } from '../lib/routes';
import { type TextProblem, textProblem } from '../lib/text-bound';
import { whenHere } from '../lib/time';
import { type LoadState, isExpiredAnswer, useLoad } from '../lib/use-load';
import { type Standing, keptSend, refusedForget } from '../lib/kept-sends';
import { endedElsewhere, stillStored, storedOutcome } from '../lib/shown-send';
import type { AbandonStage } from '../lib/telemetry/abandonment';
import { useHoldsUnsent } from '../lib/telemetry/use-holds-unsent';
import { StateView } from './state-view';
import { type SendNoticeKind, useSendNotice } from './send-notice';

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
  /**
   * The person's own lists name no work order of this job (one answer for every reason). `ended`: they
   * did name one while this page was open.
   */
  | { readonly phase: 'absent'; readonly ended?: boolean }
  /** The findings read was refused (403 or 404: one answer, no reason claimed). */
  | { readonly phase: 'refused' }
  /** The server answered with a body this app cannot show safely. */
  | { readonly phase: 'unreadable' }
  | { readonly phase: 'ready'; readonly view: FindingsView };

/** What happened to the last save, shown above the findings. */
/**
 * Every answer the screen can settle on: a finding save or an accept (the lead ruling on
 * G-TECH-007-1), or an accept tapped while the device says it is offline (FIX-TECH-016 D-9: accepting
 * is not an allowlisted operation, so nothing is sent and nothing is kept).
 */
export type Settled = FindingSettled | AcceptSettled | { readonly kind: 'accept_offline' };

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
  /**
   * FIX-TECH-016 D-8: a finding saved while the device said it was offline, kept on this device in
   * the offline queue and sent by the app when the connection is back. Not a finding until Fixora
   * confirms it.
   */
  | {
      readonly kind: 'queued';
      readonly operation: OfflineOperation;
      /** Found on load: it does not take focus. */
      readonly initial?: boolean;
      /** The last send got no definite answer (it goes again with the same key). */
      readonly lastTry?: 'unconfirmed' | 'not_delivered';
      /** Review MINOR-4: a new Save was refused because this entry already waits (this tab or another). */
      readonly blocked?: boolean;
      /** What stands of it on the device, read as it is shown. */
      readonly stands?: Standing;
    }
  /** `queued`: the answer was to a finding kept offline and sent later (its envelope, text included). */
  | { readonly kind: 'settled'; readonly settled: Settled; readonly queued?: OfflineOperation };

export interface FindingsHandlers {
  readonly edit: (draft: Draft) => void;
  readonly save: () => void;
  /** The person's decision that words tried before are another finding: saved under a send id of its own. */
  readonly saveAsNew: () => void;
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

/**
 * Review M2: a refusal says what THIS request did (nothing), never what the job's state is: another
 * tab, device or person may already have accepted the job or recorded a finding, and the job is read
 * again and shown as Fixora holds it.
 */
export const SETTLED_TITLES: Readonly<Record<Settled['kind'], string>> = Object.freeze({
  accept_started: 'Job accepted and your review started. Fixora confirmed it.',
  accept_forbidden: 'Fixora did not let you accept this job',
  accept_changed: 'This request changed nothing',
  accept_invalid: 'Fixora did not accept this request',
  accept_key_reused: 'This request changed nothing',
  accept_not_delivered: 'Fixora could not take your request right now',
  accept_unconfirmed: 'We could not confirm whether the job was accepted',
  accept_failed: 'Your request could not be sent',
  accept_offline: 'This device is offline, so the job was not accepted',
  saved: 'Finding saved. Fixora confirmed it.',
  forbidden: 'Fixora did not let you record this finding',
  not_now: 'Findings cannot be recorded on this job right now',
  correction_stale: 'The finding you were correcting has already been corrected',
  changed: 'The job changed, so this request saved nothing',
  invalid: 'Fixora did not accept this finding as written',
  key_reused: 'This request saved nothing',
  not_delivered: 'Fixora could not take your finding right now',
  unconfirmed: 'We could not confirm whether your finding was saved',
  failed: 'Your finding could not be sent',
});

const SETTLED_BODIES: Readonly<Record<Settled['kind'], string>> = Object.freeze({
  accept_started: 'You can now record your findings on this job.',
  accept_forbidden:
    'This request changed nothing. Fixora does not say why here. If you think this is wrong, contact your company or Fixora.',
  accept_changed:
    'Nothing was changed by this request. The job is shown below as Fixora holds it now.',
  accept_invalid: 'Nothing was changed by this request.',
  accept_key_reused:
    'Nothing was changed by this request. The job is shown below as Fixora holds it now.',
  accept_not_delivered: 'Nothing was changed by this request. Try again in a moment.',
  accept_unconfirmed:
    'It may or may not have been accepted. Checking with Fixora sends the same request again and cannot accept it twice.',
  accept_failed:
    'This app does not know whether anything changed. The job is shown below as Fixora holds it.',
  accept_offline:
    'Nothing was sent and nothing is kept on this device. Accepting needs a connection to Fixora: accept the job when you are back online.',
  saved: 'It is listed under Your findings as Fixora holds it.',
  forbidden:
    'Nothing was saved. Fixora does not say why here. If you think this is wrong, contact your company or Fixora.',
  not_now: 'Nothing was saved. Your text is kept below so you do not lose it.',
  correction_stale:
    'Nothing was saved. The findings are shown again as Fixora holds them; your text is kept below.',
  changed:
    'Nothing was saved by this request. The findings are shown again as Fixora holds them; your text is kept below. If your finding is not listed, save it again.',
  invalid: 'Nothing was saved. Your text is kept below.',
  key_reused:
    'Nothing was saved by this request. The findings are shown again as Fixora holds them; your text is kept below. If your finding is not listed, save it again.',
  not_delivered: 'It was not saved. Try again in a moment; your text is kept.',
  unconfirmed:
    'It may or may not have been saved. Checking with Fixora sends the same finding again and cannot record it twice.',
  failed: 'Your text is kept below.',
});

/** The fields a 400 named, in plain words (review m3). */
const FIELD_WORDS: Readonly<Record<NamedField, string>> = Object.freeze({
  description: 'what you found (the text)',
  observed_at: 'the time it was observed',
  supersedes_finding_id: 'the finding you were correcting',
});

/** What the persistent live region says; empty while nothing has changed yet. */
export function announcementOf(outcome: Outcome | undefined): string {
  if (outcome === undefined) return '';
  if (outcome.kind === 'sending') {
    return outcome.action === 'accept'
      ? 'Accepting the job. It is not accepted yet.'
      : 'Saving your finding. It is not saved yet.';
  }
  if (outcome.kind === 'queued') {
    if (outcome.initial === true) return '';
    return outcome.lastTry === undefined
      ? 'Your finding is kept on this device and has not been sent. It is not saved yet.'
      : 'Your finding is still kept on this device. It may or may not have been saved.';
  }
  if (outcome.kind === 'pending') {
    if (outcome.initial === true) return '';
    const accept = outcome.intent.action === 'accept';
    if (outcome.notTaken === true) {
      return accept
        ? 'Fixora could not take your request right now. Nothing was changed by this request.'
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
  if (outcome.kind === 'queued') {
    return <QueuedView outcome={outcome} handlers={handlers} focusRef={focusRef} />;
  }
  const { settled, queued } = outcome;
  return (
    <Result kind={settled.kind} title={SETTLED_TITLES[settled.kind]} focusRef={focusRef}>
      {queued === undefined ? null : (
        <p data-testid="finding-was-queued">
          This finding was kept on this device while it was offline, then sent by the app when the
          connection was back.
        </p>
      )}
      <p>{SETTLED_BODIES[settled.kind]}</p>
      {settled.kind === 'invalid' && settled.fields.length > 0 ? (
        <p data-testid="finding-invalid-fields">
          Fixora named what it did not accept:{' '}
          {settled.fields.map((f) => FIELD_WORDS[f]).join(', ')}.
        </p>
      ) : null}
      {settled.kind === 'failed' || settled.kind === 'accept_failed' ? (
        <p>
          Support reference: <code data-testid="support-reference">{settled.reference}</code>
        </p>
      ) : null}
      {queued === undefined || settled.kind === 'saved' ? null : (
        <>
          <p>You wrote:</p>
          <blockquote data-testid="finding-queued-text">{queued.payload.description}</blockquote>
          <p>
            Fixora did not save it, and the app will not send it again. If it still applies, save it
            again from the form; a person at your company or Fixora can help if this keeps
            happening.
          </p>
          {/* review MAJOR-1: nothing refused or conflicted stays on the device */}
          <p data-testid="finding-words-memory-only">
            <strong>
              This device no longer keeps these words. They are on this screen only: copy them
              before you leave or reload this page if you still need them.
            </strong>
          </p>
        </>
      )}
    </Result>
  );
}

/** FIX-TECH-016 D-8: a finding kept in the offline queue. It is not a finding until Fixora confirms it. */
function QueuedView({
  outcome,
  handlers,
  focusRef,
}: {
  readonly outcome: Extract<Outcome, { kind: 'queued' }>;
  readonly handlers: FindingsHandlers;
  readonly focusRef?: Ref<HTMLElement> | undefined;
}) {
  const { operation, lastTry, blocked, stands } = outcome;
  const title = stands === 'memory' ? 'Kept on this page only' : 'Kept on this device';
  return (
    <Result
      kind="queued"
      title={
        lastTry === undefined
          ? `${title}, ${stands === 'provisional' ? 'not confirmed' : 'not sent'} yet`
          : `${title}, not confirmed yet`
      }
      focusRef={focusRef}
    >
      <p>
        You saved this finding while this device was offline. It is not a finding until Fixora
        confirms it.{' '}
        {stands === 'provisional' || stands === 'suspended'
          ? 'Fixora checks it against the job as it is when it arrives.'
          : 'The app sends it when the connection is back, while this app is open; Fixora then checks it against the job as it is at that moment.'}
      </p>
      {stands === 'provisional' ? (
        <p data-testid="finding-queued-by-tap">
          <strong>{ONLY_BY_TAP}</strong> Press Send now to send it, or forget it.
        </p>
      ) : stands === 'suspended' ? (
        <p data-testid="finding-queued-forget-not-done">
          <strong>{FORGET_NOT_DONE}</strong> Free some space on this device and forget it again, or
          press Send now if you want it sent.
        </p>
      ) : stands === 'memory' ? (
        <p data-testid="finding-queued-page-only">
          <strong>
            This device did not let the app store it, so it is lost if you close this page before it
            is sent.
          </strong>
        </p>
      ) : null}
      {lastTry === undefined ? null : (
        <p data-testid="finding-queued-last-try">
          {lastTry === 'not_delivered'
            ? 'Fixora did not take the last try. An earlier try may have been saved. Sending it again cannot record it twice.'
            : 'The last try got no answer, so it may or may not have been saved. Sending it again cannot record it twice.'}
        </p>
      )}
      <p>
        Kept since <time dateTime={operation.created_at}>{whenHere(operation.created_at)}</time>{' '}
        (this device’s clock)
      </p>
      {blocked === true ? (
        <p data-testid="finding-queue-blocked">
          <strong>
            Nothing new was kept. A finding of this job is already waiting on this device (saved
            here or in another tab of this app), and only one can wait at a time. Send it or forget
            it first; your new words stay below on this page only.
          </strong>
        </p>
      ) : null}
      <p>You wrote:</p>
      <blockquote data-testid="finding-queued-text">{operation.payload.description}</blockquote>
      {operation.payload.supersedes_finding_id === null ? null : (
        <p data-testid="finding-queued-corrects">
          This corrects one of your earlier findings; the earlier one stays in the history.
        </p>
      )}
      <p>
        <button type="button" onClick={handlers.check} data-testid="finding-send-now">
          Send now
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
        Observed <time dateTime={finding.observedAt}>{whenHere(finding.observedAt)}</time>; recorded{' '}
        <time dateTime={finding.recordedAt}>{whenHere(finding.recordedAt)}</time>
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
  triedBefore,
}: {
  readonly draft: Draft;
  readonly view: FindingsView;
  readonly handlers: FindingsHandlers;
  readonly problem: TextProblem | undefined;
  readonly inputRef: Ref<HTMLTextAreaElement>;
  readonly triedBefore: boolean;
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
          You are correcting your finding observed {whenHere(correcting.observedAt)}. The earlier
          one stays in the history, marked as corrected.{' '}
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
        is not saved is lost if you leave this page. Up to {String(MAX_DESCRIPTION)} characters.
      </p>
      <textarea
        id="finding-input"
        data-testid="finding-input"
        rows={6}
        value={draft.text}
        aria-describedby={
          problem === undefined ? 'finding-input-help' : 'finding-input-help finding-problem'
        }
        aria-invalid={problem === undefined ? undefined : true}
        ref={inputRef}
        onChange={(event) => {
          handlers.edit({ text: event.target.value, correcting: draft.correcting });
        }}
      />
      {problem === undefined ? null : (
        <p id="finding-problem" className="notice" data-testid="finding-problem">
          {problem === 'empty'
            ? 'Write what you found before saving.'
            : `The finding is longer than ${String(MAX_DESCRIPTION)} characters. Shorten it before saving.`}
        </p>
      )}
      <p>
        <button type="submit" data-testid="save-finding">
          {correcting === undefined ? 'Save finding' : 'Save the correction'}
        </button>
      </p>
      {triedBefore ? (
        <div data-testid="finding-tried-before">
          <p className="notice">
            These words were tried before on this job, and Fixora may already have recorded them. If
            they are not among your findings above, record them again.
          </p>
          <p>
            <button type="button" onClick={handlers.saveAsNew} data-testid="finding-save-as-new">
              Record it as a new finding
            </button>
          </p>
        </div>
      ) : null}
    </form>
  );
}

/** The technician's own findings and the form, from the server's read. */
export function FindingsRegion({
  view,
  draft,
  outcome,
  handlers,
  problem,
  inputRef,
  refreshing = false,
  triedBefore = false,
}: {
  readonly view: FindingsView;
  readonly draft: Draft;
  readonly outcome: Outcome | undefined;
  readonly handlers: FindingsHandlers;
  readonly problem?: TextProblem | undefined;
  readonly inputRef?: Ref<HTMLTextAreaElement>;
  /** Review M2: the job is being read again after an answer; no action is offered from the old view. */
  readonly refreshing?: boolean;
  /** The words in the form were tried before, and nobody here knows how that ended. */
  readonly triedBefore?: boolean;
}) {
  const corrected = correctedIds(view.findings);
  const busy =
    outcome?.kind === 'sending' ||
    outcome?.kind === 'pending' ||
    outcome?.kind === 'queued' ||
    refreshing;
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
      {busy ? (
        // review MINOR-4: words written while a queued finding waits are shown, never lost silently
        outcome?.kind === 'queued' ? (
          <UnsavedText draft={draft} />
        ) : null
      ) : view.canRecord ? (
        <FindingForm
          draft={draft}
          view={view}
          handlers={handlers}
          problem={problem}
          inputRef={inputRef ?? null}
          triedBefore={triedBefore}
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
  problem,
  focusRef,
  inputRef,
  refreshing = false,
  triedBefore = false,
}: {
  readonly screen: Screen;
  readonly draft: Draft;
  readonly outcome: Outcome | undefined;
  readonly handlers: FindingsHandlers;
  readonly problem?: TextProblem | undefined;
  readonly focusRef?: Ref<HTMLElement> | undefined;
  readonly inputRef?: Ref<HTMLTextAreaElement>;
  /** Review M2: a re-read after an answer is in flight; no action control is offered meanwhile. */
  readonly refreshing?: boolean;
  /** The words in the form were tried before, and nobody here knows how that ended. */
  readonly triedBefore?: boolean;
}) {
  const busy = outcome?.kind === 'sending' || refreshing;
  const reread = busy ? null : (
    <p>
      <button type="button" onClick={handlers.reload} data-testid="findings-refresh">
        Read the findings again
      </button>
    </p>
  );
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
            {/* review m2: a missing work order is normal before the assignment consumer has run */}
            {reread}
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
            refreshing={refreshing}
            triedBefore={triedBefore}
            {...(inputRef === undefined ? {} : { inputRef })}
          />
          {reread}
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

/** A job the server does not show (any more) shows nothing of its brief, which was read before that. */
export const hidesBrief = (screen: Screen): boolean =>
  screen.phase === 'refused' ||
  (screen.phase === 'absent' && screen.ended === true) ||
  (screen.phase === 'error' && isReadRefusal(screen.state));

/**
 * The brief is read beside the findings. When its read hears that the account is refused, that holds
 * for the findings too, whatever they said a moment earlier; "Try again" reads both.
 */
export const besideBrief = (screen: Screen, brief: LoadState<BriefAnswer>): Screen =>
  screen.phase !== 'error' && brief.phase === 'error' && isAccountRefusal(brief.state)
    ? { phase: 'error', state: brief.state, reference: brief.failure.correlationId }
    : screen;

/** Whether an outcome replaced the controls and so should take focus. */
export function takesFocus(outcome: Outcome | undefined): boolean {
  if (outcome === undefined) return false;
  return (outcome.kind !== 'pending' && outcome.kind !== 'queued') || outcome.initial !== true;
}

/**
 * FIX-TECH-019 Part 2 D-4: what the findings screen holds unsent: words typed, with no send of them in
 * flight or waiting for an answer (a stored send was sent; the device keeps it). In every phase: a
 * failed or refused read keeps the words on the page ("Your text that was not saved").
 */
export function unsentStage(draft: Draft, outcome: Outcome | undefined): AbandonStage | undefined {
  if (draft.text.trim() === '') return undefined;
  return outcome?.kind === 'sending' || outcome?.kind === 'pending' ? undefined : 'entry_unsent';
}

/** Findings of one job: find its work order, read the findings, save one at a time, show the server's answer. */
export function FindingsScreen({ requestId }: { readonly requestId: string }) {
  const { api, session, reporter, offline } = useServices();
  // G-CMD-RETRY-PERSON-1: the screen's ONE binding, taken at mount (plan section 0)
  const bound = useMountBinding();
  const valid = isRequestId(requestId);
  const [screen, setScreen] = useState<Screen>({ phase: 'loading' });
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [outcome, setOutcome] = useState<Outcome | undefined>(undefined);
  const [problem, setProblem] = useState<TextProblem | undefined>(undefined);
  const [attempt, setAttempt] = useState(0);
  const [focusTick, setFocusTick] = useState(0);
  /** Review M2: a re-read after an answer is in flight; no action is offered from the old view. */
  const [refreshing, setRefreshing] = useState(false);
  const [store] = useState<FindingIntentStore>(() => deviceFindingIntentStore());
  /** The words of the last Save that was stopped because they had been tried before. */
  const [triedWords, setTriedWords] = useState<string | undefined>(undefined);
  /** Both places a finding waits in, asked together by every Save (`earlierTry`). */
  const stores = useMemo<FindingStores>(
    () => ({ sent: store, queue: offline.queue }),
    [offline, store],
  );
  /** What is on the page, for what happens outside a render. */
  const outcomeRef = useRef<Outcome | undefined>(undefined);
  useLayoutEffect(() => {
    outcomeRef.current = outcome;
  }, [outcome]);
  /** Review M3: only the latest read applies its answer. */
  const [gate] = useState<ReadGate>(() => createReadGate());
  const mounted = useRef(true);
  const sendingRef = useRef(false);
  const viewRef = useRef<FindingsView | undefined>(undefined);
  /** Review M1: the signed-in person as the server names them; the owner of this device's sends. */
  const ownerRef = useRef<string | undefined>(undefined);
  const focusRef = useRef<HTMLElement>(null);
  const { node: sendNotice, say, clear: clearNotice } = useSendNotice();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const route = '/jobs/[requestId]/findings';
  // FIX-TECH-019 Part 2: the screen's one holdsUnsent signal
  const unsent = useHoldsUnsent(route, unsentStage(draft, outcome), draft);
  const scopeHref = scopePath(requestId);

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
  const { retry: rereadBrief } = brief;
  const [wasHidden, setWasHidden] = useState(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      gate.close();
    };
  }, [gate]);

  /** The owner's unresolved send of this job; nothing while the owner is not known (review M1). */
  const held = useCallback((): FindingIntent | undefined => {
    const owner = ownerRef.current;
    return owner === undefined ? undefined : store.peek(requestId, owner);
  }, [store, requestId]);

  /** FIX-TECH-016: the owner's entry of this job in the offline queue, if any. */
  const queuedOp = useCallback((): OfflineOperation | undefined => {
    const owner = ownerRef.current;
    return owner === undefined ? undefined : offline.queue.get(requestId, owner);
  }, [offline, requestId]);

  const announce = useCallback((next: Outcome | undefined) => {
    if (!mounted.current) return;
    setOutcome(next);
    setFocusTick((n) => n + 1);
  }, []);

  /** After any answer: read again, offering no action until the new read has applied (review M2). */
  const reread = useCallback(() => {
    if (!mounted.current) return;
    setRefreshing(true);
    setAttempt((n) => n + 1);
  }, []);

  /** The next read follows a tap that was stopped: it shows what is kept and starts no round itself. */
  const stoppedRef = useRef(false);

  /** The send on the page is not the stored one any more: what is stored now is shown, nothing is sent. */
  const showStored = useCallback(
    (why: SendNoticeKind = 'elsewhere') => {
      const waiting = queuedOp();
      const now = held();
      if (waiting !== undefined) announce({ kind: 'queued', operation: waiting, initial: true });
      else
        announce(now === undefined ? undefined : { kind: 'pending', intent: now, initial: true });
      say(why);
      const owner = ownerRef.current;
      if (owner !== undefined && (why === 'missing' || why === 'earlier_try'))
        toldEarlierTries(stores, requestId, owner);
      stoppedRef.current = true;
      reread();
    },
    [announce, held, queuedOp, reread, requestId, say, stores],
  );

  /** How a send that is not kept any more went, when it did not end on this page. */
  const endedOf = useCallback(
    (key: string | undefined, owner: string | undefined): 'missing' | 'elsewhere' | undefined =>
      owner === undefined
        ? undefined
        : endedElsewhere([stores.sent, stores.queue], requestId, owner, key),
    [requestId, stores],
  );

  /** The finding or send on the page went away and not by this page: it never goes without a sentence. */
  const sayIfEndedElsewhere = useCallback((): boolean => {
    const owner = ownerRef.current;
    const shown = outcomeRef.current;
    const key =
      shown?.kind === 'queued'
        ? shown.operation.operation_id
        : shown?.kind === 'pending'
          ? shown.intent.idempotencyKey
          : undefined;
    if (!mounted.current || owner === undefined || key === undefined) return false;
    const why = endedOf(key, owner);
    if (why === undefined) return false;
    showStored(why);
    return true;
  }, [endedOf, showStored]);

  /**
   * A send heard that the account is refused: nothing of the job stays on the page (the brief goes with
   * it, `hidesBrief`), and a read still out brings nothing back. The words typed are kept.
   */
  const refused = useCallback(
    (refusal: AccountRefusal) => {
      if (!mounted.current) return;
      gate.begin();
      setScreen({ phase: 'error', ...refusal });
      setRefreshing(false);
    },
    [gate],
  );

  /** FIX-TECH-016: a replay's answer for this job, applied through `shownAfterReplay` (lib). */
  const showReplay = useCallback(
    (result: ReplayResult) => {
      if (!mounted.current) return;
      // the words go back through the setter, so the person's newer words are never overwritten
      setDraft((current) => {
        const back = shownAfterReplay(result, current);
        return back.kind === 'settled' && back.words !== null ? back.words : current;
      });
      const now = shownAfterReplay(result, EMPTY_DRAFT);
      if (now.kind === 'queued') {
        announce({ kind: 'queued', operation: result.operation, lastTry: now.lastTry });
        return;
      }
      if (now.settled.kind === 'saved') {
        // FIX-TECH-019 D-10: the replayed request's correlation id
        reporter.report({
          kind: 'funnel',
          name: 'technician_finding_saved',
          route,
          correlationId: result.operation.correlation_id,
        });
      }
      announce({ kind: 'settled', settled: now.settled, queued: result.operation });
      reread();
    },
    [announce, reread, reporter],
  );

  /** Sends the stored intent; the screen only ever shows what the server answered. */
  const run = useCallback(
    async (intent: FindingIntent) => {
      if (sendingRef.current) return;
      sendingRef.current = true;
      // shown at once, so an earlier answer is never left on the page while the person is read
      // again; a refusal drops it
      clearNotice();
      announce({ kind: 'sending', action: intent.action });
      try {
        // G-OWNER-BIND-2: what a send stopped by the owner check does (lib/owner.ts)
        const refusal = jobSendRefusal({
          clearOutcome: () => {
            if (mounted.current) setOutcome(undefined);
          },
          forget: () => {
            if (!mounted.current) return;
            setDraft(EMPTY_DRAFT);
            setOutcome(undefined);
            setProblem(undefined);
          },
          show: (next) => {
            if (!mounted.current) return;
            if (next.phase === 'error' && isAccountRefusal(next.state)) {
              refused(next);
              return;
            }
            setScreen(next);
            setRefreshing(false);
          },
          reload: () => {
            if (mounted.current) setAttempt((n) => n + 1);
          },
        });
        // G-OWNER-BIND-2: the person signed in is read again right before the stored key goes out;
        // anyone else (or no answer) and nothing is sent
        const gate = await ownerAllows(
          api,
          bound,
          intent.ownerId,
          createCorrelation().correlationId,
          refusal,
          keptSend(
            () =>
              ownerRef.current === intent.ownerId
                ? store.standing(intent.ownerId, intent.idempotencyKey)
                : 'gone',
            showStored,
          ),
        );
        if (gate === undefined) return;
        if (intent.action === 'accept') {
          // the lead ruling on G-TECH-007-1: the same discipline as a finding (stored key and body)
          const acceptance = await sendAccept(api, gate.session, intent);
          // G-OWNER-BIND-2: a retry dropped after a renewal to someone else: nothing more is done here
          if (gate.stopped()) return;
          const accepted = settleAccept(acceptance);
          const heard = accountRefusalOf(acceptance);
          if (heard !== undefined) refused(heard);
          if (resolvesAccept(accepted))
            store.resolve(requestId, intent.idempotencyKey, intent.ownerId);
          if (!resolvesAccept(accepted)) {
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
          if (heard === undefined) reread();
          return;
        }
        const outcomeOf = await sendFinding(api, gate.session, intent);
        // G-OWNER-BIND-2: a retry dropped after a renewal to someone else: nothing more is done here
        if (gate.stopped()) return;
        const settled = settleFinding(outcomeOf);
        const heard = accountRefusalOf(outcomeOf);
        if (heard !== undefined) refused(heard);
        if (resolvesFinding(settled))
          store.resolve(requestId, intent.idempotencyKey, intent.ownerId);
        if (!resolvesFinding(settled)) {
          announce({
            kind: 'pending',
            intent,
            ...(settled.kind === 'not_delivered' ? { notTaken: true } : {}),
          });
          return;
        }
        if (settled.kind === 'saved') {
          reporter.report({
            kind: 'funnel',
            name: 'technician_finding_saved',
            route,
            correlationId: intent.correlationId,
          });
          if (mounted.current) setDraft(EMPTY_DRAFT);
        } else if (isRefusal(settled) && mounted.current) {
          // a refusal loses no draft: the text sent is the text kept (the intent is the owner's own)
          const sent = intent.body as FindingBody;
          setDraft({ text: sent.description, correcting: sent.supersedes_finding_id });
        }
        announce({ kind: 'settled', settled });
        // the findings are read again so the page shows the server's record and what it accepts now
        if (heard === undefined) reread();
      } finally {
        sendingRef.current = false;
      }
    },
    [api, bound, reporter, requestId, store, announce, refused, reread, showStored, clearNotice],
  );

  useEffect(() => {
    const token = gate.begin();
    const latest = (): boolean => gate.isLatest(token);
    const { correlationId } = createCorrelation();
    /** The new screen, only if this is still the latest read; the re-read is then over. */
    const apply = (next: Screen): void => {
      if (!latest()) return;
      setScreen(next);
      setRefreshing(false);
    };
    void (async () => {
      if (!valid) {
        apply({ phase: 'absent' });
        return;
      }
      const found = await session.withRenewal(
        () => findWorkOrder(api, requestId, correlationId),
        isExpiredAnswer,
      );
      if (!latest()) return;
      if (!found.ok) {
        const state = classifyFailure(found.failure);
        reporter.report({ kind: 'error', name: 'load_failed', route, state, correlationId });
        apply({ phase: 'error', state, reference: found.failure.correlationId });
        return;
      }
      const owner = found.data.userId;
      if (owner === undefined) {
        // the server named no person: this device's sends cannot be tied to anyone, none is shown
        apply({ phase: 'unreadable' });
        return;
      }
      if (ownerRef.current !== undefined && ownerRef.current !== owner) {
        // another person now (review M1): nothing of the earlier person stays on the screen
        setDraft(EMPTY_DRAFT);
        setTriedWords(undefined);
        setOutcome(undefined);
      }
      ownerRef.current = owner;
      // a stored send is shown first (never resent by itself), even when the job is gone; read
      // the store NOW and only the owner's: a send that settled while this read ran is no longer
      // pending, and a send still in flight keeps its own outcome
      const still = store.get(requestId, owner);
      if (!sendingRef.current) setOutcome((current) => storedOutcome(current, still));
      // FIX-TECH-016 D-8: a finding kept in the offline queue is shown (and sent when online)
      const kept = offline.queue.get(requestId, owner);
      // what the page showed until now ended in another tab: that is said, and the job is read again
      if (sayIfEndedElsewhere()) return;
      // a replay of this job that finished before this screen was open (this tab, this session) is
      // shown once; a conflict or a refusal puts its words back in the form (memory only, MAJOR-1)
      const answered = offline.replayer.take(requestId, owner);
      if (answered !== undefined && kept === undefined) showReplay(answered);
      if (kept !== undefined) {
        setOutcome((current) =>
          current?.kind === 'queued' && current.operation.operation_id === kept.operation_id
            ? current
            : { kind: 'queued', operation: kept, initial: true },
        );
        if (isOnline() && !stoppedRef.current) void offline.replayer.replay();
      }
      stoppedRef.current = false;
      if (found.data.kind === 'absent') {
        apply({ phase: 'absent', ended: viewRef.current !== undefined });
        return;
      }
      const { workOrderId } = found.data;
      const read = await session.withRenewal(
        () => loadFindings(api, workOrderId, correlationId),
        isExpiredAnswer,
      );
      if (!latest()) return;
      if (!read.ok) {
        const state = classifyFailure(read.failure);
        reporter.report({ kind: 'error', name: 'load_failed', route, state, correlationId });
        apply({ phase: 'error', state, reference: read.failure.correlationId });
        return;
      }
      if (read.data.kind !== 'findings') {
        apply({ phase: read.data.kind });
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
      apply({ phase: 'ready', view });
    })();
  }, [
    api,
    session,
    reporter,
    requestId,
    attempt,
    store,
    valid,
    gate,
    offline,
    showReplay,
    sayIfEndedElsewhere,
  ]);

  // FIX-TECH-016 D-8: the replayer's answers for this job are shown, and the findings read again
  useEffect(
    () =>
      offline.replayer.onResult((heard: ReplayResult) => {
        const owner = ownerRef.current;
        if (!mounted.current || owner === undefined) return;
        if (heard.subjectId.toLowerCase() !== requestId.toLowerCase()) return;
        // taken, so it is shown once (not again when the screen is next opened)
        const result = offline.replayer.take(requestId, owner);
        if (result !== undefined) showReplay(result);
      }),
    [offline, requestId, showReplay],
  );

  // a replay heard that the account is refused, whichever job's finding it was sending: it holds for
  // this job too. The queued finding and its key stay on the device.
  useEffect(() => offline.replayer.onAccountRefused(refused), [offline, refused]);

  // FIX-TECH-016: the queued entry went away elsewhere (forgotten in another tab, cleared at sign-out)
  useEffect(
    () =>
      offline.queue.subscribe(() => {
        if (!mounted.current || sayIfEndedElsewhere()) return;
        // it ended on this page, which says so itself (an answer, or "Forget it")
        setOutcome((current) => {
          if (current?.kind !== 'queued') return current;
          const now = queuedOp();
          if (now === undefined) return undefined;
          // another one was kept in its place: that one is shown, so its buttons mean that one
          return now.operation_id === current.operation.operation_id
            ? current
            : { kind: 'queued', operation: now };
        });
      }),
    [offline, queuedOp, sayIfEndedElsewhere],
  );

  // the controls that had focus are gone once a result replaces them: focus moves to the result
  const focusKey = takesFocus(outcome)
    ? `${outcome?.kind ?? ''}:${outcome?.kind === 'settled' ? outcome.settled.kind : ''}:${String(focusTick)}`
    : '';
  useEffect(() => {
    if (focusKey !== '') focusRef.current?.focus();
  }, [focusKey]);

  /** The send the page shows: its buttons mean that one, never another stored since. */
  const shownKey = outcome?.kind === 'pending' ? outcome.intent.idempotencyKey : undefined;
  const shownQueued = outcome?.kind === 'queued' ? outcome.operation.operation_id : undefined;

  /** "Send now" on a queued finding: that one goes, never one kept in its place since (section 10). */
  const sendQueued = async ({ operation_id: id, owner_id: owner }: OfflineOperation) => {
    // the tap takes an earlier "Forget it" back, before anything is waited for
    offline.queue.takeBack(owner, id);
    const answers = await offline.replayer.replay([id]);
    if (!mounted.current || answers.some((answer) => answer.operationId === id)) return;
    const stands = offline.queue.standing(owner, id);
    if (stands === 'gone' || stands === 'missing') showStored(endedOf(id, owner));
    else if (stands === 'unsure')
      showStored(offline.replayer.wentOut(id) ? 'unconfirmed' : 'unchecked');
  };

  const handlers: FindingsHandlers = {
    edit: (next) => {
      setDraft(next);
      if (problem !== undefined && textProblem(next.text, MAX_DESCRIPTION) === undefined) {
        setProblem(undefined);
      }
    },
    save: () => {
      const view = viewRef.current;
      const owner = ownerRef.current;
      if (view === undefined || owner === undefined || refreshing) return;
      if (!view.canRecord || sendingRef.current) return;
      // FIX-TECH-008 review m2: the server's own count (code points), checked before anything is sent
      const issue = textProblem(draft.text, MAX_DESCRIPTION);
      if (issue !== undefined) {
        setProblem(issue);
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
      // FIX-TECH-016 D-5, D-6: one unresolved send per job, whether queued or sent without an answer
      // (section 10) and none whose end is not known, in either place, before a new send id is made
      const earlier = earlierTry(stores, requestId, owner, draft.text);
      const routed = routeSave({ online: isOnline(), earlier });
      if (routed.kind === 'pending') {
        announce({ kind: 'pending', intent: routed.intent });
        return;
      }
      if (routed.kind === 'blocked') {
        announce({ kind: 'queued', operation: routed.operation, blocked: true });
        return;
      }
      if (routed.kind === 'unchecked') {
        // the device cannot say whether a send of this job is kept: nothing new is, the words stay here
        say('unchecked');
        return;
      }
      if (routed.kind === 'ask') {
        setTriedWords(routed.sameWords ? draft.text : undefined);
        showStored(routed.sameWords ? 'earlier_try' : 'missing');
        return;
      }
      // this Save makes a finding of its own: what was said of an earlier one is over
      setTriedWords(undefined);
      if (routed.kind === 'queue') {
        // FIX-TECH-016 D-1: a finding is an allowlisted operation; offline, it is queued, not sent
        const queued = offline.queue.enqueue({
          type: 'service.record_finding',
          subjectId: requestId,
          ownerId: owner,
          entityId: view.workOrderId,
          payload: body,
        });
        if (queued.kind === 'refused') return;
        const after = shownAfterSave(queued, (op) =>
          offline.queue.standing(owner, op.operation_id),
        );
        if (after.kind === 'words_stay') {
          // not known to be kept, sent or forgotten: the words are still in the form
          if (after.say === 'missing') {
            // these very words: a second send of them is the person's own decision
            setTriedWords(draft.text);
            showStored('earlier_try');
          } else say(after.say);
          return;
        }
        clearNotice();
        if (!after.blocked)
          reporter.report({
            kind: 'funnel',
            name: 'offline_operation_queued',
            route,
            correlationId: after.operation.correlation_id,
          });
        if (after.empties) setDraft(EMPTY_DRAFT);
        // review MINOR-4: blocked, another tab queued one for this job meanwhile; the new words stay
        announce({
          kind: 'queued',
          operation: after.operation,
          ...(after.blocked ? { blocked: true } : {}),
        });
        if (after.unproven) say('unproven');
        return;
      }
      const begun = store.begin(requestId, owner, view.workOrderId, 'record', body);
      if (begun.kind === 'unreadable') {
        say('unchecked');
        return;
      }
      if (begun.kind === 'blocked') {
        // another send of this job is unresolved on this device: show it, send nothing new
        const pending = held();
        if (pending !== undefined) announce({ kind: 'pending', intent: pending });
        else showStored('missing');
        return;
      }
      void run(begun.intent);
    },
    saveAsNew: () => {
      const owner = ownerRef.current;
      if (owner === undefined || refreshing || sendingRef.current) return;
      recordAsNew(stores, requestId, owner, draft.text);
      setTriedWords(undefined);
      // the same checks as every Save: one that waits after all is shown, and nothing new is made
      handlers.save();
    },
    accept: () => {
      const view = viewRef.current;
      const owner = ownerRef.current;
      if (view === undefined || owner === undefined || refreshing) return;
      if (!view.canAccept || sendingRef.current) return;
      // FIX-TECH-016 D-9: accepting is not an allowlisted operation: offline, nothing is sent or kept
      if (routeAccept(isOnline()) === 'refuse_offline') {
        announce({ kind: 'settled', settled: { kind: 'accept_offline' } });
        return;
      }
      const body: AcceptBody = { expected_version: view.version };
      const begun = store.begin(requestId, owner, view.workOrderId, 'accept', body);
      if (begun.kind === 'unreadable') {
        say('unchecked');
        return;
      }
      if (begun.kind === 'blocked') {
        const other = held();
        if (other !== undefined) announce({ kind: 'pending', intent: other });
        else showStored('missing');
        return;
      }
      void run(begun.intent);
    },
    // "Check with Fixora" / "Try again": the same stored key and body, so the server returns the prior result
    check: () => {
      // FIX-TECH-016: "Send now" on a queued finding asks the replayer (the same key and body)
      const waiting = queuedOp();
      const mine = stillStored(held(), shownKey);
      if (waiting !== undefined && waiting.operation_id === shownQueued) {
        void sendQueued(waiting);
      } else if (mine !== undefined) {
        store.takeBack(mine.ownerId, mine.idempotencyKey);
        void run(mine);
      } else showStored(endedOf(shownQueued ?? shownKey, ownerRef.current));
    },
    // the person may drop their own stored send; it undoes nothing on the server
    forget: () => {
      // Part 2 D-5: after "Forget it" nothing is reported until the person changes the words
      unsent.release();
      const kept = queuedOp();
      if (kept !== undefined && kept.operation_id === shownQueued) {
        if (!offline.queue.forget(kept.operation_id, kept.owner_id)) {
          // the device refused the removal, or cannot say: it is still kept and would still be sent
          const stands = offline.queue.standing(kept.owner_id, kept.operation_id);
          showStored(refusedForget(stands) === 'kept' ? 'kept_waiting' : 'not_seen');
          return;
        }
        if (draft.text.trim() === '') setDraft(draftOfQueued(kept));
        const ended = endedOf(kept.operation_id, kept.owner_id);
        if (ended !== undefined) {
          // another tab was first: what Fixora has of it is not known here
          showStored(ended);
          return;
        }
        clearNotice();
        announce(undefined);
        reread();
        return;
      }
      const mine = stillStored(held(), shownKey);
      if (mine === undefined) {
        showStored(endedOf(shownQueued ?? shownKey, ownerRef.current));
        return;
      }
      if (!store.forget(requestId, mine.idempotencyKey, mine.ownerId)) {
        // the device refused the removal, or cannot say: the send is still kept, and the page says so
        showStored(refusedForget(store.standing(mine.ownerId, mine.idempotencyKey)));
        return;
      }
      if (mine.action === 'record' && draft.text.trim() === '') {
        setDraft({ text: (mine.body as FindingBody).description, correcting: null });
      }
      const ended = endedOf(mine.idempotencyKey, mine.ownerId);
      if (ended !== undefined) {
        showStored(ended);
        return;
      }
      clearNotice();
      announce(undefined);
      reread();
    },
    reload: () => {
      setScreen({ phase: 'loading' });
      setAttempt((n) => n + 1);
      // the brief too: what it said earlier does not outlive a job the server no longer shows
      rereadBrief();
    },
  };

  // The brief read before the server stopped showing the job does not come back with the next screen,
  // whatever that screen is (a failed read, too): it is read again, and only that answer is shown.
  const hidden = hidesBrief(screen);
  if (hidden !== wasHidden) {
    setWasHidden(hidden);
    if (!hidden) rereadBrief();
  }
  const shown = besideBrief(screen, brief.result);
  return (
    <>
      {sendNotice}
      <FindingsBody
        screen={shown}
        draft={draft}
        outcome={
          outcome?.kind === 'queued'
            ? {
                ...outcome,
                stands: offline.queue.standing(
                  outcome.operation.owner_id,
                  outcome.operation.operation_id,
                ),
              }
            : outcome
        }
        handlers={handlers}
        problem={problem}
        focusRef={focusRef}
        inputRef={inputRef}
        refreshing={refreshing}
        triedBefore={triedWords !== undefined && sameWords(triedWords, draft.text)}
      />
      {shown.phase === 'ready' && scopeHref !== undefined ? (
        <p>
          {/* FIX-TECH-008 D-1: from the findings to the job's scope */}
          <Link href={scopeHref} data-testid="findings-scope-link">
            Go to the scope of work
          </Link>
        </p>
      ) : null}
      {hidesBrief(shown) ? null : (
        <AiHypothesis
          answer={brief.result.phase === 'success' ? brief.result.data : undefined}
          failed={brief.result.phase === 'error'}
          requestId={requestId}
        />
      )}
      {BACK}
    </>
  );
}
