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
import { type AccountRefusal, accountRefusalOf, isAccountRefusal } from '../lib/refusal';
import { type ReadGate, createReadGate } from '../lib/read-gate';
import {
  ROUTES,
  completePath,
  evidencePath,
  findingsPath,
  partsPath,
  scopeChangePath,
  tasksPath,
} from '../lib/routes';
import {
  type NamedField,
  type ScopeSettled,
  type ScopeVersionView,
  type ScopeView,
  MAX_WORK_DESCRIPTION,
  isConfirmRefusal,
  loadScope,
  resolvesScope,
  sendScopeIntent,
  settleConfirm,
  settleStart,
} from '../lib/scope';
import {
  type ConfirmBody,
  type ScopeIntent,
  type ScopeIntentStore,
  type StartBody,
  deviceScopeIntentStore,
} from '../lib/scope-intents';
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
 * The scope screen (FIX-TECH-008). The job's scope as Service Execution holds it: the current
 * version (immutable once recorded) and every version, the form that confirms the technician's scope
 * (offered exactly when the server says `can_confirm_scope`), and the start of work (offered exactly
 * when the server says `can_start_work`). Every answer is the server's; the words being written are
 * kept on every refusal and every unknown outcome; a stale version shows what Fixora holds now beside
 * the unsent words and is never resent by itself (D-9). Nothing is queued offline (D-7).
 * FIX-TECH-021: the confirmation carries the technician's price (D-6), reviewed in place before
 * anything is sent (D-7); each version shows its price as Fixora holds it (D-9).
 */

/** The scope words and the typed price being written. In memory only (D-7). */
export interface Draft {
  readonly text: string;
  readonly price: PriceDraft;
}
const EMPTY_DRAFT: Draft = Object.freeze({ text: '', price: EMPTY_PRICE_DRAFT });

/** FIX-TECH-021 D-7: the in-place confirmation (`lib/confirm-state.ts`). */
export type { Confirming };
const readNow = (view: ScopeView) =>
  ({ workOrderId: view.workOrderId, version: view.version, offered: view.canConfirm }) as const;

export type Screen =
  | { readonly phase: 'loading' }
  | { readonly phase: 'error'; readonly state: ClientState; readonly reference: string }
  /** The person's own lists name no work order of this job (one answer for every reason). */
  | { readonly phase: 'absent' }
  /** The scope read was refused (403 or 404: one answer, no reason claimed). */
  | { readonly phase: 'refused' }
  /** The server answered with a body this app cannot show safely. */
  | { readonly phase: 'unreadable' }
  | { readonly phase: 'ready'; readonly view: ScopeView };

/** The device said it was offline at the tap: nothing was stored or sent (D-7: never queued). */
export type LocalSettled =
  { readonly kind: 'confirm_offline' } | { readonly kind: 'start_offline' };
export type Settled = ScopeSettled | LocalSettled;

