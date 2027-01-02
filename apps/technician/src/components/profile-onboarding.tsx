'use client';

import {
  type ClientState,
  type TechnicianResponse,
  classifyFailure,
  createCorrelation,
} from '@fixora/api-client';
import { type ReactNode, type Ref, useCallback, useEffect, useRef, useState } from 'react';

import { type ActionIntentStore, deviceActionIntentStore } from '../lib/action-intents';
import { useMountBinding, useServices } from '../lib/app-context';
import { isOnline } from '../lib/connectivity';
import { type OwnerRefusal, ownerAllows } from '../lib/owner';
import {
  type ProfileAction,
  beginStep,
  resolvesStep,
  sendStep,
  settleStep,
  subjectOf,
} from '../lib/profile-onboarding';
import { keptSend } from '../lib/kept-sends';
import { stillStored } from '../lib/shown-send';
import { type AccountRefusal, isAccountRefusal } from '../lib/refusal';
import { StateView } from './state-view';
import type { SendNoticeKind } from './send-notice';

/**
 * The technician's own start and submit (FIX-VS-003 section 7.5). Shown on the home screen where the
 * "no technician profile" state used to be the end of the road: a company with an open slot offers
 * "Start your technician profile", a started record offers "Submit profile for review". Each button
 * is one intent with one stored idempotency key, reused on every retry; the outcome is the server's.
 */

/** What the flow stands on: an open slot to start, a started record to submit, or done. */
export type Base =
  | { readonly kind: 'start'; readonly slot: { readonly id: string; readonly version: number } }
  | { readonly kind: 'started'; readonly technician: TechnicianResponse }
  | { readonly kind: 'submitted'; readonly technician: TechnicianResponse };

/** What the last attempt came to; nothing beyond what the state or code proves. */
export type Notice =
  | { readonly kind: 'unconfirmed' }
  | { readonly kind: 'offline' }
  | { readonly kind: 'forbidden' }
  | { readonly kind: 'failed'; readonly state: ClientState; readonly reference: string };

export interface Flow {
  readonly base: Base;
  readonly sending: boolean;
  readonly notice?: Notice | undefined;
}

export interface FlowHandlers {
  readonly start: () => void;
  readonly submit: () => void;
  /** The same intent again: the stored key, so the server replays a step it already did. */
  readonly again: () => void;
}

/** Only what the server's answer proves; the card below it carries the status copy. */
export const SUBMITTED_HEADING = 'Your profile is submitted';
export const SUBMITTED_TEXT =
  'You have nothing to do right now. Fixora checks it, and this page shows each step.';

const actionOf = (base: Base): ProfileAction | undefined =>
  base.kind === 'start' ? 'profile_start' : base.kind === 'started' ? 'profile_submit' : undefined;

/** What the persistent live region says; empty while nothing has happened yet. */
export function announcementOf(flow: Flow): string {
  if (flow.sending) {
    return flow.base.kind === 'start'
      ? 'Starting your profile. It is not confirmed yet.'
      : 'Submitting your profile. It is not confirmed yet.';
  }
  if (flow.notice?.kind === 'unconfirmed') return 'We could not confirm this with Fixora.';
  if (flow.notice?.kind === 'offline') return 'You are offline. Nothing was sent.';
  if (flow.notice?.kind === 'forbidden') return 'The server did not allow this.';
  if (flow.notice?.kind === 'failed')
    return 'Fixora could not answer. See the message on the page.';
  if (flow.base.kind === 'submitted') return `${SUBMITTED_HEADING}. ${SUBMITTED_TEXT}`;
  return '';
}

const VISUALLY_HIDDEN = {
  position: 'absolute',
  width: 1,
  height: 1,
  overflow: 'hidden',
  clip: 'rect(0 0 0 0)',
  whiteSpace: 'nowrap',
} as const;

