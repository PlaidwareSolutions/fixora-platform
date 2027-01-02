'use client';

import type { OpsCaseCommandResponse } from '@fixora/api-client';
import type { ReactNode } from 'react';

import {
  type CaseDeps,
  type CaseResult,
  PICKER_ROLE_KEYS,
  type StaffMember,
  addNote,
  assignCase,
  caseScope,
  closeCase,
  escalateCase,
  resolveCase,
} from '../../lib/cases/case-api';
import { NOTE_MAX_LENGTH, noteValid } from '../../lib/cases/offer';
import { type CaseRefusal, caseCopy } from '../../lib/cases/refusals';
import type { CaseRead } from '../../lib/cases/use-case-data';
import { OPS_ESCALATION_REASONS, isListed } from '../../lib/reason-codes';
import { type ActionReportNames, useAction } from '../../lib/review/use-action';
import { useDraft } from '../../lib/review/use-draft';
import { caseStateLabel } from '../../lib/queues/filters';
import { readableStatus } from '../../lib/words';
import { ActionPanel } from '../review/action-panel';
import { SupportReference } from './case-notice';
import { shortRef } from '../review/labels';
import { ReasonSelect } from '../reason-select';
import { Loading } from '../blocks';

/**
 * The case commands of the workspace (FIX-OPSW-010 D-2). Each form is rendered only for what
 * `caseOffer` derives from the case the server answered; the server decides each command and its
 * refusal is shown. Every statement says what the command changes before it is confirmed (the
 * wording is functional, not final). Typed values are held in the in-memory draft store (A-43); no
 * note text, reason, case id or user id is reported.
 */

/** Section 15 names (OD-W8-26 A): `case_assigned` for a take or an assignment. */
export const CASE_ASSIGN_REPORTS: ActionReportNames = Object.freeze({
  ok: 'case_assigned',
  failed: 'case_action',
  route: '/ops/cases',
});

/** Every other case command: the closed `<action>:<ok|refused|failed>` state tells them apart. */
export const CASE_ACTION_REPORTS: ActionReportNames = Object.freeze({
  ok: 'case_action',
  failed: 'case_action',
  route: '/ops/cases',
});

export interface CaseContext {
  readonly deps: CaseDeps;
  readonly caseId: string;
  /** The version the workspace read; every command carries it. */
  readonly version: number;
  readonly userId: string | undefined;
  /** The server accepted a command: show the message and read the case again. */
  readonly onDone: (message: string) => void;
  /** The server refused a command: show it, and read again when the refusal says so. */
  readonly onRefusal: (refusal: CaseRefusal) => void;
}

export const applied = (replayed: boolean): string =>
  replayed ? ' This request had already been applied; nothing was applied twice.' : '';

function Command({
  context,
  id,
  reportAs,
  reports = CASE_ACTION_REPORTS,
  title,
  statement,
  valid = true,
  send,
  done,
  onOk,
  children,
}: {
  readonly context: CaseContext;
  readonly id: string;
  /** The closed action name reported; never an id. */
  readonly reportAs: string;
  readonly reports?: ActionReportNames;
  readonly title: string;
  readonly statement: string;
  readonly valid?: boolean;
  readonly send: () => Promise<CaseResult<OpsCaseCommandResponse>>;
  readonly done: (data: OpsCaseCommandResponse) => string;
  readonly onOk?: () => void;
  readonly children?: ReactNode;
}) {
  const action = useAction<CaseRefusal>(reports);
  return (
    <ActionPanel
      id={id}
      title={title}
      statement={statement}
      valid={valid}
      action={action}
      onConfirm={() => {
        void action.run(reportAs, send, {
          onOk: (data, replayed) => {
            onOk?.();
            context.onDone(`${done(data)}${applied(replayed)}`);
          },
          onRefusal: context.onRefusal,
        });
      }}
    >
      {children}
    </ActionPanel>
  );
}

const nowIn = (data: OpsCaseCommandResponse): string =>
  `The case is now ${caseStateLabel(data.case.state).toLowerCase()}.`;

export function TakeForm({ context }: { readonly context: CaseContext }) {
  const { deps, caseId, version, userId } = context;
  const ref = shortRef(caseId);
  return (
    <Command
      context={context}
      id="take"
      reportAs="take"
      reports={CASE_ASSIGN_REPORTS}
      title="Take the case"
      statement={`Assign case ${ref} to you. If another person holds it, it moves to you.`}
      valid={userId !== undefined}
      send={() => assignCase(deps, caseId, userId ?? '', version)}
      done={(data) => `Case ${ref} is assigned to you. ${nowIn(data)}`}
    />
  );
}

/** One picker entry: a short id, "you", and the roles the picker lists people for, as words. */
export function staffLabel(member: StaffMember, userId: string | undefined): string {
  const roles = [...new Set(member.role_assignments.map((r) => r.role_key))]
    .filter((key) => (PICKER_ROLE_KEYS as readonly string[]).includes(key))
    .map((key) => readableStatus(key.toUpperCase()))
    .join(', ');
  return `${shortRef(member.user_id)}${member.user_id === userId ? ' (you)' : ''}: ${roles}`;
}

