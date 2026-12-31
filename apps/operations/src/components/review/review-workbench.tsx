'use client';

import type { HumanReviewQueueEntry } from '@fixora/api-client';
import { hasJustArrived } from '@fixora/staff-shell';
import Link from 'next/link';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';

import { useServices } from '../../lib/app-context';
import { nothingFocused } from '../../lib/use-confirm-focus';
import { type ReviewOffer, reviewOffer } from '../../lib/review/offer';
import type { Refusal } from '../../lib/review/refusals';
import type { ReviewDeps } from '../../lib/review/review-api';
import { useReviewDeps, useReviewLists } from '../../lib/review/use-review-data';
import { ShellContext, useShell } from '../../lib/shell-context';
import { OfflineNotice } from '../offline-notice';
import {
  CompleteAction,
  ConcludeAction,
  type LastSend,
  OtherWay,
  SafetyCloseAction,
  SendBackAction,
  StartAction,
  TakeOverAction,
  hasTyped,
} from './action-forms';
import { EvidencePanel } from './evidence-panel';
import { holdLabels, shortRef, startedBy } from './labels';
import { ReviewNotice } from './review-notice';
import { SafetyAnswersPanel } from './safety-answers';
import { DoneHere, type DoneMessage, Empty, Fact, Loading, When } from '../blocks';
import { PageHead, RefreshButton } from '../page-head';
import { useSecondFactor } from '../use-second-factor';

/**
 * The workbench of one review (FIX-OPSW-005 D3). There is no single-review read, so the review is
 * found in the queue read; one that is not there is closed or does not exist. The actions shown are
 * the ones `reviewOffer` derives from the server's own fields for the person looking; the rest are
 * not offered, and a plain statement says why.
 */

const WHY_READ_ONLY = {
  another_reviewer:
    'Another reviewer started this review. Only the reviewer a review names can close or conclude it.',
  user_unknown: 'Your account could not be matched to this review, so no action is offered.',
} as const;

const WHY_RESULT_NOT_OFFERED = {
  upload_in_progress:
    'A written result is not offered: an upload is still arriving. You may wait for it, or ask for more evidence (Fixora refuses that once its limit is reached).',
  no_usable_media:
    'A written result is not offered: the case has no verified, processed upload to stand a result on. You may ask for more evidence (Fixora refuses it once its limit is reached) or close the case with safety guidance.',
} as const;

/**
 * What the person did here last, on a page whose forms are gone: a command still under way, and the
 * answer it got, also when that comes after the forms went. Whether typed text was sent or recorded
 * is not said: the page knows only of its last command, and nothing of one sent before it was opened.
 */
export function LastStep({
  last,
  running: underWay,
  notice,
  typed,
}: {
  readonly last: LastSend | undefined;
  /** How many commands of this page still wait for an answer. */
  readonly running: number;
  readonly notice: Refusal | undefined;
  readonly typed: boolean;
}) {
  // the button goes when it is pressed, so the focus stays on this part of the page
  const part = useRef<HTMLDivElement>(null);
  const running = last?.running === true;
  if (!running && notice === undefined && !typed) return null;
  return (
    <div
      ref={part}
      role="group"
      aria-label="What you did last"
      tabIndex={-1}
      data-testid="last-step"
    >
      {running ? <Loading>What you confirmed was sent. Waiting for the answer.</Loading> : null}
      {running || notice === undefined ? null : (
        <ReviewNotice refusal={notice} reads="unsaid" noForm="send" />
      )}
      {!running && last !== undefined && notice?.effect === 'retry' ? (
        <p>
          <button
            type="button"
            className="secondary"
            onClick={() => {
              part.current?.focus();
              last.again();
            }}
          >
            Send the same again
          </button>{' '}
          If Fixora already has it, it is not recorded twice.
        </p>
      ) : null}
      {!running && underWay > 0 ? (
        <Loading>Something else you confirmed was sent too. Waiting for its answer.</Loading>
      ) : null}
      {typed && !running ? (
        <p data-testid="typed-not-shown">What you typed is no longer shown here.</p>
      ) : null}
    </div>
  );
}

/**
 * The screen is back after the code. The button of "Enter the code" is gone, so the focus goes to the
 * button of the command that was refused for it, or to the page's heading when there is none to press.
 */
