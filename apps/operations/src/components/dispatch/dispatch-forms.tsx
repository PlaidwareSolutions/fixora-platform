'use client';

import type { MatchingResponse } from '@fixora/api-client';
import type { ReactNode } from 'react';

import { useServices } from '../../lib/app-context';
import { CODE_PATTERN, UUID } from '../../lib/dispatch/bodies';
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
import { shortRef } from '../review/labels';
import { requestStateLabel } from './labels';

/**
 * The dispatch commands of the workbench (FIX-OPSW-006 D-4 to D-9). Each form is rendered only for
 * what `dispatchOffer` derives from the state the server listed; the server decides each command and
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

/**
 * The request as the server's answer to a command on this screen states it (every dispatch command
 * returns the request's state and version). Used only while the open exceptions do not list the
 * request (a `MATCHING` request is never listed, F1), and dropped on any refusal that re-reads
 * (D-3).
 */
export interface AnsweredRequest {
  readonly state: string;
  readonly version: number;
}

export interface DispatchContext {
  readonly deps: DispatchDeps;
  /** The draft scope of this workbench (`dispatchScope`). */
  readonly scope: string;
  readonly requestId: string;
  /** A command answered: keep the request it returned, read everything again and show the message. */
  readonly onDone: (message: string, request: AnsweredRequest) => void;
  /** Read everything again (the server's answer says the request is not as shown). */
  readonly onRefetch: () => void;
  /** A refusal that replaces the screen (the second factor). */
  readonly onBlock: (refusal: DispatchRefusal) => void;
  /** The server's last refusal, shown once above the actions; `undefined` clears it. */
  readonly onNotice: (refusal: DispatchRefusal | undefined) => void;
}

const applied = (replayed: boolean): string =>
  replayed ? ' This request had already been applied; nothing was applied twice.' : '';