export function AssignForm({
  context,
  staff,
  currentAssignee,
}: {
  readonly context: CaseContext;
  readonly staff: CaseRead<readonly StaffMember[]>;
  readonly currentAssignee: string | undefined;
}) {
  const { deps, caseId, version, userId } = context;
  const [picked, setPicked] = useDraft(`${caseScope(caseId)}:assign-pick`);
  const members =
    staff.state.phase === 'ready'
      ? staff.state.data.filter((m) => m.user_id !== currentAssignee)
      : [];
  // what is sent is what the select shows: a kept choice no longer offered is not sent
  const choice = members.some((m) => m.user_id === picked) ? picked : '';
  const ref = shortRef(caseId);
  return (
    <Command
      context={context}
      id="assign"
      reportAs="assign"
      reports={CASE_ASSIGN_REPORTS}
      title="Assign to a staff member"
      statement={`Assign case ${ref} to ${choice === '' ? '' : shortRef(choice)}. If another person holds it, it moves to them. An assignment gives them no permission they do not already have.`}
      valid={choice !== ''}
      send={() => assignCase(deps, caseId, choice, version)}
      done={(data) => `Case ${ref} is assigned to ${shortRef(choice)}. ${nowIn(data)}`}
    >
      {staff.state.phase === 'loading' ? <Loading>Reading the staff list.</Loading> : null}
      {staff.state.phase === 'failed' ? (
        <p
          className="notice"
          role="status"
          data-testid="staff-failed"
          data-refusal={staff.state.refusal.id}
        >
          {caseCopy(staff.state.refusal.id).title}. The staff list could not be read, so no one can
          be picked. <SupportReference reference={staff.state.refusal.reference} />
        </p>
      ) : null}
      {staff.state.phase === 'ready' && staff.state.stale !== undefined ? (
        <p
          className="notice"
          role="status"
          data-testid="staff-stale"
          data-refusal={staff.state.stale.id}
        >
          {caseCopy(staff.state.stale.id).title}. The staff list could not be read again. The one
          shown was read earlier and may be out of date.{' '}
          <SupportReference reference={staff.state.stale.reference} />
        </p>
      ) : null}
      <div className="field">
        <label htmlFor="assign-staff">Staff member</label>
        <select
          id="assign-staff"
          value={choice}
          aria-describedby="assign-staff-hint"
          onChange={(event) => {
            setPicked(event.target.value);
          }}
        >
          <option value="">Choose a staff member</option>
          {members.map((m) => (
            <option key={m.user_id} value={m.user_id}>
              {staffLabel(m, userId)}
            </option>
          ))}
        </select>
        <p id="assign-staff-hint" className="hint">
          Active operations staff (the first 50 of each role). The person who holds the case now is
          not listed.
        </p>
      </div>
    </Command>
  );
}

export function EscalateForm({ context }: { readonly context: CaseContext }) {
  const { deps, caseId, version } = context;
  const [reason, setReason] = useDraft(`${caseScope(caseId)}:escalate-reason`);
  const listed = isListed(OPS_ESCALATION_REASONS, reason);
  const ref = shortRef(caseId);
  return (
    <Command
      context={context}
      id="escalate"
      reportAs="escalate"
      title="Escalate"
      statement={`Escalate case ${ref} with the reason ${listed ? `“${OPS_ESCALATION_REASONS.find((o) => o.code === reason)?.label ?? ''}”` : ''}. The case is then shown as escalated; who holds it does not change.`}
      valid={listed}
      send={() => escalateCase(deps, caseId, reason, version)}
      done={(data) => `Case ${ref} is escalated. ${nowIn(data)}`}
    >
      <ReasonSelect
        id="escalate-reason"
        value={reason}
        options={OPS_ESCALATION_REASONS}
        onChange={setReason}
      />
    </Command>
  );
}

export function NoteForm({ context }: { readonly context: CaseContext }) {
  const { deps, caseId, version } = context;
  const [text, setText] = useDraft(`${caseScope(caseId)}:note-text`);
  const ref = shortRef(caseId);
  return (
    <Command
      context={context}
      id="note"
      reportAs="note"
      title="Add an internal note"
      statement={`Add this note to case ${ref}. Notes are for staff only and are never shown to the person the case is about. A note cannot be changed or removed once added.`}
      valid={noteValid(text)}
      send={() => addNote(deps, caseId, text, version)}
      // the draft is cleared only when the server has the note (A-43)
      onOk={() => {
        setText('');
      }}
      done={() => `The note is added to case ${ref}.`}
    >
      <div className="field wide">
        <label htmlFor="note-text">Note (staff only)</label>
        <textarea
          id="note-text"
          value={text}
          maxLength={NOTE_MAX_LENGTH}
          rows={5}
          aria-describedby="note-text-hint"
          onChange={(event) => {
            setText(event.target.value);
          }}
        />
        <p id="note-text-hint" className="hint">
          Free text, up to {NOTE_MAX_LENGTH} characters. What you type is kept on this page if
          sending fails, and nowhere else.
        </p>
      </div>
    </Command>
  );
}

export function ResolveForm({ context }: { readonly context: CaseContext }) {
  const { deps, caseId, version } = context;
  const ref = shortRef(caseId);
  return (
    <Command
      context={context}
      id="resolve"
      reportAs="resolve"
      title="Resolve"
      statement={`Mark case ${ref} resolved. It stays open to notes until it is closed. Nothing changes in the record the case is about.`}
      send={() => resolveCase(deps, caseId, version)}
      done={(data) => `Case ${ref} is resolved. ${nowIn(data)}`}
    />
  );
}

export function CloseForm({ context }: { readonly context: CaseContext }) {
  const { deps, caseId, version } = context;
  const ref = shortRef(caseId);
  return (
    <Command
      context={context}
      id="close"
      reportAs="close"
      title="Close"
      statement={`Close case ${ref}. A closed case takes no further action or note. Nothing changes in the record the case is about.`}
      send={() => closeCase(deps, caseId, version)}
      done={(data) => `Case ${ref} is closed. ${nowIn(data)}`}
    />
  );
}