function focusAfterCode(command: string): void {
  if (!nothingFocused() && !hasJustArrived()) return;
  // the take-over is the start operation, in a panel of its own
  const panels = command === 'start' ? ['start', 'take-over'] : [command.replace('_', '-')];
  for (const panel of panels) {
    const button = document.querySelector<HTMLElement>(`[data-action="${panel}"] > button`);
    button?.focus();
    if (button !== null && document.activeElement === button) return;
  }
  const heading = document.querySelector<HTMLElement>('main h1');
  if (heading === null) return;
  heading.tabIndex = -1;
  heading.focus();
}

/** Kept beside the drafts for the code screen: no command was refused, a read was. */
const NO_COMMAND = 'none';

/**
 * The case left the review while a person looked at it: said once for the page, in place of its parts,
 * with the way on. The button that found it out is gone, so the way on takes a focus that was lost.
 */
function LeftReview({
  refusal,
  children,
}: {
  readonly refusal: Refusal;
  readonly children: ReactNode;
}) {
  const wayOn = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    if (document.activeElement === null || document.activeElement === document.body)
      wayOn.current?.focus();
  }, []);
  return (
    <>
      <ReviewNotice refusal={refusal} reads="unsaid" />
      {children}
      <p>
        <Link ref={wayOn} href="/ops/ai-review" data-testid="left-review-way-on">
          Back to the queue
        </Link>
      </p>
    </>
  );
}