function NoticeView({
  notice,
  onAgain,
}: {
  readonly notice: Notice;
  readonly onAgain: () => void;
}) {
  switch (notice.kind) {
    case 'unconfirmed':
      return (
        <section className="state" data-state="profile_unconfirmed" data-icon="alert">
          <h3>We could not confirm this with Fixora</h3>
          <p>
            It is not final: Fixora may or may not have received it. Try again; it cannot be done
            twice.
          </p>
          <p>
            <button type="button" onClick={onAgain} data-testid="profile-again">
              Try again
            </button>
          </p>
        </section>
      );
    case 'offline':
      return <StateView state="offline" onRetry={onAgain} alwaysRetry />;
    case 'forbidden':
      return (
        <section className="state" data-state="profile_forbidden" data-icon="lock">
          <h3>This is not available to you</h3>
          <p>The server did not allow this. Nothing was changed.</p>
        </section>
      );
    case 'failed':
      return <StateView state={notice.state} reference={notice.reference} />;
  }
}

/** The presentational body of the flow (static-markup testable). */
export function FlowBody({
  flow,
  contractorName,
  handlers,
  cardFor,
  focusRef,
}: {
  readonly flow: Flow;
  readonly contractorName: string | undefined;
  readonly handlers: FlowHandlers;
  /** The record's card (the home screen's profile card), shown below the submit. */
  readonly cardFor: (technician: TechnicianResponse) => ReactNode;
  readonly focusRef?: Ref<HTMLElement> | undefined;
}) {
  const live = (
    <div
      role="status"
      aria-live="polite"
      aria-atomic="true"
      data-testid="profile-live-region"
      style={VISUALLY_HIDDEN}
    >
      {announcementOf(flow)}
    </div>
  );
  const notice =
    flow.notice === undefined ? null : (
      <div tabIndex={-1} ref={focusRef as Ref<HTMLDivElement> | undefined}>
        <NoticeView notice={flow.notice} onAgain={handlers.again} />
      </div>
    );
  const { base } = flow;
  if (base.kind === 'submitted') {
    return (
      <>
        {live}
        <section
          className="state"
          data-state="profile_submitted"
          data-icon="check"
          aria-labelledby="profile-submitted-heading"
          data-card={base.technician.id}
          tabIndex={-1}
          ref={focusRef}
        >
          <h2 id="profile-submitted-heading">{SUBMITTED_HEADING}</h2>
          <p data-testid="profile-submitted">{SUBMITTED_TEXT}</p>
        </section>
        {cardFor(base.technician)}
      </>
    );
  }
  if (base.kind === 'start') {
    return (
      <>
        {live}
        <section
          className="state"
          data-state="profile_claimable"
          data-icon="flag"
          aria-labelledby={`profile-start-${base.slot.id}`}
        >
          <h2 id={`profile-start-${base.slot.id}`}>Start your technician profile</h2>
          <p>
            {contractorName === undefined
              ? 'Your company has an open technician profile you can start.'
              : `${contractorName} has an open technician profile you can start.`}{' '}
            Starting it links it to the account you are signed in with.
          </p>
          {contractorName === undefined ? (
            <p className="notice">The company name is not available right now.</p>
          ) : null}
          {notice}
          <p>
            <button
              type="button"
              onClick={handlers.start}
              disabled={flow.sending}
              data-testid="profile-start"
            >
              {flow.sending ? 'Starting...' : 'Start your technician profile'}
            </button>
          </p>
        </section>
      </>
    );
  }
  return (
    <>
      {live}
      <section
        className="state"
        data-state="profile_started"
        aria-labelledby={`profile-submit-${base.technician.id}`}
        data-card={base.technician.id}
        tabIndex={-1}
        ref={flow.notice === undefined ? focusRef : undefined}
      >
        <h2 id={`profile-submit-${base.technician.id}`}>Your profile is started</h2>
        <p>Submit it so that Fixora can check it. You do not need to fill in anything else here.</p>
        {notice}
        <p>
          <button
            type="button"
            onClick={handlers.submit}
            disabled={flow.sending}
            data-testid="profile-submit"
          >
            {flow.sending ? 'Submitting...' : 'Submit profile for review'}
          </button>
        </p>
      </section>
      {cardFor(base.technician)}
    </>
  );
}

