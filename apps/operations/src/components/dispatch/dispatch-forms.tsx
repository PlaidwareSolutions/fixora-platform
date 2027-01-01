'use client';

import { CARRIED_OUT_BEFORE } from '@fixora/staff-shell';
import type { MatchingResponse } from '@fixora/api-client';
import { type ReactNode, useEffect, useState } from 'react';

import { DISPATCH_ASSIGN_PERMISSION, holdsAny } from '../../lib/access';
import { useServices } from '../../lib/app-context';
import { UUID } from '../../lib/dispatch/bodies';
import type { DispatchCaseLink } from '../../lib/dispatch/case-link';
import {
  CONTACT_CHANNELS,
  CONTACT_OUTCOMES,
  type ContactOutcome,
  type CustomerContact,
  type CustomerQuestion,
  type CustomerWish,
  contactLabel,
  customerWish,
  isChannel,
  isOutcome,
} from '../../lib/dispatch/contact';
import {
  DISPATCH_ESCALATION_REASONS,
  type ReasonOption,
  TAKEOVER_REASONS,
  isListed,
} from '../../lib/reason-codes';
import { ReasonSelect } from '../reason-select';
import {
  type DispatchDeps,
  type DispatchResult,
  assignTechnician,
  closeBecauseAsked,
  escalate,
  generateCandidates,
  offerJob,
  askCustomer,
  contactIntent,
  recordContact,
  startMatching,
  takeOver,
} from '../../lib/dispatch/dispatch-api';
import type { DispatchAction } from '../../lib/dispatch/offer';
import type { DispatchRefusal } from '../../lib/dispatch/refusals';
import type { MatchCandidate } from '../../lib/dispatch/use-dispatch-data';
import { type ActionReportNames, useAction } from '../../lib/review/use-action';
import { useDraft } from '../../lib/review/use-draft';
import { ActionPanel } from '../review/action-panel';
import { useShell } from '../../lib/shell-context';
import { readableCode } from '../../lib/words';
import { shortRef } from '../review/labels';
import { dispatchReason, requestStateLabel } from './labels';
import { AnswerNotice, type DispatchAnswer, TECHNICIAN_LIST } from './dispatch-notice';
import { type RefusedSince, TechnicianPicker, readSince } from './technician-picker';

/**
 * The dispatch commands of the workbench (FIX-OPSW-006 D-4 to D-9). Each form is rendered only for
 * what `dispatchOffer` derives from the state the server read; the server decides each command and
 * its refusal is shown. Every statement says what the command changes before it is confirmed (the
 * wording is functional, not final). Typed values are held in the in-memory draft store; no reason,
 * code or id is reported.
 */

/**
 * Section 15 names (OD-W8-26 A): a completed dispatch action, and a refused or failed one. One name
 * for every action on purpose (review N-6): the specification's section 15 names one dispatch event,
 * `dispatch_override_completed`, and no per-action name is defined; the action is the closed
 * `<action>:<ok|refused|failed>` state of the report, so each action is still told apart without an
 * invented event name.
 */
export const DISPATCH_REPORTS: ActionReportNames = Object.freeze({
  ok: 'dispatch_override_completed',
  failed: 'dispatch_action',
  route: '/ops/dispatch',
});

/** What the server's answer to an assign on this screen told; no read tells it again. */
export interface ToldHere {
  /** The last assign; it holds while the request is at the version of that answer. */
  readonly assigned?: { readonly technicianId: string; readonly version: number };
}

export const NOTHING_TOLD: ToldHere = Object.freeze({});

