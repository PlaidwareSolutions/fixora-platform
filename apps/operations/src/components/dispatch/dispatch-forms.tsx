'use client';

import { CARRIED_OUT_BEFORE } from '@fixora/staff-shell';
import type { MatchingResponse } from '@fixora/api-client';
import { type ReactNode, useState } from 'react';

import { DISPATCH_ASSIGN_PERMISSION, holdsAny } from '../../lib/access';
import { useServices } from '../../lib/app-context';
import { UUID } from '../../lib/dispatch/bodies';
import type { DispatchCaseLink } from '../../lib/dispatch/case-link';
import { DISPATCH_ESCALATION_REASONS, TAKEOVER_REASONS, isListed } from '../../lib/reason-codes';
import { ReasonSelect } from '../reason-select';
import {
  type DispatchDeps,
  type DispatchResult,
  assignTechnician,
  escalate,
  generateCandidates,
  offerJob,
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

/** The id of an action's panel. */
export const panelId = (action: DispatchAction): string => action.replaceAll('_', '-');

/** G-OPSW-006-6: said before a takeover by an account that may not see the work orders. */
const VISIT_HIDDEN =
  ' Your account may not see the work orders here, so this screen cannot say whether a visit is under way. Fixora decides.';

export function DispatchDecision({
  context,
  action,
  version,
  candidates,
  workOrdersHidden = false,
}: {
  readonly context: DispatchContext;
  readonly action: DispatchAction;
  /** The version the server read for the request (the takeover sends it). */
  readonly version: number;
  readonly candidates: readonly MatchCandidate[];
  readonly workOrdersHidden?: boolean;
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
      return <AssignDecision context={context} candidates={candidates} />;
    case 'take_over':
      return (
        <Decision
          context={context}
          id="take-over"
          reportAs="take_over"
          title="Take over the request"
          statement={`This takes the request back from its technician at version ${String(version)}: open offers are withdrawn, the live assignment ends, every visit not yet under way is cancelled, and the request goes back to manual dispatch, with the reason you chose recorded and audited. It needs a sign-in within the last 15 minutes, and Fixora refuses it while a visit is under way. It cannot be undone: the ended assignment stays ended; the request is assigned again, not restored.${workOrdersHidden ? VISIT_HIDDEN : ''}`}
          valid={isListed(TAKEOVER_REASONS, reason)}
          send={() => takeOver(deps, scope, requestId, version, reason)}
          done={(data) =>
            `The request was taken over from its technician${data.cancelled_appointment_ids.length === 0 ? '' : `, and ${count(data.cancelled_appointment_ids.length, 'visit')} cancelled`}. Assign another technician below.`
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