export type Outcome =
  | { readonly kind: 'sending'; readonly action: 'confirm' | 'start' }
  /** A stored send whose answer is not known (or that Fixora said it could not take). */
  | {
      readonly kind: 'pending';
      readonly intent: ScopeIntent;
      readonly notTaken?: boolean;
      /** Review m1: an answer this app could not read; its support reference, the key kept. */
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

export interface ScopeHandlers {
  readonly edit: (draft: Draft) => void;
  /** FIX-TECH-021 D-7: checks the words and the price and opens the confirm state; sends nothing. */
  readonly review: () => void;
  /** "Not now": closes the confirm state; sends nothing. */
  readonly cancel: () => void;
  /** "Yes": the one confirmed send of what the confirm state names. */
  readonly confirm: () => void;
  readonly start: () => void;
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

/**
 * Every refusal says what THIS request did (nothing), never what the job's state is (FIX-TECH-007
 * review M2): another tab, device or person may have changed the job, which is read again and shown
 * as Fixora holds it.
 */
export const SETTLED_TITLES: Readonly<Record<Settled['kind'], string>> = Object.freeze({
  confirmed: 'Scope confirmed. Fixora confirmed it.',
  confirm_forbidden: 'Fixora did not let you confirm this scope',
  confirm_conflict: 'The job changed, so this request saved nothing',
  confirm_invalid: 'Fixora did not accept this scope as written',
  confirm_key_reused: 'This request saved nothing',
  confirm_below_minimum: 'This price is too low for this job',
  confirm_minimum_unusable: 'Fixora cannot take a price for this job right now',
  confirm_not_delivered: 'Fixora could not take your scope right now',
  confirm_unconfirmed: 'We could not confirm whether your scope was confirmed',
  confirm_failed: 'We could not confirm whether your scope was confirmed',
  confirm_offline: 'You are offline, so nothing was sent',
  started: 'Work started. Fixora confirmed it.',
  start_forbidden: 'Fixora did not let you start work on this job',
  start_changed: 'This request changed nothing',
  start_invalid: 'Fixora did not accept this request',
  start_key_reused: 'This request changed nothing',
  start_not_delivered: 'Fixora could not take your request right now',
  start_unconfirmed: 'We could not confirm whether work was started',
  start_failed: 'We could not confirm whether work was started',
  start_offline: 'You are offline, so nothing was sent',
});

const SETTLED_BODIES: Readonly<Record<Settled['kind'], string>> = Object.freeze({
  confirmed: 'The confirmed version is shown below as Fixora holds it. It cannot be edited.',
  confirm_forbidden:
    'Nothing was saved. Fixora does not say why here. If you think this is wrong, contact your company or Fixora.',
  confirm_conflict:
    'Nothing was saved by this request and nothing was merged. What Fixora holds now is shown below beside your words, which were not sent again.',
  confirm_invalid: 'Nothing was saved. Your words are kept below.',
  confirm_key_reused:
    'Nothing was saved by this request. What Fixora holds now is shown below beside your words.',
  // said with the amount, by `belowMinimumWords`
  confirm_below_minimum: '',
  confirm_minimum_unusable:
    'The lowest price for this job needs a correction by Fixora, so nothing was saved. Your words and amounts are kept below. Tell your company or Fixora; sending it again now gives the same answer.',
  confirm_not_delivered: 'It was not saved. Try again in a moment; your words are kept.',
  confirm_unconfirmed:
    'It may or may not have been confirmed. Checking with Fixora sends the same scope again and cannot confirm it twice.',
  confirm_failed:
    'The last answer from Fixora does not say whether it was taken, so it may or may not have been confirmed. Checking with Fixora sends the same scope again and cannot confirm it twice.',
  confirm_offline:
    'A scope is confirmed only while Fixora can check it, so it is never kept to send later. Your words are kept below; confirm again once you are connected.',
  started: 'Fixora now holds the work on this job as started.',
  start_forbidden:
    'This request changed nothing. Fixora does not say why here. If you think this is wrong, contact your company or Fixora.',
  start_changed:
    'Nothing was changed by this request. The job is shown below as Fixora holds it now.',
  start_invalid: 'Nothing was changed by this request.',
  start_key_reused:
    'Nothing was changed by this request. The job is shown below as Fixora holds it now.',
  start_not_delivered: 'Nothing was changed by this request. Try again in a moment.',
  start_unconfirmed:
    'It may or may not have been started. Checking with Fixora sends the same request again and cannot start it twice.',
  start_failed:
    'The last answer from Fixora does not say whether it was taken, so it may or may not have been started. Checking with Fixora sends the same request again and cannot start it twice.',
  start_offline: 'Nothing was kept to send later. Start work again once you are connected.',
});

const FIELD_WORDS: Readonly<Record<NamedField, string>> = Object.freeze({
  work_description: 'the scope of work (the text)',
  price: 'the price',
  price_total: 'the total of the price',
  price_line: 'an amount of the price',
});

/** Review MINOR-4 (D-10): a refusal that named the price gets the price title and the marker. */
const refusedPrice = (settled: Settled): boolean =>
  settled.kind === 'confirm_invalid' && settled.fields.some((f) => f !== 'work_description');
const settledTitle = (settled: Settled): string =>
  refusedPrice(settled) ? PRICE_REFUSED_TITLE : SETTLED_TITLES[settled.kind];

/** What the persistent live region says; empty while nothing has changed yet. */
export function announcementOf(outcome: Outcome | undefined): string {
  if (outcome === undefined) return '';
  if (outcome.kind === 'sending') {
    return outcome.action === 'start'
      ? 'Starting work. It is not started yet.'
      : 'Confirming your scope. It is not confirmed yet.';
  }
  if (outcome.kind === 'pending') {
    if (outcome.initial === true) return '';
    const start = outcome.intent.action === 'start';
    if (outcome.notTaken === true) {
      return start
        ? 'Fixora could not take your request right now. Nothing was changed by this request.'
        : 'Fixora could not take your scope right now. It was not saved.';
    }
    return start
      ? 'We could not confirm whether work was started. It may or may not have been started.'
      : 'We could not confirm whether your scope was confirmed. It may or may not have been confirmed.';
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
      data-scope-state={kind}
      data-testid="scope-result"
      aria-labelledby="scope-result-heading"
      tabIndex={-1}
      ref={focusRef}
    >
      <h2 id="scope-result-heading">{title}</h2>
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
  readonly handlers: ScopeHandlers;
  readonly focusRef?: Ref<HTMLElement> | undefined;
}) {
  if (outcome.kind === 'sending') {
    return outcome.action === 'start' ? (
      <Result kind="start_sending" title="Starting work" focusRef={focusRef}>
        <p>It is not started yet.</p>
      </Result>
    ) : (
      <Result kind="confirm_sending" title="Confirming your scope" focusRef={focusRef}>
        <p>It is not confirmed yet.</p>
      </Result>
    );
  }
  if (outcome.kind === 'pending') {
    const notTaken = outcome.notTaken === true;
    const { intent } = outcome;
    const unread = outcome.reference !== undefined;
    const kind: Settled['kind'] =
      intent.action === 'start'
        ? notTaken
          ? 'start_not_delivered'
          : unread
            ? 'start_failed'
            : 'start_unconfirmed'
        : notTaken
          ? 'confirm_not_delivered'
          : unread
            ? 'confirm_failed'
            : 'confirm_unconfirmed';
    return (
      <Result kind={kind} title={SETTLED_TITLES[kind]} focusRef={focusRef}>
        <p>{SETTLED_BODIES[kind]}</p>
        {intent.action === 'start' ? (
          <p data-testid="start-sent">You asked to start work on this job.</p>
        ) : (
          <>
            <p>You sent:</p>
            <blockquote data-testid="scope-sent-text">
              {(intent.body as ConfirmBody).work_description}
            </blockquote>
          </>
        )}
        <p>
          <button type="button" onClick={handlers.check} data-testid="scope-check">
            {notTaken ? 'Try again' : 'Check with Fixora'}
          </button>{' '}
          <button type="button" onClick={handlers.forget} data-testid="scope-forget">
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
      {settled.kind === 'confirm_below_minimum' ? (
        <p data-testid="scope-below-minimum">{belowMinimumWords(settled)}</p>
      ) : (
        <p>{SETTLED_BODIES[settled.kind]}</p>
      )}
      {settled.kind === 'confirm_invalid' && settled.fields.length > 0 ? (
        <p data-testid="scope-invalid-fields">
          Fixora named what it did not accept:{' '}
          {settled.fields.map((f) => FIELD_WORDS[f]).join(', ')}.
          {settled.fields.some((f) => f !== 'work_description')
            ? ' Your amounts are kept below.'
            : null}
        </p>
      ) : null}
      {refusedPrice(settled) ? <NotForRelease testId="scope-refused-not-for-release" /> : null}
      {settled.kind === 'confirm_failed' || settled.kind === 'start_failed' ? (
        <p>
          Support reference: <code data-testid="support-reference">{settled.reference}</code>
        </p>
      ) : null}
    </Result>
  );
}

function VersionText({ version }: { readonly version: ScopeVersionView }) {
  return (
    <>
      <p className="finding-text" data-testid="scope-version-text">
        {version.text}
      </p>
      <VersionPrice price={version.price} testId="scope-version-price" />
      <p className="notice">
        Recorded <time dateTime={version.recordedAt}>{whenHere(version.recordedAt)}</time>
      </p>
    </>
  );
}

/** The current scope as Fixora holds it. */
function CurrentScope({ view }: { readonly view: ScopeView }) {
  const { current } = view;
  if (current === null) {
    return <p data-testid="scope-none">No scope is confirmed on this job yet.</p>;
  }
  return (
    <section aria-labelledby="scope-current-heading" data-testid="scope-current">
      <h3 id="scope-current-heading" data-testid="scope-current-number">
        Current scope: version {String(current.number)}
      </h3>
      <VersionText version={current} />
      <p className="notice">Fixora keeps this version exactly as recorded; it cannot be edited.</p>
    </section>
  );
}

/** Every version, as the server lists them. */
function History({ view }: { readonly view: ScopeView }) {
  if (view.history.length === 0) return null;
  return (
    <section aria-labelledby="scope-history-heading" data-testid="scope-history">
      <h3 id="scope-history-heading">Scope versions</h3>
      <ul className="plain">
        {view.history.map((version) => {
          const isCurrent = view.current?.id === version.id;
          const proposed = view.proposedId === version.id;
          return (
            <li
              key={version.id}
              data-testid="scope-version"
              data-current={isCurrent ? 'yes' : 'no'}
            >
              <p>
                <strong data-testid="scope-version-number">Version {String(version.number)}</strong>
                {isCurrent ? ' (current)' : null}
                {proposed ? ' (proposed in a change waiting for a decision)' : null}
              </p>
              <VersionText version={version} />
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function ScopeForm({
  draft,
  handlers,
  problem,
  priceShown,
  inputRef,
}: {
  readonly draft: Draft;
  readonly handlers: ScopeHandlers;
  readonly problem: TextProblem | undefined;
  readonly priceShown: boolean;
  readonly inputRef: Ref<HTMLTextAreaElement>;
}) {
  const entry = readPriceEntry(draft.price);
  return (
    <form
      data-testid="scope-form"
      aria-labelledby="scope-form-heading"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        handlers.review();
      }}
    >
      <h3 id="scope-form-heading">Confirm the scope of work</h3>
      <label htmlFor="scope-input">The work you will do</label>
      <p id="scope-input-help" className="notice">
        Write the scope as you confirm it on site, from your own findings; revise it here until it
        is right. Confirming records it with Fixora as a scope version that cannot be edited
        afterwards, and Fixora checks it live: it is never kept to send later. Text that is not
        confirmed is lost if you leave this page. Up to {String(MAX_WORK_DESCRIPTION)} characters.
      </p>
      <textarea
        id="scope-input"
        data-testid="scope-input"
        rows={6}
        value={draft.text}
        aria-describedby={
          problem === undefined ? 'scope-input-help' : 'scope-input-help scope-problem'
        }
        aria-invalid={problem === undefined ? undefined : true}
        ref={inputRef}
        onChange={(event) => {
          handlers.edit({ ...draft, text: event.target.value });
        }}
      />
      {problem === undefined ? null : (
        <p id="scope-problem" className="notice" data-testid="scope-problem">
          {problem === 'empty'
            ? 'Write the scope of work before confirming.'
            : `The scope is longer than ${String(MAX_WORK_DESCRIPTION)} characters. Shorten it before confirming.`}
        </p>
      )}
      <PriceFields
        idPrefix="scope"
        draft={draft.price}
        entry={entry}
        showProblems={priceShown}
        onChange={(price) => {
          handlers.edit({ ...draft, price });
        }}
      />
      {entry.kind === 'unavailable' ? null : (
        <p>
          <button type="submit" data-testid="confirm-scope">
            Review the scope and price
          </button>
        </p>
      )}
    </form>
  );
}

/**
 * FIX-TECH-021 D-7: what will be sent, in place, before anything is: the words, each line and the
 * total, and the version they are based on. Nothing is stored or sent until "Yes".
 */
function ConfirmStep({
  confirming,
  handlers,
  headingRef,
}: {
  readonly confirming: Confirming;
  readonly handlers: ScopeHandlers;
  readonly headingRef?: Ref<HTMLHeadingElement> | undefined;
}) {
  return (
    <section aria-labelledby="scope-confirm-heading" data-testid="scope-confirm">
      <h3 id="scope-confirm-heading" tabIndex={-1} ref={headingRef}>
        Confirm this scope and price
      </h3>
      <p>
        Confirming records this scope and this price with Fixora as a new version that cannot be
        edited afterwards. The homeowner approves exactly this price. Nothing has been sent yet.
      </p>
      <p>The scope of work:</p>
      <blockquote data-testid="scope-confirm-text">{confirming.words}</blockquote>
      <p>The price Fixora will receive:</p>
      <PriceLines price={confirming.view} testId="scope-confirm-price" />
      <NotForRelease testId="scope-confirm-not-for-release" />
      <p>
        <button type="button" onClick={handlers.confirm} data-testid="scope-confirm-yes">
          Yes, confirm this scope and price
        </button>{' '}
        <button type="button" onClick={handlers.cancel} data-testid="scope-confirm-cancel">
          Not now
        </button>
      </p>
    </section>
  );
}

/** Words the person wrote that were not saved, kept visible (a refusal loses no draft). */
function UnsavedText({ draft }: { readonly draft: Draft }) {
  if (draft.text.trim() === '') return null;
  return (
    <section aria-labelledby="scope-unsaved-heading" data-testid="scope-unsaved">
      <h3 id="scope-unsaved-heading">Your words that were not saved</h3>
      <p className="notice">They are kept on this page only, so you can copy them.</p>
      <blockquote data-testid="scope-unsaved-text">{draft.text}</blockquote>
    </section>
  );
}

/**
 * D-9 (Client Experience Standard section 26): the version the screen read is stale. What Fixora
 * holds now, beside the person's unsent words; nothing is merged, nothing is resent, and a scope
 * conflict is escalated to a person rather than settled by the app.
 */
function ConflictView({
  view,
  draft,
  reference,
}: {
  readonly view: ScopeView;
  readonly draft: Draft;
  readonly reference: string | undefined;
}) {
  return (
    <section
      className="profile"
      aria-labelledby="scope-conflict-heading"
      data-testid="scope-conflict"
    >
      <h2 id="scope-conflict-heading">What Fixora holds now</h2>
      {view.current === null ? (
        <p data-testid="scope-conflict-none">No scope is confirmed on this job yet.</p>
      ) : (
        <div data-testid="scope-conflict-current">
          <p>
            <strong>Version {String(view.current.number)}</strong>
          </p>
          <VersionText version={view.current} />
        </div>
      )}
      <h3>Your words, not sent</h3>
      {draft.text.trim() === '' ? (
        <p>You had no words waiting.</p>
      ) : (
        <blockquote data-testid="scope-conflict-unsent">{draft.text}</blockquote>
      )}
      <p>
        {view.canConfirm
          ? 'Your words are kept in the form below. Compare them with what Fixora holds and confirm again only if they are still right.'
          : 'This scope cannot be confirmed from this screen now. Copy your words if you need them.'}
      </p>
      <p className="notice">
        If what Fixora holds is not the scope agreed on site, contact your company or Fixora before
        you start work.
        {reference === undefined ? null : (
          <>
            {' '}
            Support reference: <code data-testid="scope-conflict-reference">{reference}</code>
          </>
        )}
      </p>
    </section>
  );
}

/** The scope, the confirmation form and the start of work, from the server's read. */
export function ScopeRegion({
  view,
  draft,
  outcome,
  handlers,
  requestId,
  problem,
  inputRef,
  refreshing = false,
  confirming,
  confirmClosed = false,
  priceShown = false,
  confirmRef,
}: {
  readonly view: ScopeView;
  readonly draft: Draft;
  readonly outcome: Outcome | undefined;
  readonly handlers: ScopeHandlers;
  readonly requestId: string;
  readonly problem?: TextProblem | undefined;
  readonly inputRef?: Ref<HTMLTextAreaElement>;
  /** A re-read after an answer is in flight; no action is offered from the old view. */
  readonly refreshing?: boolean;
  /** FIX-TECH-021 D-7: the open confirm state, if any. */
  readonly confirming?: Confirming | undefined;
  /** FIX-TECH-021 D-7: a read closed the confirm state because what it named changed. */
  readonly confirmClosed?: boolean;
  /** FIX-TECH-021 D-6: the person asked to review, so price problems are shown. */
  readonly priceShown?: boolean;
  readonly confirmRef?: Ref<HTMLHeadingElement> | undefined;
}) {
  const busy = outcome?.kind === 'sending' || outcome?.kind === 'pending' || refreshing;
  const conflict =
    outcome?.kind === 'settled' &&
    (outcome.settled.kind === 'confirm_conflict' || outcome.settled.kind === 'confirm_key_reused');
  const findings = findingsPath(requestId);
  const changes = scopeChangePath(requestId);
  const parts = partsPath(requestId);
  const tasks = tasksPath(requestId);
  const evidence = evidencePath(requestId);
  const complete = completePath(requestId);
  let confirmPart: ReactNode = null;
  // review MINOR-2: offered only while the read still names what the confirm state names
  const named = confirming !== undefined && stillNamed(confirming, readNow(view));
  if (!busy && named) {
    confirmPart = (
      <ConfirmStep confirming={confirming} handlers={handlers} headingRef={confirmRef} />
    );
  } else if (!busy && view.canConfirm) {
    confirmPart = (
      <ScopeForm
        draft={draft}
        handlers={handlers}
        problem={problem}
        priceShown={priceShown}
        inputRef={inputRef ?? null}
      />
    );
  } else if (!busy && view.current === null) {
    confirmPart = (
      <p data-testid="scope-closed">
        The scope cannot be confirmed from this screen right now. Accepting the job and recording
        your findings are on the findings screen.
      </p>
    );
  }
  let startPart: ReactNode = null;
  if (!busy && view.canStart) {
    startPart = (
      <section aria-labelledby="start-heading" data-testid="start-offer">
        <h3 id="start-heading">Start work</h3>
        <p>Fixora allows the start of work on this job now, on the scope shown above.</p>
        <p>
          <button type="button" onClick={handlers.start} data-testid="start-work">
            Start work
          </button>
        </p>
      </section>
    );
  } else if (!busy) {
    // review m5: the server's own word, shown as such (display only, D-3 stays the only gate)
    startPart = view.workInProgress ? (
      <p data-testid="start-done">Fixora holds the work on this job as in progress.</p>
    ) : (
      <>
        <p data-testid="start-closed">
          {view.current === null
            ? 'Work cannot be started yet: Fixora has no confirmed scope for this job.'
            : 'Fixora does not offer the start of work on this job right now.'}
        </p>
        {view.current === null ? null : (
          <p>
            The visit is on{' '}
            <Link className="in-text" href={ROUTES.schedule} data-testid="scope-schedule-link">
              your schedule
            </Link>
            .
          </p>
        )}
      </>
    );
  }
  return (
    <>
      {conflict ? <ConflictView view={view} draft={draft} reference={outcome.reference} /> : null}
      <section className="profile" aria-labelledby="scope-heading" data-testid="scope">
        <h2 id="scope-heading">Scope of work</h2>
        <CurrentScope view={view} />
        {view.proposedId === null ? null : (
          <p data-testid="scope-pending">
            A proposed change to this scope is waiting for a decision.
          </p>
        )}
        {confirmClosed ? (
          <p className="notice" data-testid="scope-confirm-closed">
            The job changed while you were reviewing it, so the confirmation was closed and nothing
            was sent. Check the scope as Fixora holds it now.
          </p>
        ) : null}
        {confirmPart}
        {!conflict && (busy || !view.canConfirm) ? <UnsavedText draft={draft} /> : null}
        {startPart}
        <History view={view} />
        {/* FIX-TECH-009 D-1: not offered while a send or re-read is in flight (the view is about to change) */}
        {changes === undefined || busy ? null : (
          <p>
            <Link href={changes} data-testid="scope-change-link">
              Changes to this scope
            </Link>
          </p>
        )}
        {/* FIX-TECH-011 D-1: below the scope's controls, and not drawn while a send or re-read is in flight */}
        {parts === undefined || busy ? null : (
          <p>
            <Link href={parts} data-testid="scope-parts-link">
              Parts used on this job
            </Link>
          </p>
        )}
        {/* FIX-TECH-022 D-1: beside the parts link, and like it not drawn while a send or re-read is in flight */}
        {tasks === undefined || busy ? null : (
          <p>
            <Link href={tasks} data-testid="scope-tasks-link">
              Tasks done on this job
            </Link>
          </p>
        )}
        {/* FIX-TECH-010 D-1: after the parts link, and like it not drawn while a send or re-read is in flight */}
        {evidence === undefined || busy ? null : (
          <p>
            <Link href={evidence} data-testid="scope-evidence-link">
              Photos of this job
            </Link>
          </p>
        )}
        {/* FIX-TECH-012 D-1: after the photos link, and like it not drawn while a send or re-read is in flight */}
        {complete === undefined || busy ? null : (
          <p>
            <Link href={complete} data-testid="scope-complete-link">
              Complete the work
            </Link>
          </p>
        )}
        {findings === undefined ? null : (
          <p>
            <Link href={findings} data-testid="scope-findings-link">
              Your findings on this job
            </Link>
          </p>
        )}
      </section>
    </>
  );
}

/** The presentational body (static-markup testable). */
export function ScopeBody({
  screen,
  draft,
  outcome,
  handlers,
  requestId,
  problem,
  focusRef,
  inputRef,
  refreshing = false,
  confirming,
  confirmClosed = false,
  priceShown = false,
  confirmRef,
}: {
  readonly screen: Screen;
  readonly draft: Draft;
  readonly outcome: Outcome | undefined;
  readonly handlers: ScopeHandlers;
  readonly requestId: string;
  readonly problem?: TextProblem | undefined;
  readonly focusRef?: Ref<HTMLElement> | undefined;
  readonly inputRef?: Ref<HTMLTextAreaElement>;
  readonly refreshing?: boolean;
  readonly confirming?: Confirming | undefined;
  readonly confirmClosed?: boolean;
  readonly priceShown?: boolean;
  readonly confirmRef?: Ref<HTMLHeadingElement> | undefined;
}) {
  const busy = outcome?.kind === 'sending' || refreshing;
  const reread = busy ? null : (
    <p>
      <button type="button" onClick={handlers.reload} data-testid="scope-refresh">
        Read the scope again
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
            data-testid={`scope-${screen.phase}`}
            aria-labelledby="scope-closed-heading"
          >
            <h2 id="scope-closed-heading">
              {screen.phase === 'unreadable'
                ? 'The scope could not be shown'
                : 'The scope of this job is not available to you'}
            </h2>
            <p>
              {screen.phase === 'absent'
                ? 'Fixora lists no work order of this job for you, so no scope can be confirmed here.'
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
          <ScopeRegion
            view={screen.view}
            draft={draft}
            outcome={outcome}
            handlers={handlers}
            requestId={requestId}
            problem={problem}
            refreshing={refreshing}
            confirming={confirming}
            confirmClosed={confirmClosed}
            priceShown={priceShown}
            confirmRef={confirmRef}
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
      <div aria-live="polite" aria-atomic="true" data-testid="scope-live" style={VISUALLY_HIDDEN}>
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

/**
 * FIX-TECH-019 Part 2 D-4: what the scope screen holds unsent: the in-place confirmation open, or
 * words or a price typed with no send in flight or waiting for an answer, in every phase.
 */
export function unsentStage(
  screen: Screen,
  draft: Draft,
  outcome: Outcome | undefined,
  confirming: Confirming | undefined,
): AbandonStage | undefined {
  if (screen.phase === 'ready' && confirming !== undefined) return 'confirm_open';
  // the words and price stay on the page in every phase (a failed read shows them as not saved)
  if (draft.text.trim() === '' && isEmptyPriceDraft(draft.price)) return undefined;
  return outcome?.kind === 'sending' || outcome?.kind === 'pending' ? undefined : 'entry_unsent';
}

/** The scope of one job: find its work order, read the scope, send one command at a time, show the server's answer. */
export function ScopeScreen({ requestId }: { readonly requestId: string }) {
  const { api, session, reporter } = useServices();
  // G-CMD-RETRY-PERSON-1: the screen's ONE binding, taken at mount (plan section 0)
  const bound = useMountBinding();
  const valid = isRequestId(requestId);
  const [screen, setScreen] = useState<Screen>({ phase: 'loading' });
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [outcome, setOutcome] = useState<Outcome | undefined>(undefined);
  const [problem, setProblem] = useState<TextProblem | undefined>(undefined);
  // FIX-TECH-021 D-6, D-7: price problems shown after a review; the in-place confirm state
  const [priceShown, setPriceShown] = useState(false);
  const [confirming, setConfirming] = useState<Confirming | undefined>(undefined);
  const [confirmClosed, setConfirmClosed] = useState(false);
  const confirmingRef = useRef<Confirming | undefined>(undefined);
  const confirmRef = useRef<HTMLHeadingElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [focusTick, setFocusTick] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [store] = useState<ScopeIntentStore>(() => deviceScopeIntentStore());
  const [gate] = useState<ReadGate>(() => createReadGate());
  const mounted = useRef(true);
  const sendingRef = useRef(false);
  const viewRef = useRef<ScopeView | undefined>(undefined);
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
  const route = '/jobs/[requestId]/scope';
  // FIX-TECH-019 Part 2: the screen's one holdsUnsent signal
  const unsent = useHoldsUnsent(route, unsentStage(screen, draft, outcome, confirming), draft);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      gate.close();
    };
  }, [gate]);

  /** The owner's unresolved send of this job; nothing while the owner is not known. */
  const held = useCallback((): ScopeIntent | undefined => {
    const owner = ownerRef.current;
    return owner === undefined ? undefined : store.peek(requestId, owner);
  }, [store, requestId]);

  const announce = useCallback((next: Outcome | undefined) => {
    if (!mounted.current) return;
    setOutcome(next);
    setFocusTick((n) => n + 1);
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
      confirmingRef.current = undefined;
      setConfirming(undefined);
      setScreen({ phase: 'error', ...refusal });
      setRefreshing(false);
    },
    [gate],
  );

  /** Sends the stored intent; the screen only ever shows what the server answered. */
  const run = useCallback(
    async (intent: ScopeIntent) => {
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
        const outcomeOf = await sendScopeIntent(api, gate.session, intent);
        // G-OWNER-BIND-2: a retry dropped after a renewal to someone else: nothing more is done here
        if (gate.stopped()) return;
        const heard = accountRefusalOf(outcomeOf);
        if (heard !== undefined) refused(heard);
        const settled: ScopeSettled =
          intent.action === 'start' ? settleStart(outcomeOf) : settleConfirm(outcomeOf);
        if (resolvesScope(settled)) store.resolve(requestId, intent.idempotencyKey, intent.ownerId);
        if (!resolvesScope(settled)) {
          announce({
            kind: 'pending',
            intent,
            ...(settled.kind === 'confirm_not_delivered' || settled.kind === 'start_not_delivered'
              ? { notTaken: true }
              : {}),
            // review m1: an answer this app could not read keeps its key and its support reference
            ...(settled.kind === 'confirm_failed' || settled.kind === 'start_failed'
              ? { reference: settled.reference }
              : {}),
          });
          return;
        }
        if (settled.kind === 'confirmed') {
          reporter.report({ kind: 'funnel', name: 'scope_confirmation_completed', route });
          if (mounted.current) setDraft(EMPTY_DRAFT);
        } else if (settled.kind === 'started') {
          reporter.report({ kind: 'funnel', name: 'work_started', route });
        } else if (isConfirmRefusal(settled) && mounted.current) {
          // a refusal loses no draft: the words sent are the words kept (the intent is the owner's own);
          // the typed amounts stay as the person typed them (FIX-TECH-021 D-10)
          const sent = intent.body as ConfirmBody;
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
        // read again so the page shows the server's scope and what it accepts now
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
        // another person now: nothing of the earlier person stays on the screen
        setDraft(EMPTY_DRAFT);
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
        () => loadScope(api, workOrderId, correlationId),
        isExpiredAnswer,
      );
      if (!latest()) return;
      if (!read.ok) {
        const state = classifyFailure(read.failure);
        reporter.report({ kind: 'error', name: 'load_failed', route, state, correlationId });
        apply({ phase: 'error', state, reference: read.failure.correlationId });
        return;
      }
      if (read.data.kind !== 'scope') {
        apply({ phase: read.data.kind });
        return;
      }
      const { view } = read.data;
      viewRef.current = view;
      // FIX-TECH-021 D-7: the confirm state closes by itself when what it names changed
      const open = confirmingRef.current;
      if (open !== undefined && !stillNamed(open, readNow(view))) {
        confirmingRef.current = undefined;
        setConfirming(undefined);
        setConfirmClosed(true);
      }
      reporter.report({ kind: 'funnel', name: 'scope_viewed', route });
      apply({ phase: 'ready', view });
    })();
  }, [api, session, reporter, requestId, attempt, store, valid, gate, say]);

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
  const begin = (action: 'confirm' | 'start', body: ConfirmBody | StartBody): void => {
    const view = viewRef.current;
    const owner = ownerRef.current;
    if (view === undefined || owner === undefined) return;
    const begun = store.begin(requestId, owner, view.workOrderId, action, body);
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

  const closeConfirm = (): void => {
    confirmingRef.current = undefined;
    setConfirming(undefined);
  };

  const handlers: ScopeHandlers = {
    edit: (next) => {
      setDraft(next);
      if (problem !== undefined && textProblem(next.text, MAX_WORK_DESCRIPTION) === undefined) {
        setProblem(undefined);
      }
    },
    // FIX-TECH-021 D-6, D-7: everything is checked here, before anything is stored or sent
    review: () => {
      const view = viewRef.current;
      if (view === undefined || refreshing || !view.canConfirm || sendingRef.current) return;
      setConfirmClosed(false);
      // review m2: the server's own count (code points) and the exact price, as a pure step that
      // never makes a request body (lib/confirm-state.ts reviewDraft)
      const reviewed = reviewDraft(readNow(view), draft, MAX_WORK_DESCRIPTION);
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
      setFocusTick((n) => n + 1);
    },
    cancel: () => {
      refocusRef.current = true;
      closeConfirm();
    },
    confirm: () => {
      const view = viewRef.current;
      const named = confirmingRef.current;
      if (view === undefined || named === undefined || refreshing || sendingRef.current) return;
      // the confirm state names one version of one work order; anything else sends nothing
      if (!stillNamed(named, readNow(view))) {
        closeConfirm();
        setConfirmClosed(true);
        return;
      }
      // D-7: final scope confirmation needs live server validation; nothing is kept to send later
      if (!isOnline()) {
        closeConfirm();
        announce({ kind: 'settled', settled: { kind: 'confirm_offline' } });
        return;
      }
      reporter.report({ kind: 'funnel', name: 'scope_confirmation_started', route });
      const body: ConfirmBody = confirmedBody(named);
      closeConfirm();
      begin('confirm', body);
    },
    start: () => {
      const view = viewRef.current;
      if (view === undefined || refreshing || !view.canStart || sendingRef.current) return;
      if (!isOnline()) {
        announce({ kind: 'settled', settled: { kind: 'start_offline' } });
        return;
      }
      const body: StartBody = { expected_version: view.version };
      begin('start', body);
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
      if (mine.action === 'confirm' && draft.text.trim() === '') {
        const sent = mine.body as ConfirmBody;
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
      <ScopeBody
        screen={screen}
        draft={draft}
        outcome={outcome}
        handlers={handlers}
        requestId={requestId}
        problem={problem}
        focusRef={focusRef}
        inputRef={inputRef}
        refreshing={refreshing}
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