export interface DispatchContext {
  readonly deps: DispatchDeps;
  /** The draft scope of this workbench (`dispatchScope`). */
  readonly scope: string;
  readonly requestId: string;
  /** A command answered: read everything again and show the message. */
  readonly onDone: (message: string) => void;
  /** Read everything again (the server's answer says the request is not as shown). */
  readonly onRefetch: () => void;
  /** A refusal that replaces the screen (the second factor). */
  readonly onBlock: (refusal: DispatchRefusal) => void;
  /** The server's last refusal and what it answers; `undefined` clears it. */
  readonly onNotice: (refusal: DispatchRefusal | undefined, from?: string) => void;
  /** That refusal, for the panel it answers to show; one whose panel is gone is not here. */
  readonly answer?: DispatchAnswer | undefined;
  /** The case this request was linked to on this screen (Part 2, P2-3), if any. */
  readonly caseLink?: DispatchCaseLink | undefined;
  readonly told?: ToldHere | undefined;
  readonly onTold?: ((told: ToldHere) => void) | undefined;
  /** The server answered the case command: keep the link. */
  readonly onCaseLink?: ((link: DispatchCaseLink) => void) | undefined;
}

const applied = (replayed: boolean): string =>
  replayed ? ' This request had already been applied; nothing was applied twice.' : '';

/** What a refusal does to the screen; the takeover's fresh sign-in is D-8. Nothing is resent here. */
export function useDispatchRefusalHandler(
  context: DispatchContext,
  from: string,
): (refusal: DispatchRefusal) => void {
  const { session, notices } = useServices();
  return (refusal) => {
    context.onNotice(refusal, from);
    if (refusal.effect === 'second_factor') context.onBlock(refusal);
    else if (refusal.effect === 'refetch') context.onRefetch();
    else if (refusal.effect === 'step_up') {
      // FIX-OPSW-007 D-10 (FIX-MGMT-001 D10): the gate shows the sign-in form in place; what was
      // typed stays in the draft store above it, and the same request is confirmed again after
      notices.raise('recent_sign_in_required');
      session.markExpired();
    }
  };
}

/** The refusal of the action with this id, if that is what the server last answered. */
export const answerTo = (context: DispatchContext, from: string): ReactNode =>
  context.answer?.from === from ? <AnswerNotice refusal={context.answer.refusal} /> : null;

function Decision<T>({
  context,
  id,
  reportAs,
  title,
  review,
  statement,
  valid = true,
  send,
  done,
  learned,
  refused,
  readBack = false,
  answer,
  children,
}: {
  readonly context: DispatchContext;
  readonly id: string;
  /** The closed action name reported (D-10); never an id. */
  readonly reportAs: string;
  readonly title: string;
  /** Shorter words for the first button, where the title is long. */
  readonly review?: string | undefined;
  readonly statement: string;
  readonly valid?: boolean;
  readonly send: () => Promise<DispatchResult<T>>;
  readonly done: (data: T) => string;
  /** Takes in what an answer tells. It must stay true later: a replay is an earlier answer. */
  readonly learned?: (data: T) => void;
  /** Takes in what a refusal tells. */
  readonly refused?: (refusal: DispatchRefusal) => void;
  /**
   * What the command makes can be undone by someone else (`repeatable`): a replay is not told as
   * done, and an answer that did not arrive reads the page again.
   */
  readonly readBack?: boolean;
  /** Shown in place of the refusal of this command. */
  readonly answer?: ReactNode;
  readonly children?: ReactNode;
}) {
  const action = useAction<DispatchRefusal>(DISPATCH_REPORTS);
  const onRefusal = useDispatchRefusalHandler(context, id);
  return (
    <ActionPanel
      id={id}
      title={title}
      review={review}
      statement={statement}
      valid={valid}
      action={action}
      answer={answer ?? answerTo(context, id)}
      onConfirm={() => {
        context.onNotice(undefined);
        void action.run(reportAs, send, {
          onOk: (data, replayed) => {
            const said = done(data);
            learned?.(data);
            context.onDone(
              replayed && readBack ? CARRIED_OUT_BEFORE : `${said}${applied(replayed)}`,
            );
          },
          onRefusal: (refusal) => {
            onRefusal(refusal);
            refused?.(refusal);
            const unread = refusal.effect === 'keep' && refusal.earlierUnknown === true;
            if (readBack && (refusal.effect === 'retry' || unread)) context.onRefetch();
          },
        });
      }}
    >
      {children}
    </ActionPanel>
  );
}