/**
 * FIX-TECH-OWNER-BIND review: what the flow does when the owner check stops a stored step. Another
 * person: the context is read again (`onOwnerChanged`); no answer: the failed notice. Nothing is sent.
 */
export function stepRefusal(
  base: Base,
  show: (next: Flow) => void,
  onOwnerChanged: (() => void) | undefined,
): OwnerRefusal {
  return {
    failed: (failure) => {
      show({
        base,
        sending: false,
        notice: {
          kind: 'failed',
          state: classifyFailure(failure),
          reference: failure.correlationId,
        },
      });
    },
    other: () => {
      onOwnerChanged?.();
    },
  };
}

/**
 * One company's flow. `onRefused` is called when the server refused the step as a conflict (the
 * slot went to someone else, the version moved on): the screen then reads the state again once and
 * says the step could not be done.
 */
export function ProfileOnboarding({
  initial,
  ownerId,
  contractorName,
  onRefused,
  onSend,
  onBusy,
  onOwnerChanged,
  onSentElsewhere,
  onAccountRefused,
  cardFor,
}: {
  readonly initial: Exclude<Base, { kind: 'submitted' }>;
  /** FIX-TECH-OWNER-BIND: the signed-in person as the server named them in the context read. */
  readonly ownerId: string | undefined;
  readonly contractorName: string | undefined;
  readonly onRefused: (action: ProfileAction) => void;
  /** A step is being sent: an earlier screen notice no longer applies. */
  readonly onSend?: () => void;
  /** A step has begun (`true`) or ended: what a read started before it says is no longer the latest. */
  readonly onBusy?: (busy: boolean) => void;
  /** Review MINOR-1: the server now names someone else; the context is read again, nothing is sent. */
  readonly onOwnerChanged?: () => void;
  /** Another tab answered or forgot this step: the screen says so, over the state it reads again. */
  readonly onSentElsewhere?: (why: SendNoticeKind) => void;
  /** The account is refused, by the step or the check before it: no company is shown any more. */
  readonly onAccountRefused?: (refusal: AccountRefusal) => void;
  readonly cardFor: (technician: TechnicianResponse) => ReactNode;
}) {
  const { api, reporter } = useServices();
  // G-CMD-RETRY-PERSON-1: the screen's ONE binding, taken at mount (plan section 0)
  const bound = useMountBinding();
  const [store] = useState<ActionIntentStore>(() => deviceActionIntentStore());
  const [flow, setFlow] = useState<Flow>({ base: initial, sending: false });
  const live = useRef(true);
  const sendingRef = useRef(false);
  /** The key of this screen's send while it has no final answer: its buttons mean that very send. */
  const unanswered = useRef<string | undefined>(undefined);
  const focusRef = useRef<HTMLElement>(null);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const show = useCallback((next: Flow) => {
    if (live.current) setFlow(next);
  }, []);

  const { notice } = flow;
  useEffect(() => {
    if (notice?.kind === 'failed' && isAccountRefusal(notice.state)) {
      onAccountRefused?.({ state: notice.state, reference: notice.reference });
    }
  }, [notice, onAccountRefused]);

  const run = useCallback(
    async (base: Base) => {
      const action = actionOf(base);
      if (action === undefined || base.kind === 'submitted' || sendingRef.current) return;
      const id = base.kind === 'start' ? base.slot.id : base.technician.id;
      const version = base.kind === 'start' ? base.slot.version : base.technician.version;
      if (!isOnline()) {
        show({ base, sending: false, notice: { kind: 'offline' } });
        return;
      }
      const sentElsewhere = (why: SendNoticeKind = 'elsewhere'): void => {
        // one that cannot be checked now is still the one this page waits for
        if (why === 'elsewhere' || why === 'missing') unanswered.current = undefined;
        show({ base, sending: false });
        onSentElsewhere?.(why);
        onOwnerChanged?.();
      };
      // answered or forgotten in another tab since: nothing is sent in its place under a new key
      if (
        unanswered.current !== undefined &&
        stillStored(store.peek(subjectOf(action, id), ownerId), unanswered.current) === undefined
      ) {
        sentElsewhere();
        return;
      }
      const intent = beginStep(store, ownerId, action, id, version);
      if (intent === 'unreadable') {
        show({ base, sending: false });
        onSentElsewhere?.('unchecked');
        return;
      }
      if (intent === undefined) {
        // no owner known, or a newer screen has already sent a later step: the record is read again
        onOwnerChanged?.();
        return;
      }
      unanswered.current = intent.idempotencyKey;
      const setBusy = (busy: boolean): void => {
        sendingRef.current = busy;
        onBusy?.(busy);
      };
      setBusy(true);
      try {
        // review MINOR-1: the person signed in is read again right before the stored key goes out
        const gate = await ownerAllows(
          api,
          bound,
          intent.ownerId,
          createCorrelation().correlationId,
          stepRefusal(base, show, onOwnerChanged),
          keptSend(() => store.standing(intent.ownerId, intent.idempotencyKey), sentElsewhere),
        );
        if (gate === undefined) return;
        onSend?.();
        show({ base, sending: true });
        const settled = settleStep(await sendStep(api, gate.session, id, intent));
        // G-OWNER-BIND-1: a retry dropped after a renewal to someone else: nothing more is done here
        if (gate.stopped()) return;
        if (resolvesStep(settled)) {
          store.resolve(subjectOf(action, id), ownerId, intent.idempotencyKey);
          unanswered.current = undefined;
        }
        const route = '/home';
        switch (settled.kind) {
          case 'done':
            if (action === 'profile_start') {
              reporter.report({ kind: 'funnel', name: 'technician_profile_started', route });
              show({ base: { kind: 'started', technician: settled.technician }, sending: false });
            } else {
              reporter.report({ kind: 'funnel', name: 'technician_profile_submitted', route });
              show({
                base: { kind: 'submitted', technician: settled.technician },
                sending: false,
              });
            }
            return;
          case 'refused':
            show({ base, sending: false });
            onRefused(action);
            return;
          case 'expired':
            // nothing was done: the app's in-place sign-in is shown above, and the next press
            // after signing in again sends the same stored key (when the owner re-check after a
            // renewal is itself refused as expired, G-OWNER-BIND-1, the failed notice is shown
            // instead; the stored key is kept, so the next press still sends the same key)
            show({ base, sending: false });
            return;
          case 'unconfirmed':
          case 'forbidden':
            show({ base, sending: false, notice: { kind: settled.kind } });
            return;
          case 'failed':
            reporter.report({
              kind: 'error',
              name: 'technician_profile_step_failed',
              route,
              state: settled.state,
              correlationId: settled.reference,
            });
            show({
              base,
              sending: false,
              notice: {
                kind: 'failed',
                state: settled.state,
                reference: settled.reference,
              },
            });
            return;
        }
      } finally {
        setBusy(false);
      }
    },
    [
      api,
      bound,
      reporter,
      store,
      ownerId,
      show,
      onRefused,
      onSend,
      onBusy,
      onOwnerChanged,
      onSentElsewhere,
    ],
  );

  const focusKey = `${flow.base.kind}:${flow.notice?.kind ?? ''}:${String(flow.sending)}`;
  const initialKey = useRef(focusKey);
  useEffect(() => {
    // the state the screen opened in takes no focus; a change of step or a notice does (its button
    // is gone or moved)
    if (focusKey !== initialKey.current && !flow.sending) focusRef.current?.focus();
  }, [focusKey, flow.sending]);

  const handlers: FlowHandlers = {
    start: () => {
      void run(flow.base);
    },
    submit: () => {
      void run(flow.base);
    },
    again: () => {
      void run(flow.base);
    },
  };
  return (
    <FlowBody
      flow={flow}
      contractorName={contractorName}
      handlers={handlers}
      cardFor={cardFor}
      focusRef={focusRef}
    />
  );
}