export function ReviewWorkbench({ reviewId }: { readonly reviewId: string }) {
  const { state, refresh, busy, offline } = useReviewLists({ withHeld: false });
  const deps = useReviewDeps();
  const { drafts, reporter } = useServices();
  const shell = useShell();
  const { userId } = shell;
  const [done, setDone] = useState<DoneMessage | undefined>(undefined);
  const [notice, setNotice] = useState<Refusal | undefined>(undefined);
  const [left, setLeft] = useState<Refusal | undefined>(undefined);
  const [last, setLast] = useState<LastSend | undefined>(undefined);
  const [running, setRunning] = useState(0);
  // told once when a command goes and once when its answer is there
  const onSend = useCallback((next: LastSend | undefined) => {
    setRunning((count) => count + (next?.running === true ? 1 : -1));
    setLast(next);
  }, []);
  const code = useSecondFactor(refresh, setNotice);
  const blockedByCode = code.onBlock;
  const onBlock = useCallback(
    (refusal: Refusal) => {
      if (refusal.id !== 'not_under_review') {
        blockedByCode(refusal);
        return;
      }
      setLeft(refusal);
      refresh();
    },
    [blockedByCode, refresh],
  );

  useEffect(() => {
    reporter.report({ kind: 'funnel', name: 'case_opened', route: '/ops/ai-review' });
  }, [reporter]);

  // the missing second factor shows its own screen, from the first read or from a re-read (AC-13)
  const listRefusal =
    state.phase === 'failed' ? state.refusal : state.phase === 'ready' ? state.stale : undefined;
  const codeNeeded = code.needed(listRefusal);
  // the gate may ask for the code in place of the whole page: what was refused is kept with the drafts
  const refusedKey = `review-${reviewId}:refused-for-code`;
  const lastCommand = last?.command ?? drafts.get(refusedKey);
  const askingCode = codeNeeded !== undefined;
  const reading = busy || state.phase === 'loading';
  useEffect(() => {
    if (askingCode) {
      drafts.set(refusedKey, lastCommand ?? NO_COMMAND);
      return;
    }
    const refused = drafts.get(refusedKey);
    if (refused === undefined || reading) return;
    drafts.delete(refusedKey);
    focusAfterCode(refused);
  }, [askingCode, drafts, lastCommand, reading, refusedKey]);
  if (codeNeeded !== undefined) return codeNeeded;

  const entry =
    state.phase === 'ready'
      ? state.lists.reviews.find((item) => item.review_id === reviewId)
      : undefined;

  if (done !== undefined) {
    return (
      <>
        <PageHead title="AI review" back={{ href: '/ops/ai-review', label: 'Back to the queue' }} />
        {/* the review ended here: the button that ended it is gone */}
        <DoneHere message={done} settled />
      </>
    );
  }

  const lastStep = (
    <LastStep last={last} running={running} notice={notice} typed={hasTyped(drafts, reviewId)} />
  );
  const readWithoutForm = entry === undefined || left !== undefined ? 'read' : undefined;

  return (
    <>
      <PageHead
        title={`AI review ${shortRef(reviewId)}`}
        lead="Look at the evidence, then decide what happens to the case."
        back={{ href: '/ops/ai-review', label: 'Back to the queue' }}
        state={
          entry === undefined || left !== undefined
            ? undefined
            : entry.status === 'REQUESTED'
              ? 'Waiting'
              : 'In progress'
        }
      >
        <RefreshButton
          busy={busy}
          failed={
            state.phase === 'failed' || (state.phase === 'ready' && state.stale !== undefined)
          }
          onRefresh={() => {
            shell.retryAccess?.();
            setLeft(undefined);
            refresh();
          }}
        />
      </PageHead>
      {offline ? (
        <OfflineNotice>
          {readWithoutForm === undefined
            ? 'Actions are switched off; the review is read again when you are back online. What you typed is kept.'
            : 'The review is read again when you are back online.'}
        </OfflineNotice>
      ) : null}
      {state.phase === 'loading' ? <Loading>Reading the review.</Loading> : null}
      {state.phase === 'failed' ? (
        <ReviewNotice refusal={state.refusal} reads="unsaid" noForm="read" />
      ) : null}
      {state.phase === 'ready' && state.stale !== undefined ? (
        <ReviewNotice refusal={state.stale} reads="unsaid" noForm={readWithoutForm} />
      ) : null}
      {left !== undefined ? <LeftReview refusal={left}>{lastStep}</LeftReview> : null}
      {state.phase === 'ready' && entry === undefined && left === undefined ? (
        <>
          <Empty icon="search" testId="not-in-queue" announced>
            This review is not in the queue: it may be closed, or it does not exist.
          </Empty>
          {lastStep}
        </>
      ) : null}
      {entry !== undefined && deps !== undefined && left === undefined ? (
        <ShellContext.Provider
          value={{
            ...shell,
            staleLists: (state.phase === 'ready' && state.stale !== undefined) || offline,
            readFailed: state.phase === 'ready' && state.stale !== undefined,
            readingAgain: busy,
          }}
        >
          <WorkbenchBody
            entry={entry}
            userId={userId}
            onDone={(message) => {
              drafts.clearScope(`review-${entry.review_id}`);
              setDone({ text: message });
              refresh();
            }}
            onRefetch={refresh}
            onBlock={onBlock}
            onNotice={setNotice}
            onSend={onSend}
            notice={notice}
            lastCommand={lastCommand}
            deps={deps}
          />
        </ShellContext.Provider>
      ) : null}
    </>
  );
}

/** The line above the actions of a case held for a person, derived from what is actually offered. */
export function heldIntro(offer: Extract<ReviewOffer, { kind: 'held_for_person' }>): string {
  if (offer.result.offered)
    return 'This case is held for a person. You may write the result, or ask for more evidence.';
  return offer.safetyClose === true
    ? 'This case is held for a person and cannot be given a written result yet. You may ask for more evidence, or close the case.'
    : 'This case is held for a person and cannot be given a written result while an upload is arriving. You may wait, or ask for more evidence.';
}