const count = (n: number, one: string): string => `${String(n)} ${one}${n === 1 ? '' : 's'}`;

function matchingOutcome(data: MatchingResponse, what: string): string {
  if (data.routed_to === 'MANUAL_DISPATCH') {
    return `${what}: the request went to manual dispatch${data.reason === null ? '' : ` (${dispatchReason(data.reason)})`}.`;
  }
  const listed =
    data.admitted === 0
      ? undefined
      : `${count(data.admitted, 'candidate')} can be offered the job.`;
  const offer =
    data.offer === undefined ? undefined : `An offer was sent (offer ${shortRef(data.offer.id)}).`;
  const told = [listed, offer].filter((part) => part !== undefined);
  return `${what}: ${told.length === 0 ? 'the job is being offered.' : told.join(' ')}`;
}

/** Refusals about the technician who was sent: said of nobody else. */
const ABOUT_ONE: ReadonlySet<DispatchRefusal['id']> = new Set([
  'not_eligible',
  'eligibility_stale',
  'eligibility_undetermined',
  'actor_not_permitted',
  'schedule_refused',
]);

/** The candidate select's value for a technician typed by hand. */
const OTHER = 'other';

function AssignDecision({
  context,
  candidates,
}: {
  readonly context: DispatchContext;
  readonly candidates: readonly MatchCandidate[];
}) {
  const { deps, scope, requestId } = context;
  const open = candidates.filter((c) => !c.withdrawn);
  const [picked, setPicked] = useDraft(`${scope}:assign-pick`);
  const [typed, setTyped] = useDraft(`${scope}:assign-typed`);
  // what is sent is what the select shows: a kept choice that is no longer offered falls back
  const offered = picked === OTHER || open.some((c) => c.technician_id === picked);
  // somebody just taken off is still offered, but never chosen for the person
  const first = open.find((c) => !c.assignment_ended_by_takeover);
  const choice = offered ? picked : (first?.technician_id ?? OTHER);
  const technicianId = choice === OTHER ? typed.trim().toLowerCase() : choice;
  const takenOff = new Set(
    candidates.filter((c) => c.assignment_ended_by_takeover).map((c) => c.technician_id),
  );
  const again = takenOff.has(technicianId);
  const onRefusal = useDispatchRefusalHandler(context, TECHNICIAN_LIST);
  const { permissions = [] } = useShell();
  const mayList = holdsAny(permissions, DISPATCH_ASSIGN_PERMISSION);
  const [company, setCompany] = useState<
    { readonly technicianId: string; readonly name: string } | undefined
  >(undefined);
  const [refused, setRefused] = useState<RefusedSince>(new Map());
  // a refusal of one technician does not stand under another; an unclear assign stays said
  const chose = (next: string): void => {
    const said = context.answer?.from === 'assign' ? context.answer.refusal : undefined;
    if (said === undefined || next === technicianId) return;
    if (ABOUT_ONE.has(said.id) && said.earlierUnknown !== true) context.onNotice(undefined);
  };
  const listed = choice === OTHER && mayList;
  const listAnswer =
    context.answer?.from === TECHNICIAN_LIST ? (
      <AnswerNotice refusal={context.answer.refusal} focus />
    ) : null;
  const of = company?.technicianId === technicianId ? ` of ${company.name}` : '';
  return (
    <Decision
      context={context}
      id="assign"
      readBack
      {...(listed ? {} : { answer: listAnswer ?? undefined })}
      reportAs="assign"
      title="Assign a technician"
      statement={`This assigns technician ${UUID.test(technicianId) ? `${shortRef(technicianId)}${of}` : ''}${again ? ', who was taken off this request,' : ''} to the request, with your account as the dispatcher. Fixora checks the technician’s eligibility again and never waives it, and refuses assigning yourself or somebody of your own company. The technician then sees the job.`}
      valid={UUID.test(technicianId)}
      send={() => assignTechnician(deps, scope, requestId, technicianId)}
      done={() => `Technician ${shortRef(technicianId)} was assigned.`}
      learned={(data) => {
        context.onTold?.({ assigned: { technicianId, version: data.request.version } });
      }}
      refused={({ id, reasonCodes = [] }) => {
        if (id !== 'not_eligible') return;
        setRefused((before) => new Map(before).set(technicianId, [...reasonCodes]));
      }}
    >
      <div className="field">
        <label htmlFor="assign-technician">Technician</label>
        <select
          id="assign-technician"
          value={choice}
          onChange={(event) => {
            const next = event.target.value;
            chose(next === OTHER ? typed.trim().toLowerCase() : next);
            setPicked(next);
          }}
        >
          {open.map((c) => (
            <option key={c.id} value={c.technician_id}>
              {`Candidate ${shortRef(c.technician_id)}: ${c.rank === null ? 'not ranked' : `rank ${String(c.rank)}`}, ${readableCode(c.eligibility_result).toLowerCase()}${c.assignment_ended_by_takeover ? ', taken off this request' : ''}`}
            </option>
          ))}
          <option value={OTHER}>Another technician</option>
        </select>
      </div>
      {choice === OTHER ? (
        <>
          {listed ? (
            <TechnicianPicker
              deps={deps}
              requestId={requestId}
              onAsk={() => {
                context.onNotice(undefined);
              }}
              onRefusal={onRefusal}
              answer={listAnswer}
              chosen={technicianId}
              takenOff={takenOff}
              refused={refused}
              onRead={(technicians) => {
                setRefused((before) => readSince(before, technicians));
              }}
              onChoose={(one) => {
                chose(one.technician_id);
                // about the list only: a refused or unclear assign stays said
                if (listAnswer !== null) context.onNotice(undefined);
                setPicked(OTHER);
                setTyped(one.technician_id);
                setCompany({ technicianId: one.technician_id, name: one.company_name });
              }}
            />
          ) : null}
          <div className="field">
            <label htmlFor="assign-technician-id">Technician reference</label>
            <input
              id="assign-technician-id"
              value={typed}
              autoComplete="off"
              spellCheck={false}
              aria-invalid={typed !== '' && !UUID.test(typed.trim().toLowerCase())}
              aria-describedby="assign-technician-id-hint"
              onChange={(event) => {
                chose(event.target.value.trim().toLowerCase());
                setTyped(event.target.value);
              }}
            />
            <p id="assign-technician-id-hint" className="hint">
              Choose from the list, or type the full reference. It is the last part of the address
              of the technician’s page, which the page of their company links to.
            </p>
          </div>
        </>
      ) : null}
    </Decision>
  );
}

