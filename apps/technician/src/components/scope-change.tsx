'use client';

import { type ClientState, classifyFailure, createCorrelation } from '@fixora/api-client';
import Link from 'next/link';
import {
  type ReactNode,
  type Ref,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

import { useMountBinding, useServices } from '../lib/app-context';
import { isRequestId } from '../lib/brief';
import { isOnline } from '../lib/connectivity';
import { findWorkOrder } from '../lib/findings';
import {
  EMPTY_PRICE_DRAFT,
  PRICE_REFUSED_TITLE,
  belowMinimumWords,
  draftFromPrice,
  isEmptyPriceDraft,
  type PriceDraft,
  readPriceEntry,
} from '../lib/price-entry';
import { jobSendRefusal, ownerAllows } from '../lib/owner';
import { type ReadGate, createReadGate } from '../lib/read-gate';
import {
  type AccountRefusal,
  accountRefusalOf,
  isAccountRefusal,
  isReadRefusal,
} from '../lib/refusal';
import { ROUTES, scopePath } from '../lib/routes';
import { MAX_WORK_DESCRIPTION } from '../lib/scope';
import {
  type ChangeStatus,
  type ChangeView,
  type NamedField,
  type RecordedPathView,
  type ScopeChangeAnswer,
  type ScopeChangeSettled,
  type ScopeChangeView,
  CHANGE_POLL_INTERVAL_MS,
  decisionNews,
  isRequestRefusal,
  loadScopeChange,
  pollsNow,
  resolvesChange,
  sendScopeChangeIntent,
  settlePath,
  settleRequest,
  startChangePoll,
} from '../lib/scope-change';
import {
  type PathBody,
  type PathChoice,
  type RequestBody,
  type ScopeChangeIntent,
  type ScopeChangeIntentStore,
  deviceScopeChangeIntentStore,
} from '../lib/scope-change-intents';
import { type TextProblem, textProblem } from '../lib/text-bound';
import { whenHere } from '../lib/time';
import { isExpiredAnswer } from '../lib/use-load';
import { type Confirming, confirmedBody, reviewDraft, stillNamed } from '../lib/confirm-state';
import { NotForRelease, PriceFields, PriceLines, VersionPrice } from './price-fields';
import { keptSend, refusedForget } from '../lib/kept-sends';
import { endedElsewhere, stillStored, storedOutcome } from '../lib/shown-send';
import type { AbandonStage } from '../lib/telemetry/abandonment';
import { useHoldsUnsent } from '../lib/telemetry/use-holds-unsent';
import { StateView } from './state-view';
import { type SendNoticeKind, useSendNotice } from './send-notice';

/**
 * The scope-change screen (FIX-TECH-009). The job's changes as Service Execution holds them, the
 * homeowner's decision on each as the server's word says it, the form that requests a change
 * (offered exactly when the server says `can_request_scope_change`), and after a rejection the form
 * that records what happens next (offered exactly when the server says `can_record_rejection_path`),
 * with the recorded path and whether a person at Fixora confirmed it. Every answer is the server's;
 * the words being written are kept on every refusal and unknown outcome; a stale version shows what
 * Fixora holds now beside the unsent words and is never resent by itself (D-9). Nothing is queued
 * offline (D-7). FIX-TECH-021: a change carries its price (D-6), reviewed in place before anything
 * is sent (D-7), offered on the server's priced statement only; each version shows its price (D-9).
 */

/** The proposed scope words being written. In memory only (D-7: a proposal may be drafted offline). */
export interface Draft {
  readonly text: string;
  /** FIX-TECH-021 D-6: the new price as typed. */
  readonly price: PriceDraft;
}
const EMPTY_DRAFT: Draft = Object.freeze({ text: '', price: EMPTY_PRICE_DRAFT });

/** FIX-TECH-021 D-7: the in-place confirmation of a change (`lib/confirm-state.ts`). */
export type { Confirming };
const readNow = (view: ScopeChangeView) =>
  ({
    workOrderId: view.scope.workOrderId,
    version: view.scope.version,
    offered: view.canRequest,
  }) as const;

export type Screen =
  | { readonly phase: 'loading' }
  | { readonly phase: 'error'; readonly state: ClientState; readonly reference: string }
  /** The person's own lists name no work order of this job (one answer for every reason). */
  | { readonly phase: 'absent' }
  /** The scope read was refused (403 or 404: one answer, no reason claimed). */
  | { readonly phase: 'refused' }
  /** The server answered with a body this app cannot show safely. */
  | { readonly phase: 'unreadable' }
  | { readonly phase: 'ready'; readonly view: ScopeChangeView };

/** The device said it was offline at the tap: nothing was stored or sent (D-7: never queued). */
export type LocalSettled = { readonly kind: 'request_offline' } | { readonly kind: 'path_offline' };
export type Settled = ScopeChangeSettled | LocalSettled;

export type Outcome =
  | { readonly kind: 'sending'; readonly action: 'request' | 'path' }
  /** A stored send whose answer is not known (or that Fixora said it could not take). */
  | {
      readonly kind: 'pending';
      readonly intent: ScopeChangeIntent;
      readonly notTaken?: boolean;
      /** An answer this app could not read; its support reference, the key kept. */
      readonly reference?: string;
      /** Found on load: it does not take focus. */
      readonly initial?: boolean;
    }
  | {
      readonly kind: 'settled';
      readonly settled: Settled;
      /** The support reference of the answer, shown with a conflict (Client Standard section 26). */
      readonly reference?: string;
    };

export interface ChangeHandlers {
  readonly edit: (draft: Draft) => void;
  readonly copyCurrent: () => void;
  readonly choose: (choice: PathChoice) => void;
  /** FIX-TECH-021 D-7: checks the words and the price and opens the confirm state; sends nothing. */
  readonly review: () => void;
  /** "Not now": closes the confirm state; sends nothing. */
  readonly cancel: () => void;
  /** "Yes": the one confirmed send of what the confirm state names. */
  readonly request: () => void;
  readonly record: () => void;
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

/** D-4: the server's word on each change, in plain words (display only; never a gate). */
export const STATUS_TEXT: Readonly<Record<ChangeStatus, string>> = Object.freeze({
  waiting: "Waiting for the homeowner's decision",
  approved: 'Approved by the homeowner',
  rejected: 'Rejected by the homeowner',
});

const CHOICE_TEXT: Readonly<Record<PathChoice, string>> = Object.freeze({
  RESUME: 'Continue the work under the current approved scope',
  CANCEL: 'Stop the job',
});

/**
 * Every refusal says what THIS request did (nothing), never what the job's state is: another tab,
 * device or person may have changed the job, which is read again and shown as Fixora holds it.
 */
export const SETTLED_TITLES: Readonly<Record<Settled['kind'], string>> = Object.freeze({
  requested: 'Change requested. Fixora recorded it.',
  request_forbidden: 'Fixora did not let you request this change',
  request_pending: 'Another change is already waiting for a decision',
  request_conflict: 'The job changed, so this request saved nothing',
  request_invalid: 'Fixora did not accept this change as written',
  request_key_reused: 'This request saved nothing',
  request_below_minimum: 'This price is too low for this job',
  request_minimum_unusable: 'Fixora cannot take a price for this job right now',
  request_not_delivered: 'Fixora could not take your change right now',
  request_unconfirmed: 'We could not confirm whether your change was saved',
  request_failed: 'We could not confirm whether your change was saved',
  request_offline: 'You are offline, so nothing was sent',
  path_recorded: 'Your choice is recorded. Fixora recorded it.',
  path_forbidden: 'Fixora did not let you record this choice',
  path_changed: 'This request recorded nothing',
  path_invalid: 'Fixora did not accept this choice',
  path_key_reused: 'This request recorded nothing',
  path_not_delivered: 'Fixora could not take your choice right now',
  path_unconfirmed: 'We could not confirm whether your choice was recorded',
  path_failed: 'We could not confirm whether your choice was recorded',
  path_offline: 'You are offline, so nothing was sent',
});

const SETTLED_BODIES: Readonly<Record<Settled['kind'], string>> = Object.freeze({
  requested:
    'The change is shown below as Fixora holds it. Work on the change may not start until the homeowner approves it; Fixora does not say when the homeowner will answer.',
  request_forbidden:
    'Nothing was saved. Fixora does not say why here. If you think this is wrong, contact your company or Fixora.',
  request_pending:
    'Nothing was saved: only one change can wait for a decision at a time. The waiting change is shown below; your words are kept.',
  request_conflict:
    'Nothing was saved by this request and nothing was merged. What Fixora holds now is shown below beside your words, which were not sent again.',
  request_invalid: 'Nothing was saved. Your words are kept below.',
  request_key_reused:
    'Nothing was saved by this request. What Fixora holds now is shown below beside your words.',
  // said with the amount, by `belowMinimumWords`
  request_below_minimum: '',
  request_minimum_unusable:
    'The lowest price for this job needs a correction by Fixora, so nothing was saved. Your words and amounts are kept below. Tell your company or Fixora; sending it again now gives the same answer.',
  request_not_delivered: 'It was not saved. Try again in a moment; your words are kept.',
  request_unconfirmed:
    'It may or may not have been saved. Checking with Fixora sends the same change again and cannot request it twice.',
  request_failed:
    'The last answer from Fixora does not say whether it was taken, so it may or may not have been saved. Checking with Fixora sends the same change again and cannot request it twice.',
  request_offline:
    'A change is requested only while Fixora can check it, so it is never kept to send later. Your words are kept below; request it again once you are connected.',
  path_recorded:
    'Nothing changes on this job until a person at Fixora confirms your choice. Your choice is shown below as Fixora holds it.',
  path_forbidden:
    'Nothing was recorded. Fixora does not say why here. If you think this is wrong, contact your company or Fixora.',
  path_changed:
    'Nothing was recorded by this request. The job is shown below as Fixora holds it now.',
  path_invalid: 'Nothing was recorded by this request.',
  path_key_reused:
    'Nothing was recorded by this request. The job is shown below as Fixora holds it now.',
  path_not_delivered: 'Nothing was recorded by this request. Try again in a moment.',
  path_unconfirmed:
    'It may or may not have been recorded. Checking with Fixora sends the same choice again and cannot record it twice.',
  path_failed:
    'The last answer from Fixora does not say whether it was taken, so it may or may not have been recorded. Checking with Fixora sends the same choice again and cannot record it twice.',
  path_offline: 'Nothing was kept to send later. Record your choice again once you are connected.',
});

const FIELD_WORDS: Readonly<Record<NamedField, string>> = Object.freeze({
  work_description: 'the changed scope of work (the text)',
  price: 'the price',
  price_total: 'the total of the price',
  price_line: 'an amount of the price',
});

/** Review MINOR-4 (D-10): a refusal that named the price gets the price title and the marker. */
const refusedPrice = (settled: Settled): boolean =>
  settled.kind === 'request_invalid' && settled.fields.some((f) => f !== 'work_description');
const settledTitle = (settled: Settled): string =>
  refusedPrice(settled) ? PRICE_REFUSED_TITLE : SETTLED_TITLES[settled.kind];

/** What the persistent live region says; empty while nothing has changed yet. */
export function announcementOf(outcome: Outcome | undefined): string {
  if (outcome === undefined) return '';
  if (outcome.kind === 'sending') {
    return outcome.action === 'path'
      ? 'Recording your choice. It is not recorded yet.'
      : 'Requesting your change. It is not saved yet.';
  }
  if (outcome.kind === 'pending') {
    if (outcome.initial === true) return '';
    const path = outcome.intent.action === 'path';
    if (outcome.notTaken === true) {
      return path
        ? 'Fixora could not take your choice right now. Nothing was recorded by this request.'
        : 'Fixora could not take your change right now. It was not saved.';
    }
    return path
      ? 'We could not confirm whether your choice was recorded. It may or may not have been recorded.'
      : 'We could not confirm whether your change was saved. It may or may not have been saved.';
  }
  return settledTitle(outcome.settled);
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
      data-change-state={kind}
      data-testid="change-result"
      aria-labelledby="change-result-heading"
      tabIndex={-1}
      ref={focusRef}
    >
      <h2 id="change-result-heading">{title}</h2>
      {children}
    </section>
  );
}

function pendingKind(outcome: Extract<Outcome, { kind: 'pending' }>): Settled['kind'] {
  const notTaken = outcome.notTaken === true;
  const unread = outcome.reference !== undefined;
  if (outcome.intent.action === 'path') {
    return notTaken ? 'path_not_delivered' : unread ? 'path_failed' : 'path_unconfirmed';
  }
  return notTaken ? 'request_not_delivered' : unread ? 'request_failed' : 'request_unconfirmed';
}

function OutcomeView({
  outcome,
  handlers,
  focusRef,
}: {
  readonly outcome: Outcome;
  readonly handlers: ChangeHandlers;
  readonly focusRef?: Ref<HTMLElement> | undefined;
}) {
  if (outcome.kind === 'sending') {
    return outcome.action === 'path' ? (
      <Result kind="path_sending" title="Recording your choice" focusRef={focusRef}>
        <p>It is not recorded yet.</p>
      </Result>
    ) : (
      <Result kind="request_sending" title="Requesting your change" focusRef={focusRef}>
        <p>It is not saved yet.</p>
      </Result>
    );
  }
  if (outcome.kind === 'pending') {
    const kind = pendingKind(outcome);
    const { intent } = outcome;
    return (
      <Result kind={kind} title={SETTLED_TITLES[kind]} focusRef={focusRef}>
        <p>{SETTLED_BODIES[kind]}</p>
        {intent.action === 'path' ? (
          <p data-testid="path-sent">You chose: {CHOICE_TEXT[(intent.body as PathBody).choice]}.</p>
        ) : (
          <>
            <p>You sent:</p>
            <blockquote className="change-text" data-testid="change-sent-text">
              {(intent.body as RequestBody).work_description}
            </blockquote>
          </>
        )}
        <p>
          <button type="button" onClick={handlers.check} data-testid="change-check">
            {outcome.notTaken === true ? 'Try again' : 'Check with Fixora'}
          </button>{' '}
          <button type="button" onClick={handlers.forget} data-testid="change-forget">
            Forget it on this device
          </button>
        </p>
        {outcome.reference === undefined ? null : (
          <p>
            Support reference: <code data-testid="support-reference">{outcome.reference}</code>
          </p>
        )}
        <p className="notice">
          Forgetting it removes it from this device only. If Fixora already took it, it stays done.
        </p>
      </Result>
    );
  }
  const { settled } = outcome;
  return (
    <Result kind={settled.kind} title={settledTitle(settled)} focusRef={focusRef}>
      {settled.kind === 'request_below_minimum' ? (
        <p data-testid="change-below-minimum">{belowMinimumWords(settled)}</p>
      ) : (
        <p>{SETTLED_BODIES[settled.kind]}</p>
      )}
      {settled.kind === 'request_invalid' && settled.fields.length > 0 ? (
        <p data-testid="change-invalid-fields">
          Fixora named what it did not accept:{' '}
          {settled.fields.map((f) => FIELD_WORDS[f]).join(', ')}.
          {settled.fields.some((f) => f !== 'work_description')
            ? ' Your amounts are kept below.'
            : null}
        </p>
      ) : null}
      {refusedPrice(settled) ? <NotForRelease testId="change-refused-not-for-release" /> : null}
      {settled.kind === 'request_failed' || settled.kind === 'path_failed' ? (
        <p>
          Support reference: <code data-testid="support-reference">{settled.reference}</code>
        </p>
      ) : null}
    </Result>
  );
}

function When({ at }: { readonly at: string }) {
  return <time dateTime={at}>{whenHere(at)}</time>;
}

/** The current authorised scope as Fixora holds it. */
function CurrentScope({ view }: { readonly view: ScopeChangeView }) {
  const { current } = view.scope;
  if (current === null) {
    return <p data-testid="change-scope-none">Fixora holds no confirmed scope for this job yet.</p>;
  }
  return (
    <section aria-labelledby="change-current-heading" data-testid="change-current">
      <h3 id="change-current-heading" data-testid="change-current-number">
        Current scope: version {String(current.number)}
      </h3>
      <p className="change-text" data-testid="change-current-text">
        {current.text}
      </p>
      <VersionPrice price={current.price} testId="change-current-price" />
      <p className="notice">
        Recorded <When at={current.recordedAt} />. Fixora keeps every version exactly as recorded.
      </p>
    </section>
  );
}

/** The path recorded after a rejection, and whether a person at Fixora confirmed it (D-12). */
function RecordedPath({ path }: { readonly path: RecordedPathView }) {
  return (
    <div data-testid="path-recorded" data-confirmed={path.confirmedAt === null ? 'no' : 'yes'}>
      <p>
        You chose: <strong data-testid="path-recorded-choice">{CHOICE_TEXT[path.choice]}</strong>{' '}
        (recorded <When at={path.chosenAt} />
        ).
      </p>
      {path.confirmedAt === null ? (
        <p data-testid="path-unconfirmed">
          A person at Fixora has not confirmed it yet; until they do, nothing changes on this job
          and the rejected change may not be worked on. If you are waiting on site, contact your
          company or Fixora.
        </p>
      ) : (
        <p data-testid="path-confirmed">
          Fixora confirmed it <When at={path.confirmedAt} />.
        </p>
      )}
      {path.confirmedAt !== null ? null : (
        <p className="notice" data-testid="path-recorded-once">
          Fixora records one choice for this rejection, so it cannot be changed here. To change it,
          contact your company or Fixora.
        </p>
      )}
    </div>
  );
}

/** Every change, in the server's order, with the server's word on each (D-4). */
function Changes({ view }: { readonly view: ScopeChangeView }) {
  if (view.changes.length === 0) {
    return <p data-testid="change-none">No change to the scope has been requested on this job.</p>;
  }
  return (
    <section aria-labelledby="change-list-heading" data-testid="change-list">
      <h3 id="change-list-heading">Changes requested</h3>
      <ul className="plain">
        {view.changes.map((change: ChangeView) => (
          <li key={change.id} data-testid="change-row" data-change-status={change.status}>
            <p>
              <strong>
                Version {String(change.proposed.number)}, based on version{' '}
                {String(change.baseNumber)}
              </strong>
              : <span data-testid="change-status">{STATUS_TEXT[change.status]}</span>
            </p>
            <p className="change-text" data-testid="change-proposed-text">
              {change.proposed.text}
            </p>
            <VersionPrice price={change.proposed.price} testId="change-proposed-price" />
            <p className="notice">
              Requested <When at={change.requestedAt} />
              {change.decidedAt === null ? null : (
                <>
                  ; decided <When at={change.decidedAt} />
                </>
              )}
              .
            </p>
            {view.recordedPath !== null && view.recordedPath.changeId === change.id ? (
              <RecordedPath path={view.recordedPath} />
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

function RequestForm({
  view,
  draft,
  handlers,
  problem,
  priceShown,
  inputRef,
}: {
  readonly view: ScopeChangeView;
  readonly draft: Draft;
  readonly handlers: ChangeHandlers;
  readonly problem: TextProblem | undefined;
  readonly priceShown: boolean;
  readonly inputRef: Ref<HTMLTextAreaElement>;
}) {
  const base = view.scope.current;
  const entry = readPriceEntry(draft.price);
  return (
    <form
      data-testid="change-form"
      aria-labelledby="change-form-heading"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        handlers.review();
      }}
    >
      <h3 id="change-form-heading">Request a change to the scope</h3>
      <label htmlFor="change-input">The scope of work after the change</label>
      <p id="change-input-help" className="notice">
        Write the whole scope as it should be after the change, not only what is added. Fixora
        records it as a new version based on the current scope
        {base === null ? '' : ` (version ${String(base.number)})`}, and the homeowner approves or
        rejects it. Work on the change may not start until the homeowner approves it. A change is
        requested only while Fixora can check it: it is never kept to send later. Up to{' '}
        {String(MAX_WORK_DESCRIPTION)} characters.
      </p>
      {/* review m3: offered only while the form is empty, so it never replaces typed words */}
      {base === null || draft.text.trim() !== '' ? null : (
        <p>
          <button type="button" onClick={handlers.copyCurrent} data-testid="change-copy-current">
            Copy the current scope into the form
          </button>
        </p>
      )}
      <textarea
        id="change-input"
        data-testid="change-input"
        rows={6}
        value={draft.text}
        aria-describedby={
          problem === undefined ? 'change-input-help' : 'change-input-help change-problem'
        }
        aria-invalid={problem === undefined ? undefined : true}
        ref={inputRef}
        onChange={(event) => {
          handlers.edit({ ...draft, text: event.target.value });
        }}
      />
      {problem === undefined ? null : (
        <p id="change-problem" className="notice" data-testid="change-problem">
          {problem === 'empty'
            ? 'Write the changed scope of work before requesting it.'
            : `The scope is longer than ${String(MAX_WORK_DESCRIPTION)} characters. Shorten it before requesting it.`}
        </p>
      )}
      <p className="notice" data-testid="change-price-help">
        Enter the whole price of the job after the change, not only what is added. The homeowner
        approves the change and this price together.
      </p>
      <PriceFields
        idPrefix="change"
        draft={draft.price}
        entry={entry}
        showProblems={priceShown}
        onChange={(price) => {
          handlers.edit({ ...draft, price });
        }}
      />
      {entry.kind === 'unavailable' ? null : (
        <p>
          <button type="submit" data-testid="request-change">
            Review the change and price
          </button>
        </p>
      )}
    </form>
  );
}

/** FIX-TECH-021 D-7: what will be sent, in place, before anything is. */
function ConfirmStep({
  view,
  confirming,
  handlers,
  headingRef,
}: {
  readonly view: ScopeChangeView;
  readonly confirming: Confirming;
  readonly handlers: ChangeHandlers;
  readonly headingRef?: Ref<HTMLHeadingElement> | undefined;
}) {
  const base = view.scope.current;
  return (
    <section aria-labelledby="change-confirm-heading" data-testid="change-confirm">
      <h3 id="change-confirm-heading" tabIndex={-1} ref={headingRef}>
        Request this change and price
      </h3>
      <p>
        Requesting records this scope and this price with Fixora as a new version
        {base === null ? '' : ` based on version ${String(base.number)}`}, for the homeowner to
        approve or reject. Work on the change may not start until the homeowner approves it. Nothing
        has been sent yet.
      </p>
      <p>The scope of work after the change:</p>
      <blockquote className="change-text" data-testid="change-confirm-text">
        {confirming.words}
      </blockquote>
      <p>The price Fixora will receive:</p>
      <PriceLines price={confirming.view} testId="change-confirm-price" />
      {base?.price === null || base === null ? null : (
        <p className="notice" data-testid="change-confirm-base">
          The current price (version {String(base.number)}) stays as it is until the homeowner
          approves this change.
        </p>
      )}
      <NotForRelease testId="change-confirm-not-for-release" />
      <p>
        <button type="button" onClick={handlers.request} data-testid="change-confirm-yes">
          Yes, request this change and price
        </button>{' '}
        <button type="button" onClick={handlers.cancel} data-testid="change-confirm-cancel">
          Not now
        </button>
      </p>
    </section>
  );
}

function PathForm({
  view,
  choice,
  handlers,
  missing,
  firstRef,
}: {
  readonly view: ScopeChangeView;
  readonly choice: PathChoice | undefined;
  readonly handlers: ChangeHandlers;
  readonly missing: boolean;
  readonly firstRef: Ref<HTMLInputElement>;
}) {
  const current = view.scope.current;
  return (
    <form
      data-testid="path-form"
      aria-labelledby="path-form-heading"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        handlers.record();
      }}
    >
      <h3 id="path-form-heading">What happens now?</h3>
      <p id="path-help" className="notice">
        The homeowner rejected the change, so the changed work may not be done. Record what happens
        next. Fixora records your choice, and nothing changes on the job until a person at Fixora
        confirms it.
      </p>
      <p id="path-once" className="notice" data-testid="path-once">
        Fixora records one choice for this rejection: once it is recorded it cannot be changed here.
        To change it, contact your company or Fixora.
      </p>
      <fieldset>
        <legend>Your choice</legend>
        <p>
          <input
            type="radio"
            id="path-resume"
            name="path-choice"
            aria-describedby={missing ? 'path-help path-once path-problem' : 'path-help path-once'}
            aria-invalid={missing ? true : undefined}
            data-testid="path-resume"
            checked={choice === 'RESUME'}
            ref={firstRef}
            onChange={() => {
              handlers.choose('RESUME');
            }}
          />{' '}
          <label htmlFor="path-resume">
            {CHOICE_TEXT.RESUME}
            {current === null ? '' : ` (version ${String(current.number)})`}
          </label>
        </p>
        <p>
          <input
            type="radio"
            id="path-cancel"
            name="path-choice"
            aria-describedby={missing ? 'path-help path-once path-problem' : 'path-help path-once'}
            aria-invalid={missing ? true : undefined}
            data-testid="path-cancel"
            checked={choice === 'CANCEL'}
            onChange={() => {
              handlers.choose('CANCEL');
            }}
          />{' '}
          <label htmlFor="path-cancel">{CHOICE_TEXT.CANCEL}</label>
        </p>
      </fieldset>
      {missing ? (
        <p id="path-problem" className="notice" data-testid="path-problem">
          Choose one before recording it.
        </p>
      ) : null}
      <p>
        <button type="submit" data-testid="record-path">
          Record my choice
        </button>
      </p>
    </form>
  );
}

/** Words the person wrote that were not saved, kept visible (a refusal loses no draft). */
function UnsavedText({ draft }: { readonly draft: Draft }) {
  if (draft.text.trim() === '') return null;
  return (
    <section aria-labelledby="change-unsaved-heading" data-testid="change-unsaved">
      <h3 id="change-unsaved-heading">Your words that were not saved</h3>
      <p className="notice">They are kept on this page only, so you can copy them.</p>
      <blockquote className="change-text" data-testid="change-unsaved-text">
        {draft.text}
      </blockquote>
    </section>
  );
}

/** D-9: what Fixora holds now, beside the person's unsent words; nothing merged, nothing resent. */
function ConflictView({
  view,
  draft,
  reference,
}: {
  readonly view: ScopeChangeView;
  readonly draft: Draft;
  readonly reference: string | undefined;
}) {
  const waiting = view.changes.find((c) => c.proposed.id === view.scope.proposedId);
  return (
    <section
      className="profile"
      aria-labelledby="change-conflict-heading"
      data-testid="change-conflict"
    >
      <h2 id="change-conflict-heading">What Fixora holds now</h2>
      {view.scope.current === null ? (
        <p>Fixora holds no confirmed scope for this job yet.</p>
      ) : (
        <p>The current scope is version {String(view.scope.current.number)}, shown below.</p>
      )}
      {waiting === undefined ? null : (
        <p data-testid="change-conflict-waiting">
          A change (version {String(waiting.proposed.number)}) is waiting for the homeowner&apos;s
          decision. Only one change can wait for a decision at a time.
        </p>
      )}
      <h3>Your words, not sent</h3>
      {draft.text.trim() === '' ? (
        <p>You had no words waiting.</p>
      ) : (
        <blockquote className="change-text" data-testid="change-conflict-unsent">
          {draft.text}
        </blockquote>
      )}
      <p>
        {view.canRequest
          ? 'Your words are kept in the form below. Compare them with what Fixora holds and request the change again only if it is still needed.'
          : 'No change can be requested from this screen now. Copy your words if you need them.'}
      </p>
      <p className="notice">
        If what Fixora holds is not what was agreed on site, contact your company or Fixora.
        {reference === undefined ? null : (
          <>
            {' '}
            Support reference: <code data-testid="change-conflict-reference">{reference}</code>
          </>
        )}
      </p>
    </section>
  );
}

/** D-11: why no change is offered, from the server's facts, with where to go next. */
function ClosedRequest({
  view,
  requestId,
}: {
  readonly view: ScopeChangeView;
  readonly requestId: string;
}) {
  const scope = scopePath(requestId);
  const toScope =
    scope === undefined ? null : (
      <Link href={scope} data-testid="change-scope-link">
        the scope screen
      </Link>
    );
  if (view.scope.proposedId !== null) {
    return (
      <p data-testid="change-closed" data-reason="waiting">
        Only one change can wait for a decision at a time, so another change cannot be requested
        until the homeowner decides. This screen reads Fixora again every{' '}
        {String(CHANGE_POLL_INTERVAL_MS / 1000)} seconds while it is open. Fixora does not say when
        the homeowner will answer. Work on the change may not start until it is approved; if you
        need an answer on site, contact your company or Fixora.
      </p>
    );
  }
  if (view.canRecordPath) {
    return (
      <p data-testid="change-closed" data-reason="rejected">
        The homeowner rejected the change, so no new change can be requested while the rejection
        waits for your choice. Record it below.
      </p>
    );
  }
  if (view.scope.current === null) {
    return (
      <p data-testid="change-closed" data-reason="no-scope">
        No change can be requested before Fixora holds a confirmed scope. The scope is confirmed and
        work is started on {toScope}.
      </p>
    );
  }
  // review m5 (FIX-TECH-009): a confirmed stop, from the recorded path (display only, never a gate)
  if (view.recordedPath?.choice === 'CANCEL' && view.recordedPath.confirmedAt !== null) {
    return (
      <p data-testid="change-closed" data-reason="stopped">
        A person at Fixora confirmed your choice to stop this job, so no change can be requested on
        it. If that is not what was agreed, contact your company or Fixora.
      </p>
    );
  }
  // FIX-TECH-008 review m5's display narrowing, reused through the allowlist: never a gate
  if (view.scope.workInProgress) {
    return (
      <p data-testid="change-closed" data-reason="not-here">
        A change to this scope cannot be requested from this screen. If the work needs to change,
        contact your company or Fixora.
      </p>
    );
  }
  return (
    <p data-testid="change-closed" data-reason="not-now">
      Fixora does not offer a scope change on this job: a change can be requested only while work on
      the job is in progress. Where the job stands is on {toScope}.
    </p>
  );
}

/** The changes, the request form and the path form, from the server's read. */
export function ChangeRegion({
  view,
  draft,
  choice,
  outcome,
  handlers,
  requestId,
  problem,
  pathMissing = false,
  inputRef,
  choiceRef,
  refreshing = false,
  confirming,
  confirmClosed = false,
  priceShown = false,
  confirmRef,
  pollFailed = false,
}: {
  readonly view: ScopeChangeView;
  readonly draft: Draft;
  readonly choice: PathChoice | undefined;
  readonly outcome: Outcome | undefined;
  readonly handlers: ChangeHandlers;
  readonly requestId: string;
  readonly problem?: TextProblem | undefined;
  readonly pathMissing?: boolean;
  readonly inputRef?: Ref<HTMLTextAreaElement>;
  readonly choiceRef?: Ref<HTMLInputElement>;
  /** A re-read after an answer is in flight; no action is offered from the old view. */
  readonly refreshing?: boolean;
  /** FIX-TECH-021 D-7: the open confirm state, if any. */
  readonly confirming?: Confirming | undefined;
  /** FIX-TECH-021 D-7: a read closed the confirm state because what it named changed. */
  readonly confirmClosed?: boolean;
  readonly priceShown?: boolean;
  readonly confirmRef?: Ref<HTMLHeadingElement> | undefined;
  /** FIX-TECH-012 MINOR-2: after a failed background re-read no change is offered. */
  readonly pollFailed?: boolean;
}) {
  const busy = outcome?.kind === 'sending' || outcome?.kind === 'pending' || refreshing;
  const conflict =
    outcome?.kind === 'settled' &&
    (outcome.settled.kind === 'request_conflict' ||
      outcome.settled.kind === 'request_key_reused' ||
      outcome.settled.kind === 'request_pending');
  let requestPart: ReactNode = null;
  // review MINOR-2: offered only while the read still names what the confirm state names
  const named = confirming !== undefined && stillNamed(confirming, readNow(view));
  if (!busy && !pollFailed && named) {
    requestPart = (
      <ConfirmStep
        view={view}
        confirming={confirming}
        handlers={handlers}
        headingRef={confirmRef}
      />
    );
  } else if (!busy && !pollFailed && view.canRequest) {
    requestPart = (
      <RequestForm
        view={view}
        draft={draft}
        handlers={handlers}
        problem={problem}
        priceShown={priceShown}
        inputRef={inputRef ?? null}
      />
    );
  } else if (!busy && pollFailed && view.canRequest) {
    requestPart = (
      <p data-testid="change-closed" data-reason="poll-failed">
        No change is offered until Fixora can be read again.
      </p>
    );
  } else if (!busy) {
    requestPart = <ClosedRequest view={view} requestId={requestId} />;
  }
  const pathPart =
    !busy && view.canRecordPath ? (
      <PathForm
        view={view}
        choice={choice}
        handlers={handlers}
        missing={pathMissing}
        firstRef={choiceRef ?? null}
      />
    ) : null;
  const scope = scopePath(requestId);
  return (
    <>
      {conflict ? <ConflictView view={view} draft={draft} reference={outcome.reference} /> : null}
      <section className="profile" aria-labelledby="change-heading" data-testid="scope-change">
        <h2 id="change-heading">Changes to the scope of work</h2>
        <CurrentScope view={view} />
        <Changes view={view} />
        {confirmClosed ? (
          <p className="notice" data-testid="change-confirm-closed">
            The job changed while you were reviewing the change, so the confirmation was closed and
            nothing was sent. Check the changes as Fixora holds them now.
          </p>
        ) : null}
        {requestPart}
        {pathPart}
        {!conflict && (busy || pollFailed || !view.canRequest) ? (
          <UnsavedText draft={draft} />
        ) : null}
        {scope === undefined ? null : (
          <p>
            <Link href={scope} data-testid="change-back-to-scope">
              The scope of this job
            </Link>
          </p>
        )}
      </section>
    </>
  );
}

/** The presentational body (static-markup testable). */
export function ChangeBody({
  screen,
  draft,
  choice,
  outcome,
  handlers,
  requestId,
  problem,
  pathMissing = false,
  focusRef,
  inputRef,
  choiceRef,
  refreshing = false,
  liveNote = '',
  pollFailed = false,
  confirming,
  confirmClosed = false,
  priceShown = false,
  confirmRef,
}: {
  readonly screen: Screen;
  readonly draft: Draft;
  readonly choice: PathChoice | undefined;
  readonly outcome: Outcome | undefined;
  readonly handlers: ChangeHandlers;
  readonly requestId: string;
  readonly problem?: TextProblem | undefined;
  readonly pathMissing?: boolean;
  readonly focusRef?: Ref<HTMLElement> | undefined;
  readonly inputRef?: Ref<HTMLTextAreaElement>;
  readonly choiceRef?: Ref<HTMLInputElement>;
  readonly refreshing?: boolean;
  /** Review m2: a decision the latest read brought, announced once in the live region. */
  readonly liveNote?: string;
  /** Review m1: the latest re-read on the interval failed; the view shown is the last one read. */
  readonly pollFailed?: boolean;
  readonly confirming?: Confirming | undefined;
  readonly confirmClosed?: boolean;
  readonly priceShown?: boolean;
  readonly confirmRef?: Ref<HTMLHeadingElement> | undefined;
}) {
  const busy = outcome?.kind === 'sending' || refreshing;
  const reread = busy ? null : (
    <p>
      <button type="button" onClick={handlers.reload} data-testid="change-refresh">
        Read the changes again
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
            data-testid={`change-${screen.phase}`}
            aria-labelledby="change-closed-heading"
          >
            <h2 id="change-closed-heading">
              {screen.phase === 'unreadable'
                ? 'The changes could not be shown'
                : 'The scope of this job is not available to you'}
            </h2>
            <p>
              {screen.phase === 'absent'
                ? 'Fixora lists no work order of this job for you, so no change can be requested here.'
                : screen.phase === 'refused'
                  ? 'Fixora is not showing the scope of this job to you.'
                  : 'Fixora sent an answer this app cannot show safely. Nothing from it is displayed.'}
            </p>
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
          {pollFailed ? (
            <p className="notice" data-testid="change-poll-failed">
              The latest check with Fixora failed, so what is shown may not be the newest answer.
              This screen tries again in {String(CHANGE_POLL_INTERVAL_MS / 1000)} seconds, or read
              the changes again below.
            </p>
          ) : null}
          <ChangeRegion
            view={screen.view}
            draft={draft}
            choice={choice}
            outcome={outcome}
            handlers={handlers}
            requestId={requestId}
            problem={problem}
            pathMissing={pathMissing}
            refreshing={refreshing}
            confirming={confirming}
            confirmClosed={confirmClosed}
            priceShown={priceShown}
            confirmRef={confirmRef}
            pollFailed={pollFailed}
            {...(inputRef === undefined ? {} : { inputRef })}
            {...(choiceRef === undefined ? {} : { choiceRef })}
          />
          {reread}
        </>
      );
      break;
  }
  // a live region mounted from the first render whose text changes; it reuses no app-wide selector
  return (
    <>
      <div aria-live="polite" aria-atomic="true" data-testid="change-live" style={VISUALLY_HIDDEN}>
        {liveNote === '' ? announcementOf(outcome) : liveNote}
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

/** The screen a read answer becomes. */
function screenOf(answer: ScopeChangeAnswer): Screen {
  return answer.kind === 'changes' ? { phase: 'ready', view: answer.view } : { phase: answer.kind };
}

/**
 * FIX-TECH-019 Part 2 D-4: what the scope-change screen holds unsent: the in-place confirmation open,
 * or words, a price or a chosen path with no send in flight or waiting for an answer, in every phase.
 */
export function unsentStage(
  screen: Screen,
  draft: Draft,
  choice: PathChoice | undefined,
  outcome: Outcome | undefined,
  confirming: Confirming | undefined,
): AbandonStage | undefined {
  if (screen.phase === 'ready' && confirming !== undefined) return 'confirm_open';
  // the words, price and path stay on the page in every phase (a failed read shows them as not saved)
  if (draft.text.trim() === '' && isEmptyPriceDraft(draft.price) && choice === undefined) {
    return undefined;
  }
  return outcome?.kind === 'sending' || outcome?.kind === 'pending' ? undefined : 'entry_unsent';
}

/** The changes of one job: find its work order, read them, send one command at a time, show the server's answer. */
export function ScopeChangeScreen({ requestId }: { readonly requestId: string }) {
  const { api, session, reporter } = useServices();
  // G-CMD-RETRY-PERSON-1: the screen's ONE binding, taken at mount (plan section 0)
  const bound = useMountBinding();
  const valid = isRequestId(requestId);
  const [screen, setScreen] = useState<Screen>({ phase: 'loading' });
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [choice, setChoice] = useState<PathChoice | undefined>(undefined);
  const [outcome, setOutcome] = useState<Outcome | undefined>(undefined);
  const [problem, setProblem] = useState<TextProblem | undefined>(undefined);
  const [pathMissing, setPathMissing] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [focusTick, setFocusTick] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [liveNote, setLiveNote] = useState('');
  const [pollFailed, setPollFailed] = useState(false);
  // FIX-TECH-021 D-6, D-7: price problems shown after a review; the in-place confirm state
  const [priceShown, setPriceShown] = useState(false);
  const [confirming, setConfirming] = useState<Confirming | undefined>(undefined);
  const [confirmClosed, setConfirmClosed] = useState(false);
  const confirmingRef = useRef<Confirming | undefined>(undefined);
  const confirmRef = useRef<HTMLHeadingElement>(null);
  const pollFailedRef = useRef(false);
  const [store] = useState<ScopeChangeIntentStore>(() => deviceScopeChangeIntentStore());
  const [gate] = useState<ReadGate>(() => createReadGate());
  const mounted = useRef(true);
  const sendingRef = useRef(false);
  const viewRef = useRef<ScopeChangeView | undefined>(undefined);
  /** The signed-in person as the server names them; the owner of this device's sends. */
  const ownerRef = useRef<string | undefined>(undefined);
  const focusRef = useRef<HTMLElement>(null);
  const { node: sendNotice, say, clear: clearNotice } = useSendNotice();
  /** The send the page shows: its buttons mean that one, never another stored since. */
  const shownKey = outcome?.kind === 'pending' ? outcome.intent.idempotencyKey : undefined;
  const shownKeyRef = useRef(shownKey);
  useLayoutEffect(() => {
    shownKeyRef.current = shownKey;
  }, [shownKey]);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const choiceRef = useRef<HTMLInputElement>(null);
  const route = '/jobs/[requestId]/scope-change';
  // FIX-TECH-019 Part 2: the screen's one holdsUnsent signal
  const unsent = useHoldsUnsent(
    route,
    unsentStage(screen, draft, choice, outcome, confirming),
    draft,
  );

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      gate.close();
    };
  }, [gate]);

  /** The owner's unresolved send of this job; nothing while the owner is not known. */
  const held = useCallback((): ScopeChangeIntent | undefined => {
    const owner = ownerRef.current;
    return owner === undefined ? undefined : store.peek(requestId, owner);
  }, [store, requestId]);

  const announce = useCallback((next: Outcome | undefined) => {
    if (!mounted.current) return;
    setLiveNote('');
    setOutcome(next);
    setFocusTick((n) => n + 1);
  }, []);

  /**
   * Every read that applies goes through here (the caller has checked the latest-read gate). Review
   * m2: a decision the previous read did not show is announced, and the earlier "Change requested"
   * result is cleared so it does not sit above the decision.
   */
  const applyRead = useCallback((next: Screen): void => {
    if (next.phase === 'ready') {
      const news = decisionNews(viewRef.current, next.view);
      if (news !== undefined) {
        setLiveNote(news);
        setOutcome((current) =>
          current?.kind === 'settled' && current.settled.kind === 'requested' ? undefined : current,
        );
      }
      viewRef.current = next.view;
    }
    // FIX-TECH-021 D-7: the confirm state closes by itself when what it names changed
    const open = confirmingRef.current;
    if (open !== undefined && (next.phase !== 'ready' || !stillNamed(open, readNow(next.view)))) {
      confirmingRef.current = undefined;
      setConfirming(undefined);
      setConfirmClosed(true);
    }
    pollFailedRef.current = false;
    setPollFailed(false);
    setScreen(next);
  }, []);

  /** After any answer: read again, offering no action until the new read has applied. */
  const reread = useCallback(() => {
    if (!mounted.current) return;
    setRefreshing(true);
    setAttempt((n) => n + 1);
  }, []);

  /** The send on the page is not the stored one any more: what is stored now is shown, nothing is sent. */
  const showStored = useCallback(
    (why: SendNoticeKind = 'elsewhere') => {
      const now = held();
      announce(now === undefined ? undefined : { kind: 'pending', intent: now, initial: true });
      say(why);
      reread();
    },
    [announce, held, reread, say],
  );

  /**
   * A send heard that the account is refused: nothing of the job stays on the page, and a read still
   * out brings nothing back. The stored send and the words typed are kept.
   */
  const refused = useCallback(
    (refusal: AccountRefusal) => {
      if (!mounted.current) return;
      gate.begin();
      viewRef.current = undefined;
      applyRead({ phase: 'error', ...refusal });
      setRefreshing(false);
    },
    [gate, applyRead],
  );

  /** Sends the stored intent; the screen only ever shows what the server answered. */
  const run = useCallback(
    async (intent: ScopeChangeIntent) => {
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
            setChoice(undefined);
            setOutcome(undefined);
            setProblem(undefined);
            setPathMissing(false);
            setPriceShown(false);
            confirmingRef.current = undefined;
            setConfirming(undefined);
          },
          show: (next) => {
            if (!mounted.current) return;
            if (next.phase === 'error' && isAccountRefusal(next.state)) {
              refused(next);
              return;
            }
            applyRead(next);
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
        const outcomeOf = await sendScopeChangeIntent(api, gate.session, intent);
        // G-OWNER-BIND-2: a retry dropped after a renewal to someone else: nothing more is done here
        if (gate.stopped()) return;
        const heard = accountRefusalOf(outcomeOf);
        if (heard !== undefined) refused(heard);
        const settled: ScopeChangeSettled =
          intent.action === 'path' ? settlePath(outcomeOf) : settleRequest(outcomeOf);
        if (resolvesChange(settled))
          store.resolve(requestId, intent.idempotencyKey, intent.ownerId);
        if (!resolvesChange(settled)) {
          announce({
            kind: 'pending',
            intent,
            ...(settled.kind === 'request_not_delivered' || settled.kind === 'path_not_delivered'
              ? { notTaken: true }
              : {}),
            ...(settled.kind === 'request_failed' || settled.kind === 'path_failed'
              ? { reference: settled.reference }
              : {}),
          });
          return;
        }
        if (settled.kind === 'requested') {
          reporter.report({ kind: 'funnel', name: 'scope_change_requested', route });
          if (mounted.current) setDraft(EMPTY_DRAFT);
        } else if (settled.kind === 'path_recorded') {
          reporter.report({ kind: 'funnel', name: 'rejection_path_recorded', route });
          if (mounted.current) setChoice(undefined);
        } else if (isRequestRefusal(settled) && mounted.current) {
          // a refusal loses no draft: the words sent are the words kept (the intent is the owner's own);
          // the typed amounts stay as the person typed them (FIX-TECH-021 D-10)
          const sent = intent.body as RequestBody;
          // review NOTE (D-10): the amounts sent are restored when the form holds none (a reload)
          setDraft((current) => ({
            text: sent.work_description,
            price: isEmptyPriceDraft(current.price) ? draftFromPrice(sent.price) : current.price,
          }));
        }
        announce({
          kind: 'settled',
          settled,
          ...(outcomeOf.ok ? {} : { reference: outcomeOf.failure.correlationId }),
        });
        // read again so the page shows the server's changes and what it accepts now
        if (heard === undefined) reread();
      } finally {
        sendingRef.current = false;
      }
    },
    [
      api,
      bound,
      reporter,
      requestId,
      store,
      announce,
      refused,
      reread,
      showStored,
      clearNotice,
      applyRead,
    ],
  );

  useEffect(() => {
    const token = gate.begin();
    const latest = (): boolean => gate.isLatest(token);
    const { correlationId } = createCorrelation();
    const apply = (next: Screen): void => {
      if (!latest()) return;
      applyRead(next);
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
        // another person now: nothing of the earlier person stays on the screen
        setDraft(EMPTY_DRAFT);
        setChoice(undefined);
        setOutcome(undefined);
      }
      ownerRef.current = owner;
      // a stored send is shown first (never resent by itself); read the store NOW and only the owner's
      const still = store.get(requestId, owner);
      // the send on the page ended in another tab: it does not go without a sentence
      const ended = sendingRef.current
        ? undefined
        : endedElsewhere([store], requestId, owner, shownKeyRef.current);
      if (ended !== undefined) say(ended);
      if (!sendingRef.current) setOutcome((current) => storedOutcome(current, still));
      if (found.data.kind === 'absent') {
        apply({ phase: 'absent' });
        return;
      }
      const { workOrderId } = found.data;
      const read = await session.withRenewal(
        () => loadScopeChange(api, workOrderId, correlationId),
        isExpiredAnswer,
      );
      if (!latest()) return;
      if (!read.ok) {
        const state = classifyFailure(read.failure);
        reporter.report({ kind: 'error', name: 'load_failed', route, state, correlationId });
        apply({ phase: 'error', state, reference: read.failure.correlationId });
        return;
      }
      if (read.data.kind === 'changes') {
        reporter.report({ kind: 'funnel', name: 'scope_change_viewed', route });
      }
      apply(screenOf(read.data));
    })();
  }, [api, session, reporter, requestId, attempt, store, valid, gate, applyRead, say]);

  // D-6 (OD-W5-07 option A): while a change waits and nothing is being sent, read the two scope
  // reads again on the interval (two calls a tick), through the same latest-read gate
  const view = screen.phase === 'ready' ? screen.view : undefined;
  const busy = outcome?.kind === 'sending' || outcome?.kind === 'pending' || refreshing;
  const polling = pollsNow(view, busy);
  const pollWorkOrder = view?.scope.workOrderId;
  const pollingRef = useRef(false);
  useEffect(() => {
    pollingRef.current = polling;
  }, [polling]);
  useEffect(() => {
    if (!polling || pollWorkOrder === undefined) return undefined;
    // the latest-read gate token of the tick in flight (the driver runs one tick at a time)
    let token = 0;
    return startChangePoll({
      intervalMs: CHANGE_POLL_INTERVAL_MS,
      isVisible: () => typeof document === 'undefined' || document.visibilityState === 'visible',
      shouldPoll: () => pollingRef.current,
      load: () => {
        token = gate.begin();
        const { correlationId } = createCorrelation();
        return session.withRenewal(
          () => loadScopeChange(api, pollWorkOrder, correlationId),
          isExpiredAnswer,
        );
      },
      apply: (read) => {
        if (!gate.isLatest(token) || !mounted.current) return;
        if (!read.ok) {
          // review m1: keep the last view, say so, keep reading, report it as the load path does
          const state = classifyFailure(read.failure);
          reporter.report({
            kind: 'error',
            name: 'load_failed',
            route,
            state,
            correlationId: read.failure.correlationId,
          });
          if (isReadRefusal(state)) {
            // not shown to this person any more: the last view goes, as on a refused opening
            applyRead({ phase: 'error', state, reference: read.failure.correlationId });
            return;
          }
          pollFailedRef.current = true;
          setPollFailed(true);
          // FIX-TECH-012 MINOR-2: nothing stays offered after a failed background re-read
          if (confirmingRef.current !== undefined) {
            confirmingRef.current = undefined;
            setConfirming(undefined);
            setConfirmClosed(true);
          }
          return;
        }
        applyRead(screenOf(read.data));
      },
    });
  }, [polling, pollWorkOrder, api, session, gate, reporter, applyRead]);

  // the controls that had focus are gone once a result replaces them: focus moves to the result
  const focusKey = takesFocus(outcome)
    ? `${outcome?.kind ?? ''}:${outcome?.kind === 'settled' ? outcome.settled.kind : ''}:${String(focusTick)}`
    : '';
  useEffect(() => {
    if (focusKey !== '') focusRef.current?.focus();
  }, [focusKey]);
  // FIX-TECH-021 D-11: the confirm state's heading takes focus when it opens
  // and "Not now" returns focus to the form once the form is drawn again
  const refocusRef = useRef(false);
  useEffect(() => {
    if (confirming !== undefined) confirmRef.current?.focus();
    else if (refocusRef.current) {
      refocusRef.current = false;
      inputRef.current?.focus();
    }
  }, [confirming]);

  /** Begins a stored send of `action` with `body`, or shows the other unresolved send of this job. */
  const begin = (action: 'request' | 'path', body: RequestBody | PathBody): void => {
    const current = viewRef.current;
    const owner = ownerRef.current;
    if (current === undefined || owner === undefined) return;
    const begun = store.begin(requestId, owner, current.scope.workOrderId, action, body);
    if (begun.kind === 'unreadable') {
      say('unchecked');
      return;
    }
    if (begun.kind === 'blocked') {
      const other = held();
      if (other !== undefined) announce({ kind: 'pending', intent: other });
      return;
    }
    void run(begun.intent);
  };

  const handlers: ChangeHandlers = {
    edit: (next) => {
      setDraft(next);
      if (problem !== undefined && textProblem(next.text, MAX_WORK_DESCRIPTION) === undefined) {
        setProblem(undefined);
      }
    },
    // the person's tap copies the server-held current words (D-5); never the AI result
    copyCurrent: () => {
      const current = viewRef.current?.scope.current;
      if (current !== null && current !== undefined) {
        setDraft((draftNow) => ({ ...draftNow, text: current.text }));
      }
    },
    choose: (next) => {
      setChoice(next);
      setPathMissing(false);
    },
    // FIX-TECH-021 D-6, D-7: everything is checked here, before anything is stored or sent
    review: () => {
      const current = viewRef.current;
      if (
        current === undefined ||
        refreshing ||
        pollFailedRef.current ||
        !current.canRequest ||
        sendingRef.current
      ) {
        return;
      }
      setConfirmClosed(false);
      // review m2: the server's own count (code points) and the exact price, as a pure step that
      // never makes a request body (lib/confirm-state.ts reviewDraft)
      const reviewed = reviewDraft(readNow(current), draft, MAX_WORK_DESCRIPTION);
      setPriceShown(true);
      if (reviewed.kind === 'problem') {
        if (reviewed.text !== undefined) {
          setProblem(reviewed.text);
          inputRef.current?.focus();
        }
        return;
      }
      const next = reviewed.confirming;
      confirmingRef.current = next;
      setConfirming(next);
    },
    cancel: () => {
      refocusRef.current = true;
      confirmingRef.current = undefined;
      setConfirming(undefined);
    },
    request: () => {
      const current = viewRef.current;
      const named = confirmingRef.current;
      if (current === undefined || named === undefined || refreshing || sendingRef.current) return;
      confirmingRef.current = undefined;
      setConfirming(undefined);
      // the confirm state names one version of one work order; anything else sends nothing
      if (pollFailedRef.current || !stillNamed(named, readNow(current))) {
        setConfirmClosed(true);
        return;
      }
      // D-7: a change needs live server validation; nothing is kept to send later
      if (!isOnline()) {
        announce({ kind: 'settled', settled: { kind: 'request_offline' } });
        return;
      }
      reporter.report({ kind: 'funnel', name: 'scope_change_started', route });
      const body: RequestBody = confirmedBody(named);
      begin('request', body);
    },
    record: () => {
      const current = viewRef.current;
      if (current === undefined || refreshing || !current.canRecordPath || sendingRef.current) {
        return;
      }
      if (choice === undefined) {
        setPathMissing(true);
        choiceRef.current?.focus();
        return;
      }
      if (!isOnline()) {
        announce({ kind: 'settled', settled: { kind: 'path_offline' } });
        return;
      }
      const body: PathBody = { expected_version: current.scope.version, choice };
      begin('path', body);
    },
    // "Check with Fixora" / "Try again": the same stored key and body, so the server returns the prior result
    check: () => {
      const mine = stillStored(held(), shownKey);
      if (mine !== undefined) {
        store.takeBack(mine.ownerId, mine.idempotencyKey);
        void run(mine);
      } else showStored();
    },
    // the person may drop their own stored send; it undoes nothing on the server
    forget: () => {
      // Part 2 D-5: after "Forget it" nothing is reported until the person changes the form
      unsent.release();
      const mine = stillStored(held(), shownKey);
      if (mine === undefined) {
        showStored();
        return;
      }
      if (!store.forget(requestId, mine.idempotencyKey, mine.ownerId)) {
        // the device refused the removal, or cannot say: the send is still kept, and the page says so
        showStored(refusedForget(store.standing(mine.ownerId, mine.idempotencyKey)));
        return;
      }
      if (mine.action === 'request' && draft.text.trim() === '') {
        const sent = mine.body as RequestBody;
        setDraft((current) => ({
          text: sent.work_description,
          price: isEmptyPriceDraft(current.price) ? draftFromPrice(sent.price) : current.price,
        }));
      }
      clearNotice();
      announce(undefined);
      reread();
    },
    reload: () => {
      setScreen({ phase: 'loading' });
      setAttempt((n) => n + 1);
    },
  };

  return (
    <>
      {sendNotice}
      <ChangeBody
        screen={screen}
        draft={draft}
        choice={choice}
        outcome={outcome}
        handlers={handlers}
        requestId={requestId}
        problem={problem}
        pathMissing={pathMissing}
        focusRef={focusRef}
        inputRef={inputRef}
        choiceRef={choiceRef}
        refreshing={refreshing}
        liveNote={liveNote}
        pollFailed={pollFailed}
        confirming={confirming}
        confirmClosed={confirmClosed}
        priceShown={priceShown}
        confirmRef={confirmRef}
      />
      <p>
        <Link href={ROUTES.jobs} data-testid="back-to-jobs">
          Back to My jobs
        </Link>
      </p>
    </>
  );
}