export function WorkbenchBody({
  entry,
  userId,
  deps,
  onDone,
  onRefetch,
  onBlock,
  onNotice,
  onSend,
  notice,
  lastCommand,
}: {
  readonly entry: HumanReviewQueueEntry;
  readonly userId: string | undefined;
  readonly deps: ReviewDeps;
  readonly onDone: (message: string) => void;
  readonly onRefetch: () => void;
  readonly onBlock: (refusal: Refusal) => void;
  readonly onNotice: (refusal: Refusal | undefined) => void;
  readonly onSend: (last: LastSend | undefined) => void;
  readonly notice: Refusal | undefined;
  /** The last command of this page; it outlives this part of it, which the code screen replaces. */
  readonly lastCommand?: string | undefined;
}) {
  const offer = reviewOffer(entry, userId);
  const props = { entry, deps, onDone, onRefetch, onBlock, onNotice, onSend };
  const sendBack = (wayOn = false) => (
    <OtherWay
      entry={entry}
      summary="Not enough evidence? Ask the household for more"
      fields={['send-back-notes']}
      used={lastCommand === 'send_back'}
      wayOn={wayOn}
    >
      <SendBackAction {...props} />
    </OtherWay>
  );
  return (
    <>
      <SafetyAnswersPanel entry={entry} deps={deps} onBlock={onBlock} />
      <div className="bench">
        <div className="bench-facts">
          <section className="card" aria-labelledby="facts-title" data-section="facts">
            <h2 id="facts-title">The review</h2>
            <dl className="facts">
              <Fact label="Status">{entry.status === 'REQUESTED' ? 'Waiting' : 'In progress'}</Fact>
              <Fact label="Case">{shortRef(entry.diagnostic_case_id)}</Fact>
              <Fact label="Waiting since">
                <When iso={entry.requested_at} />
              </Fact>
              <Fact label="Started by">{startedBy(entry.reviewer_user_id, userId)}</Fact>
              <Fact label="Why it needs a person">{holdLabels(entry)}</Fact>
              <Fact label="Safety escalation recorded">
                {entry.safety_escalation_recorded ? 'Yes' : 'No'}
              </Fact>
              <Fact label="Usable uploads" testId="usable-count">
                {entry.usable_media_count}
              </Fact>
              <Fact label="Uploads still arriving" testId="arriving-count">
                {entry.uploads_in_progress_count}
              </Fact>
              <Fact label="Times sent back for more evidence">{entry.evidence_returns_used}</Fact>
            </dl>
          </section>
        </div>
        <div className="bench-main">
          <p className="notice" data-testid="not-shown-yet">
            The model output and the property context are not available to a reviewer yet. Decide
            from the evidence and the safety questions on this page.
          </p>
          <EvidencePanel caseId={entry.diagnostic_case_id} deps={deps} onBlock={onBlock} />
          <section className="card deeds" aria-labelledby="actions-title" data-section="actions">
            <h2 id="actions-title">What you can do</h2>
            {notice === undefined ? null : <ReviewNotice refusal={notice} />}
            {offer.kind === 'none' ? (
              <p className="nothing-yet">No action is offered for this review.</p>
            ) : null}
            {offer.kind === 'read_only' ? (
              <>
                <p data-testid="read-only">{WHY_READ_ONLY[offer.why]}</p>
                {offer.why === 'another_reviewer' ? <TakeOverAction {...props} /> : null}
              </>
            ) : null}
            {offer.kind === 'start' ? <StartAction {...props} /> : null}
            {offer.kind === 'safety_close_only' ? (
              <>
                <p data-testid="safety-only">
                  {offer.why === 'escalation_recorded'
                    ? 'A safety escalation is recorded for this case.'
                    : 'The safety check refused this case.'}{' '}
                  It cannot be given a result or sent back for more evidence, and it is never sent
                  to AI. It ends only in a safety close.
                </p>
                <SafetyCloseAction {...props} />
              </>
            ) : null}
            {offer.kind === 'held_for_person' ? (
              <>
                <p data-testid="held-intro">{heldIntro(offer)}</p>
                {offer.result.offered ? (
                  <ConcludeAction {...props} />
                ) : (
                  <p data-testid="result-not-offered">{WHY_RESULT_NOT_OFFERED[offer.result.why]}</p>
                )}
                {/* one place whatever is offered above, so that it is never built anew under a person */}
                {sendBack(!offer.result.offered && offer.result.why === 'no_usable_media')}
                {offer.safetyClose === true ? (
                  <OtherWay
                    entry={entry}
                    summary="Close the case instead"
                    fields={['guidance-id', 'guidance-version']}
                    used={lastCommand === 'safety_close'}
                  >
                    <SafetyCloseAction {...props} heldForPerson />
                  </OtherWay>
                ) : null}
              </>
            ) : null}
            {offer.kind === 'ordinary' ? (
              <>
                <CompleteAction {...props} />
                {sendBack()}
              </>
            ) : null}
          </section>
        </div>
      </div>
    </>
  );
}