function CodeSelect({
  id,
  label,
  value,
  options,
  empty,
  hint,
  onChange,
}: {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly options: readonly ReasonOption[];
  readonly empty: string;
  readonly hint: string;
  readonly onChange: (value: string) => void;
}) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <select
        id={id}
        value={isListed(options, value) ? value : ''}
        aria-describedby={`${id}-hint`}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      >
        <option value="">{empty}</option>
        {options.map((o) => (
          <option key={o.code} value={o.code}>
            {o.label}
          </option>
        ))}
      </select>
      <p id={`${id}-hint`} className="hint">
        {hint}
      </p>
    </div>
  );
}

export const ASK_CUSTOMER_TITLE = 'Ask the customer in the app';

/** One question to the customer, on their own page of the request (G-ID-009-4). */
function AskCustomerDecision({
  context,
  question,
  wish,
}: {
  readonly context: DispatchContext;
  readonly question: CustomerQuestion | undefined;
  readonly wish: CustomerWish;
}) {
  const { deps, scope, requestId } = context;
  const open = question?.open === true;
  return (
    <Decision
      context={context}
      id="ask-customer"
      readBack
      reportAs="ask_customer"
      title={ASK_CUSTOMER_TITLE}
      statement="This shows one question on the customer’s page of this request: do they still want us to keep looking? They can answer “yes”, or cancel the request. If they no longer manage this home, they do not see it. It is kept with your account and the time now, and cannot be taken back. No email or text message is sent, so they see it when they open the app. The request stays open, also when they do not answer."
      valid={!open && wish !== 'unread'}
      send={() => askCustomer(deps, scope, requestId)}
      done={() =>
        'The customer was asked in the app. Choose Refresh later to see if they answered.'
      }
    >
      {open ? (
        <p data-testid="question-waits">
          A question is waiting for their answer, so you cannot ask again now. You can still try to
          reach them another way.
        </p>
      ) : wish === 'unread' ? (
        <p data-testid="question-unread">
          This screen cannot read what the customer last said, so they cannot be asked here. Choose
          Refresh to read it again.
        </p>
      ) : (
        <p className="help">
          {wish === 'asked_to_close'
            ? 'They asked to close. If you ask now, you cannot close it until they answer or tell you again. '
            : ''}
          It does not count as a try to reach them. If they do not answer, nothing happens by
          itself.
        </p>
      )}
    </Decision>
  );
}