/** What a refusal does to the screen; the takeover's fresh sign-in is D-8. Nothing is resent here. */
export function useDispatchRefusalHandler(
  context: DispatchContext,
): (refusal: DispatchRefusal) => void {
  const { session, notices } = useServices();
  return (refusal) => {
    context.onNotice(refusal);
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

function Decision<T extends { readonly request: AnsweredRequest }>({
  context,
  id,
  reportAs,
  title,
  statement,
  valid = true,
  send,
  done,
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
  readonly children?: ReactNode;
}) {
  const action = useAction<DispatchRefusal>(DISPATCH_REPORTS);
  const onRefusal = useDispatchRefusalHandler(context);
  return (
    <ActionPanel
      id={id}
      title={title}
      statement={statement}
      valid={valid}
      action={action}
      onConfirm={() => {
        context.onNotice(undefined);
        void action.run(reportAs, send, {
          onOk: (data, replayed) => {
            context.onDone(`${done(data)}${applied(replayed)}`, {
              state: data.request.state,
              version: data.request.version,
            });
          },
          onRefusal,
        });
      }}
    >
      {children}
    </ActionPanel>
  );
}

/**
 * A typed reason code (G-OPSW-006-1). No `maxLength` (review N-D): a pasted code that is too long is
 * shown whole with the error below, never cut silently into another code; the pattern check
 * (`CODE_PATTERN`, at most 64 characters) keeps it from being sent.
 */
function ReasonCodeField({
  id,
  value,
  onChange,
}: {
  readonly id: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
}) {
  const invalid = value !== '' && !CODE_PATTERN.test(value);
  return (
    <>
      <label htmlFor={id}>Reason code (capital letters, digits, underscore)</label>
      <input
        id={id}
        value={value}
        autoComplete="off"
        spellCheck={false}
        aria-invalid={invalid}
        aria-describedby={invalid ? `${id}-error ${id}-hint` : `${id}-hint`}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      />
      {invalid ? (
        <p id={`${id}-error`} className="field-error" data-testid={`${id}-error`}>
          Not a reason code: start with a capital letter, then use only capital letters, digits and
          underscores, at most 64 characters. Nothing is sent until it is one.
        </p>
      ) : null}
      <p id={`${id}-hint`} className="hint">
        No list of reason codes is approved yet (G-OPSW-006-1): type the code your lead gave you. It
        is a closed code, never free text, and it is recorded and audited with the action; never
        type a name or an address here.
      </p>
    </>
  );
}

function matchingOutcome(data: MatchingResponse, what: string): string {
  if (data.routed_to === 'MANUAL_DISPATCH') {
    return `${what}: the request went to manual dispatch${data.reason === null ? '' : ` (reason ${data.reason})`}.`;
  }
  const offer =
    data.offer === undefined ? '' : ` An offer was sent (offer ${shortRef(data.offer.id)}).`;
  return `${what}: the request is offering; ${String(data.admitted)} admitted.${offer}`;
}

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
  const choice = offered ? picked : (open[0]?.technician_id ?? OTHER);
  const technicianId = choice === OTHER ? typed.trim().toLowerCase() : choice;
  return (
    <Decision
      context={context}
      id="assign"
      reportAs="assign"
      title="Assign a technician"
      statement={`This assigns technician ${UUID.test(technicianId) ? shortRef(technicianId) : ''} to the request, with your account as the dispatcher. The server checks the technician’s eligibility again and never waives it, and refuses assigning yourself. The technician then sees the job.`}
      valid={UUID.test(technicianId)}
      send={() => assignTechnician(deps, scope, requestId, technicianId)}
      done={(data) =>
        `Technician ${shortRef(technicianId)} is assigned (the request is ${requestStateLabel(data.request.state).toLowerCase()}).`
      }
    >
      <label htmlFor="assign-technician">Technician</label>
      <select
        id="assign-technician"
        value={choice}
        onChange={(event) => {
          setPicked(event.target.value);
        }}
      >
        {open.map((c) => (
          <option key={c.id} value={c.technician_id}>
            {`Candidate ${shortRef(c.technician_id)}: rank ${c.rank === null ? 'none' : String(c.rank)}, ${c.eligibility_result}`}
          </option>
        ))}
        <option value={OTHER}>Another technician, by identifier</option>
      </select>
      {choice === OTHER ? (
        <>
          <label htmlFor="assign-technician-id">Technician identifier</label>
          <input
            id="assign-technician-id"
            value={typed}
            autoComplete="off"
            spellCheck={false}
            aria-invalid={typed !== '' && !UUID.test(typed.trim().toLowerCase())}
            onChange={(event) => {
              setTyped(event.target.value);
            }}
          />
        </>
      ) : null}
    </Decision>
  );
}

export function DispatchDecision({
  context,
  action,
  version,
  candidates,
}: {
  readonly context: DispatchContext;
  readonly action: DispatchAction;
  /** The version the server listed for the request (the takeover sends it). */
  readonly version: number;
  readonly candidates: readonly MatchCandidate[];
}) {
  const { deps, scope, requestId } = context;
  const [reason, setReason] = useDraft(`${scope}:${action}-reason`);
  switch (action) {
    case 'start_matching':
      return (
        <Decision
          context={context}
          id="start-matching"
          reportAs="start_matching"
          title="Start matching"
          statement="This moves the request from created to matching, so candidates can be generated. It offers the job to nobody yet."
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
          reportAs="generate_candidates"
          title="Generate candidates"
          statement="This asks the server to admit eligible technicians in its order (hard eligibility first, then soonest availability). With no active policy or no eligible technician the server sends the request to manual dispatch and records why."
          send={() => generateCandidates(deps, scope, requestId)}
          done={(data) => matchingOutcome(data, 'Candidates generated')}
        />
      );
    case 'offer':
      return (
        <Decision
          context={context}
          id="offer"
          reportAs="offer"
          title="Offer the job"
          statement="This offers the job to the next admitted technician in rank order, one at a time. After the policy’s count of offers the server sends the request to manual dispatch instead."
          send={() => offerJob(deps, scope, requestId)}
          done={(data) => matchingOutcome(data, 'Offer')}
        />
      );
    case 'escalate':
      return (
        <Decision
          context={context}
          id="escalate"
          reportAs="escalate"
          title="Escalate to manual dispatch"
          statement="This moves the request to manual dispatch with the reason code you typed, and withdraws every open offer. A person then assigns a technician."
          valid={CODE_PATTERN.test(reason)}
          send={() => escalate(deps, scope, requestId, reason)}
          done={() => 'The request is in manual dispatch.'}
        >
          <ReasonCodeField id="escalate-reason" value={reason} onChange={setReason} />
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
          statement={`This takes the request back from its technician at version ${String(version)}: open offers are withdrawn, the live assignment ends, every visit not yet under way is cancelled, and the request goes back to manual dispatch, with the reason code you typed recorded and audited. It needs a sign-in within the last 15 minutes, and the server refuses it while a visit is under way. It cannot be undone: the ended assignment stays ended; the request is assigned again, not restored.`}
          valid={CODE_PATTERN.test(reason)}
          send={() => takeOver(deps, scope, requestId, version, reason)}
          done={(data) =>
            `The request was taken over: assignment ${shortRef(data.ended_assignment.id)} ended and ${String(data.cancelled_appointment_ids.length)} visit(s) cancelled; the request is ${requestStateLabel(data.request.state).toLowerCase()}. Assign another technician below.`
          }
        >
          <ReasonCodeField id="take-over-reason" value={reason} onChange={setReason} />
        </Decision>
      );
  }
}