export const RECORD_CONTACT_TITLE = 'Record a try to reach the customer';
export const CLOSE_ASKED_TITLE = 'Close the request because the customer asked';

/** What to do after a try is recorded. */
const AFTER_TRY: Readonly<Record<ContactOutcome, string>> = Object.freeze({
  NOT_REACHED: 'The request stays open. Try again later, or assign a technician.',
  ASKED_TO_CLOSE: `The request is still open. To close it, use “${CLOSE_ASKED_TITLE}” below.`,
  WANTS_TO_GO_ON: 'The request stays open. Assign a technician.',
});
/**
 * The customer's way on, and when it is not one. It names no place on the page: an account that may not see
 * the work orders reads there that it may not, and has to ask.
 */
const NEW_REQUEST =
  'If no work order shows started, completed or cancelled work, the customer can cancel the request and send a new one. If one does, ask your lead first: a cancelled one does not tell whether work had started. If you cannot see the work orders, ask a colleague who can.';
/** The same once the customer's times are over: a technician cannot help any more. */
const AFTER_TRY_OVER: Readonly<Record<ContactOutcome, string>> = Object.freeze({
  NOT_REACHED:
    'The request stays open. Try again later. Do not assign a technician: the customer’s times have passed.',
  ASKED_TO_CLOSE: AFTER_TRY.ASKED_TO_CLOSE,
  WANTS_TO_GO_ON: `The request stays open, but the customer’s times have passed, so no technician can set a visit. ${NEW_REQUEST}`,
});

/** One try to reach the customer (G-FUL-002-1, Q7a): two choices, never a number or a note. */
function RecordContactDecision({
  context,
  contacts,
  timesPassed,
}: {
  readonly context: DispatchContext;
  readonly contacts: readonly CustomerContact[] | undefined;
  readonly timesPassed: boolean;
}) {
  const after = timesPassed ? AFTER_TRY_OVER : AFTER_TRY;
  const { deps, scope, requestId, onNotice, onDone } = context;
  // how many tries were on record when one was sent whose answer was lost
  const lost = `${scope}:contact-lost`;
  const [channel, setChannel] = useDraft(`${scope}:contact-channel`);
  const [outcome, setOutcome] = useDraft(`${scope}:contact-outcome`);
  const chosen = isChannel(channel) && isOutcome(outcome) ? { channel, outcome } : undefined;
  const said =
    chosen === undefined
      ? ''
      : `${contactLabel(CONTACT_CHANNELS, chosen.channel)}. ${contactLabel(CONTACT_OUTCOMES, chosen.outcome)}.`;
  // The answer was lost, and the page read again shows a try like it: it is over. With the choices and
  // the key kept, the next real try with the same way and outcome would be answered as this one. The
  // server does not say who recorded a try, so it can also be a colleague's: the person is told to look.
  const before = deps.drafts.get(lost);
  const landed =
    before !== undefined &&
    chosen !== undefined &&
    contacts
      ?.slice(Number(before))
      .some((one) => one.channel === chosen.channel && one.outcome === chosen.outcome) === true;
  useEffect(() => {
    if (!landed) return;
    deps.drafts.delete(lost);
    deps.drafts.forgetIntent(contactIntent(scope));
    setChannel('');
    setOutcome('');
    onNotice(undefined);
    onDone(
      `The answer to your request was lost. The page was read again and shows a try like yours: ${said} Look at its time. If it is not yours, record yours again. ${after[chosen.outcome]}`,
    );
    // once for each time it is seen: what it does ends it
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [landed]);
  return (
    <Decision
      context={context}
      id="record-contact"
      readBack
      reportAs="record_contact"
      title={RECORD_CONTACT_TITLE}
      statement={`This records: ${said} It is kept with your account and the time now, and cannot be changed or removed. Nothing is sent to the customer, and the request stays open.`}
      valid={chosen !== undefined}
      send={() =>
        chosen === undefined
          ? Promise.reject(new Error('no try was chosen'))
          : recordContact(deps, scope, requestId, chosen.channel, chosen.outcome)
      }
      done={() => `Recorded: ${said} ${chosen === undefined ? '' : after[chosen.outcome]}`}
      refused={(refusal) => {
        if (refusal.effect === 'retry' && contacts !== undefined && before === undefined)
          deps.drafts.set(lost, String(contacts.length));
      }}
      learned={() => {
        deps.drafts.delete(lost);
        // the next try is another one: nothing stays chosen that would record this one twice
        setChannel('');
        setOutcome('');
      }}
    >
      <p className="help">
        Do this right after each try. This page does not call or write to the customer.
      </p>
      <CodeSelect
        id="contact-channel"
        label="How you tried"
        value={channel}
        options={CONTACT_CHANNELS}
        empty="Choose how you tried"
        hint="Fixora keeps the way only, never a number or an address."
        onChange={(value) => {
          // another try than the one that was sent
          deps.drafts.delete(lost);
          setChannel(value);
        }}
      />
      <CodeSelect
        id="contact-outcome"
        label="What came of it"
        value={outcome}
        options={CONTACT_OUTCOMES}
        empty="Choose what came of it"
        hint="Record a wish to close only when the customer told you so."
        onChange={(value) => {
          deps.drafts.delete(lost);
          setOutcome(value);
        }}
      />
    </Decision>
  );
}

/** Whether the request can be closed because the customer asked, and if not, what to do first. */
const WISH: Readonly<Record<CustomerWish, string>> = Object.freeze({
  asked_to_close:
    'The last thing the customer said was that Fixora should close the request. That is the reason that is recorded.',
  wants_to_go_on:
    'The last thing the customer said was that they still want the work, so the request cannot be closed. If they ask you to close it now, record that first.',
  not_said:
    'It is not recorded yet what the customer wants, so the request cannot be closed. When they ask you to close it, record that first.',
  unread:
    'This screen cannot read what the customer last said, so the request cannot be closed here. Choose Refresh to read it again.',
});

/**
 * The close the customer asked for (G-FUL-002-1, Q7a). It is switched on only by a recorded wish; the
 * server checks its own record again. The other reason, "not reached", is not offered: the owner has
 * not approved how many tries and how much waiting it needs, and no number is made up here.
 */
function CloseAskedDecision({
  context,
  version,
  wish,
  question,
}: {
  readonly context: DispatchContext;
  readonly version: number;
  readonly wish: CustomerWish;
  readonly question: CustomerQuestion | undefined;
}) {
  const { deps, scope, requestId } = context;
  // their page says that the request stays open while the question waits
  const waits = wish === 'asked_to_close' && question?.open === true;
  return (
    <Decision
      context={context}
      id="close-asked"
      reportAs="close_asked"
      title={CLOSE_ASKED_TITLE}
      review="Review and confirm: Close as asked"
      statement={`This closes the request at version ${String(version)}, with the reason that the customer asked. No visit is booked and no technician is on it now. Nothing is charged. This step does not touch a hold on the customer’s card: when no work had started, Fixora frees the hold afterwards by itself, and if it cannot, a person at Fixora is told. The customer’s page of the request will say that Fixora closed it, and why. An old work order, if there is one, stays open until it is closed too. It needs a sign-in within the last 15 minutes. It cannot be undone: if the customer changes their mind, they send a new request.`}
      valid={wish === 'asked_to_close' && !waits}
      send={() => closeBecauseAsked(deps, scope, requestId, version)}
      done={() =>
        'The request is closed, because the customer asked. The customer’s page of the request says so. A hold on their card is freed by itself when no work had started, and if that does not work, a person at Fixora is told. If a work order of it is still open below, it is closed in the manual actions of its case, by someone who has no part in the job.'
      }
    >
      <p data-testid="customer-wish" data-wish={wish}>
        {waits
          ? 'The last thing the customer said was that Fixora should close the request. But a question in the app is waiting for their answer, so the request cannot be closed now. If they tell you again to close it, record that first.'
          : WISH[wish]}
      </p>
      <p className="hint" data-testid="not-reached-closed">
        A request cannot be closed yet because the customer could not be reached. The owner has not
        approved how many tries that needs, or how long to wait. Record each try all the same.
      </p>
    </Decision>
  );
}

/** The id of an action's panel. */
export const panelId = (action: DispatchAction): string => action.replaceAll('_', '-');

/** The customer's times are over: assigning somebody would lead straight back to it. */
const TIMES_PASSED = {
  /** Said before the takeover, in place of "the request is assigned again". */
  before:
    'the customer’s times have passed, so no other technician can set a visit on this request either.',
  after: 'The customer’s times have passed, so do not assign another technician: see below.',
  /** By the assign form, for as long as the server says it. */
  waiting: `The customer’s times have passed, so no technician can set a visit: do not assign another one. ${NEW_REQUEST} If they ask Fixora to close it, record that below, then close it on this page. Fixora refuses to close it once work has started or is completed.`,
  /** In place of the question if Fixora should keep looking. */
  question:
    'The customer’s times have passed, so they are not asked here if we should keep looking: no technician can set a visit.',
  /** One asked before: their page may not show it any more. */
  questionWaits:
    ' A question asked before still waits, and you do not need its answer. If they ask Fixora to close the request, record that below: it ends the question.',
} as const;

/** G-OPSW-006-6: said before a takeover by an account that may not see the work orders. */
const VISIT_HIDDEN =
  ' Your account may not see the work orders here, so this screen cannot say whether a visit is under way. Fixora decides.';

export function DispatchDecision({
  context,
  action,
  version,
  candidates,
  contacts,
  wish: wishSent,
  question,
  workOrdersHidden = false,
  timesPassed = false,
}: {
  readonly context: DispatchContext;
  readonly action: DispatchAction;
  /** The version the server read for the request (the takeover sends it). */
  readonly version: number;
  readonly candidates: readonly MatchCandidate[];
  /** The tries to reach the customer, as the server read them; `undefined` when it sent none. */
  readonly contacts?: readonly CustomerContact[] | undefined;
  /** What the customer said last, in the server's word; `undefined` when it sent none. */
  readonly wish?: string | undefined;
  readonly question?: CustomerQuestion | undefined;
  readonly workOrdersHidden?: boolean;
  /** The server says that the customer's times are over: no technician can set a visit. */
  readonly timesPassed?: boolean;
}) {
  const { deps, scope, requestId } = context;
  const [reason, setReason] = useDraft(`${scope}:${action}-reason`);
  switch (action) {
    case 'start_matching':
      return (
        <Decision
          context={context}
          id="start-matching"
          readBack
          reportAs="start_matching"
          title="Start matching"
          statement="This moves the request from created to matching, so the candidates can be listed. It offers the job to nobody yet."
          send={() => startMatching(deps, scope, requestId)}
          done={(data) =>
            `Matching started (the request is ${requestStateLabel(data.request.state).toLowerCase()}).`
          }
        />
      );
    case 'generate_candidates':
      return (
        <Decision
          context={context}
          id="generate-candidates"
          readBack
          reportAs="generate_candidates"
          title="List the candidates"
          statement="This asks Fixora to list the technicians who are eligible for the job, the one available soonest first. With no active policy or no eligible technician Fixora sends the request to manual dispatch and records why."
          send={() => generateCandidates(deps, scope, requestId)}
          done={(data) => matchingOutcome(data, 'Candidates listed')}
        />
      );
    case 'offer':
      return (
        <Decision
          context={context}
          id="offer"
          readBack
          reportAs="offer"
          title="Offer the job"
          statement="This offers the job to the next candidate in rank order, one at a time. After the policy’s count of offers Fixora sends the request to manual dispatch instead."
          send={() => offerJob(deps, scope, requestId)}
          done={(data) => matchingOutcome(data, 'Offer')}
        />
      );
    case 'escalate':
      return (
        <Decision
          context={context}
          id="escalate"
          readBack
          reportAs="escalate"
          title="Escalate to manual dispatch"
          statement="This moves the request to manual dispatch with the reason you chose, and withdraws every open offer. A person then assigns a technician."
          valid={isListed(DISPATCH_ESCALATION_REASONS, reason)}
          send={() => escalate(deps, scope, requestId, reason)}
          done={() => 'The request is in manual dispatch.'}
        >
          <ReasonSelect
            id="escalate-reason"
            value={reason}
            options={DISPATCH_ESCALATION_REASONS}
            onChange={setReason}
          />
        </Decision>
      );
    case 'assign':
      return (
        <>
          {timesPassed ? (
            <p className="notice" data-testid="times-passed">
              {TIMES_PASSED.waiting}
            </p>
          ) : null}
          <AssignDecision context={context} candidates={candidates} />
        </>
      );
    case 'ask_customer':
      return timesPassed ? (
        <p data-testid="no-question">
          {TIMES_PASSED.question}
          {question?.open === true ? TIMES_PASSED.questionWaits : null}
        </p>
      ) : (
        <AskCustomerDecision context={context} question={question} wish={customerWish(wishSent)} />
      );
    case 'record_contact':
      return (
        <RecordContactDecision context={context} contacts={contacts} timesPassed={timesPassed} />
      );
    case 'close_asked':
      return (
        <CloseAskedDecision
          context={context}
          version={version}
          wish={customerWish(wishSent)}
          question={question}
        />
      );
    case 'take_over':
      return (
        <Decision
          context={context}
          id="take-over"
          reportAs="take_over"
          title="Take over the request"
          statement={`This takes the request back from its technician at version ${String(version)}: open offers are withdrawn, the live assignment ends, every visit not yet under way is cancelled, and the request goes back to manual dispatch, with the reason you chose recorded and audited. It needs a sign-in within the last 15 minutes, and Fixora refuses it while a visit is under way. It cannot be undone: the ended assignment stays ended; ${timesPassed ? TIMES_PASSED.before : 'the request is assigned again, not restored.'}${workOrdersHidden ? VISIT_HIDDEN : ''}`}
          valid={isListed(TAKEOVER_REASONS, reason)}
          send={() => takeOver(deps, scope, requestId, version, reason)}
          done={(data) =>
            `The request was taken over from its technician${data.cancelled_appointment_ids.length === 0 ? '' : `, and ${count(data.cancelled_appointment_ids.length, 'visit')} cancelled`}. ${timesPassed ? TIMES_PASSED.after : 'Assign another technician below.'}`
          }
          learned={() => {
            // the technician just taken off is not kept as the next choice, neither picked nor typed
            for (const field of ['assign-pick', 'assign-typed']) {
              deps.drafts.set(`${scope}:${field}`, '');
            }
            context.onTold?.(NOTHING_TOLD);
          }}
        >
          <ReasonSelect
            id="take-over-reason"
            value={reason}
            options={TAKEOVER_REASONS}
            onChange={setReason}
          />
        </Decision>
      );
  }
}
