'use client';

import type {
  OpsCaseViewResponse,
  OpsManualActionCommandResponse,
  OpsManualActionHistoryResponse,
  OpsManualActionView,
} from '@fixora/api-client';

import {
  type CaseResult,
  authorizeAction,
  caseScope,
  executeAction,
  proposeAction,
} from '../../lib/cases/case-api';
import {
  type KindEntry,
  actionOffer,
  actionStateText,
  isRecordId,
  kindEntry,
  outcomeNextStep,
  proposableKinds,
  recordedInputOf,
  recordedInputText,
} from '../../lib/cases/manual-actions';
import type { CaseRead } from '../../lib/cases/use-case-data';
import { caseCopy } from '../../lib/cases/refusals';
import { isListed } from '../../lib/reason-codes';
import { readableCode } from '../../lib/words';
import { type ActionReportNames, useAction } from '../../lib/review/use-action';
import { useDraft } from '../../lib/review/use-draft';
import { ActionPanel } from '../review/action-panel';
import { SupportReference } from './case-notice';
import { shortRef } from '../review/labels';
import { ReasonSelect } from '../reason-select';
import { type CaseContext, applied } from './case-forms';
import { Coded, Loading, When } from '../blocks';

/**
 * The manual actions of a case (FIX-OPSW-011 D-1 to D-7): what the server recorded, and propose,
 * authorize and execute where the person's list and the action's state allow it. The client never
 * calls an owning-domain command: it records the intent and asks the server to execute it, and the
 * server calls the one command of the kind. An action whose answer is not known is never shown as a
 * success, and no retry is offered (the server offers none). Reports carry closed names only.
 */

/** Section 15 names (OD-W8-26 A). */
const STARTED_REPORTS: ActionReportNames = Object.freeze({
  ok: 'manual_action_started',
  failed: 'manual_action_rejected',
  route: '/ops/cases',
});
/**
 * Review L-1: an accepted execute is not an outcome (the action is EXECUTING until the owning domain
 * answers), so it is reported as sent, never as `manual_action_completed`.
 */
const EXECUTION_REPORTS: ActionReportNames = Object.freeze({
  ok: 'manual_action_execution_sent',
  failed: 'manual_action_rejected',
  route: '/ops/cases',
});

const kindLabel = (kind: string): string => kindEntry(kind)?.label ?? kind;

/** The typed fields of one kind's draft: field name to text. Anything else reads as none typed. */
function typedFields(draft: string): Readonly<Record<string, string>> {
  if (draft === '') return {};
  try {
    const parsed: unknown = JSON.parse(draft);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter((e): e is [string, string] => typeof e[1] === 'string'),
    );
  } catch {
    return {};
  }
}

/** The recorded input of an action as a sentence part; empty where the kind records none. */
/**
 * The record an action changes. A kind whose target a person typed shows the whole identifier at
 * every step (review finding 4): nothing ties it to the case's subject, so the authorizer must be
 * able to check it against the credential workbench.
 */
const targetText = (action: OpsManualActionView): string =>
  `${readableCode(action.target_type)} ${
    kindEntry(action.action_kind)?.targetLabel === undefined
      ? shortRef(action.target_id)
      : action.target_id
  }`;

/** The reason as the list words it, in quotes; one that is on no list any more is read from its code. */
const reasonWords = (kind: string, code: string): string =>
  `“${kindEntry(kind)?.reasons?.find((o) => o.code === code)?.label ?? readableCode(code)}”`;

const recordedSentence = (action: OpsManualActionView): string => {
  const parts = recordedInputText(action);
  return parts.length === 0 ? '' : ` Recorded with the proposal: ${parts.join('; ')}.`;
};

function Step({
  context,
  id,
  reportAs,
  reports,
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
  readonly reportAs: string;
  readonly reports: ActionReportNames;
  readonly title: string;
  readonly statement: string;
  readonly valid?: boolean;
  readonly send: () => Promise<CaseResult<OpsManualActionCommandResponse>>;
  readonly done: (data: OpsManualActionCommandResponse) => string;
  readonly onOk?: () => void;
  readonly children?: React.ReactNode;
}) {
  const action = useAction<Parameters<CaseContext['onRefusal']>[0]>(reports);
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
            context.onDone(done(data) + applied(replayed));
          },
          onRefusal: context.onRefusal,
        });
      }}
    >
      {children}
    </ActionPanel>
  );
}

export function ProposeForm({
  context,
  view,
  kinds,
}: {
  readonly context: CaseContext;
  readonly view: OpsCaseViewResponse;
  readonly kinds: readonly KindEntry[];
}) {
  const [picked, setPicked] = useDraft(`${caseScope(context.caseId)}:propose-kind`);
  const entry = kinds.find((k) => k.kind === picked) ?? kinds[0];
  if (entry === undefined) return null;
  // one form per kind: a change of kind is a new form, so nothing typed or confirmed for one kind
  // is ever sent with another
  return (
    <ProposeKind key={entry.kind} context={context} view={view} entry={entry}>
      <div className="field">
        <label htmlFor="propose-kind">Kind</label>
        <select
          id="propose-kind"
          value={entry.kind}
          onChange={(event) => {
            setPicked(event.target.value);
          }}
        >
          {kinds.map((k) => (
            <option key={k.kind} value={k.kind}>
              {k.label}
            </option>
          ))}
        </select>
      </div>
    </ProposeKind>
  );
}

function ProposeKind({
  context,
  view,
  entry,
  children,
}: {
  readonly context: CaseContext;
  readonly view: OpsCaseViewResponse;
  readonly entry: KindEntry;
  readonly children: React.ReactNode;
}) {
  const { deps, caseId, version } = context;
  const scope = caseScope(caseId);
  const [reason, setReason] = useDraft(`${scope}:propose-reason:${entry.kind}`);
  // FIX-OPS-006 D-8: the kind's typed fields, held per kind; `target` is the record a kind names
  // when it is not the case's subject
  const [draft, setDraft] = useDraft(`${scope}:propose-input:${entry.kind}`);
  const reasons = entry.reasons ?? [];
  const listed = isListed(reasons, reason);
  const typed = typedFields(draft);
  const setField = (name: string, text: string) => {
    setDraft(JSON.stringify({ ...typed, [name]: text }));
  };
  const named = entry.targetLabel !== undefined;
  const targetId = named ? (typed.target ?? '') : view.case.subject_id;
  const targetValid = !named || isRecordId(targetId);
  const input = recordedInputOf(entry, typed);
  const caseSubject = `${readableCode(view.case.subject_type)} ${shortRef(view.case.subject_id)}`;
  const subject = named
    ? // a typed target is shown whole: it is the only place the person can check what they typed
      `${readableCode(entry.targetType)} ${targetValid ? targetId : ''}`
    : `${caseSubject}, the record this case is about`;
  const recorded =
    input === undefined || entry.input.length === 0
      ? ''
      : ` Recorded with it: ${entry.input.map((f) => `${f.label}: ${String(input[f.name])}`).join('; ')}.`;
  return (
    <Step
      context={context}
      id="propose"
      reportAs="propose"
      reports={STARTED_REPORTS}
      title="Propose a manual action"
      statement={`Propose "${entry.label}" on ${subject}, with the reason ${listed ? reasonWords(entry.kind, reason) : ''}.${recorded} ${entry.changes} Nothing changes until it is authorized and executed.`}
      valid={listed && targetValid && input !== undefined}
      send={() =>
        proposeAction(
          deps,
          caseId,
          {
            kind: entry.kind,
            targetType: entry.targetType,
            targetId,
            reasonCode: reason,
            ...(input === undefined ? {} : { input }),
          },
          version,
        )
      }
      onOk={() => {
        setReason('');
        setDraft('');
      }}
      done={() => `"${entry.label}" is proposed. It waits to be authorized.`}
    >
      {children}
      {named ? (
        <>
          <div className="field">
            <label htmlFor="propose-target">{entry.targetLabel}</label>
            <input
              id="propose-target"
              type="text"
              autoComplete="off"
              spellCheck={false}
              value={typed.target ?? ''}
              aria-describedby="propose-target-hint"
              onChange={(event) => {
                setField('target', event.target.value);
              }}
            />
          </div>
          <p className="hint" id="propose-target-hint">
            Both are on the page of {caseSubject} under Credential review: open “Reference and
            version” at the credential. Fixora decides whether it may be changed.
          </p>
        </>
      ) : (
        <p className="hint wide">On {subject}.</p>
      )}
      {entry.input.map((field) => (
        <div key={field.name} className="field">
          <label htmlFor={`propose-input-${field.name}`}>{field.label}</label>
          <input
            id={`propose-input-${field.name}`}
            type="text"
            inputMode={field.type === 'version' ? 'numeric' : 'text'}
            autoComplete="off"
            spellCheck={false}
            value={typed[field.name] ?? ''}
            onChange={(event) => {
              setField(field.name, event.target.value);
            }}
          />
        </div>
      ))}
      <ReasonSelect id="propose-reason" value={reason} options={reasons} onChange={setReason} />
    </Step>
  );
}

function ActionSteps({
  context,
  action,
  permissions,
  caseState,
}: {
  readonly context: CaseContext;
  readonly action: OpsManualActionView;
  readonly permissions: readonly string[];
  readonly caseState: OpsCaseViewResponse['case']['state'];
}) {
  const offer = actionOffer(action, permissions, caseState);
  const label = kindLabel(action.action_kind);
  const ref = shortRef(action.id);
  return (
    <>
      {offer.authorize ? (
        <Step
          context={context}
          id={`authorize-${action.id}`}
          reportAs="authorize"
          reports={STARTED_REPORTS}
          title={`Authorize "${label}" (${ref})`}
          statement={`Authorize "${label}" on ${targetText(action)}, with the reason ${reasonWords(action.action_kind, action.reason_code)}.${recordedSentence(action)} Where a second person is required, Fixora refuses the person who proposed it.`}
          send={() => authorizeAction(context.deps, context.caseId, action.id, action.version)}
          done={() => `"${label}" is authorized. It waits to be executed.`}
        />
      ) : null}
      {offer.execute ? (
        <Step
          context={context}
          id={`execute-${action.id}`}
          reportAs="execute"
          reports={EXECUTION_REPORTS}
          title={`Execute "${label}" (${ref})`}
          statement={`Execute "${label}" on ${targetText(action)}.${recordedSentence(action)} ${kindEntry(action.action_kind)?.changes ?? ''} Fixora asks for it once; it can still be refused. The answer is shown when the case is read again. This needs a sign-in from the last 15 minutes.`}
          send={() => executeAction(context.deps, context.caseId, action.id, action.version)}
          done={() =>
            `"${label}" was sent to the owning domain. Its answer is shown below once it is known.`
          }
        />
      ) : null}
    </>
  );
}

export function ManualActionsSection({
  view,
  actions,
  context,
  permissions,
}: {
  readonly view: OpsCaseViewResponse;
  readonly actions: CaseRead<OpsManualActionHistoryResponse>;
  readonly context: CaseContext | undefined;
  readonly permissions: readonly string[];
}) {
  const { state } = actions;
  const kinds = proposableKinds(
    view,
    permissions,
    state.phase === 'ready' ? state.data.manual_actions : [],
  );
  return (
    <section
      className="card deeds"
      aria-labelledby="manual-actions-title"
      data-section="manual-actions"
    >
      <h2 id="manual-actions-title">Manual actions</h2>
      {state.phase === 'loading' ? <Loading>Reading the manual actions.</Loading> : null}
      {state.phase === 'failed' ? (
        <p
          className="notice"
          role="status"
          data-testid="actions-failed"
          data-refusal={state.refusal.id}
        >
          {caseCopy(state.refusal.id).title}. The manual actions could not be read, so none is
          offered. <SupportReference reference={state.refusal.reference} />
        </p>
      ) : null}
      {state.phase === 'ready' ? (
        <>
          {state.data.manual_actions.length === 0 ? (
            <p className="nothing-yet">No manual action has been proposed on this case.</p>
          ) : (
            <ol className="plain-rows" data-testid="manual-actions">
              {state.data.manual_actions.map((a) => (
                <li key={a.id} data-manual-action={a.id} data-state={a.state}>
                  <p>
                    <strong>{kindLabel(a.action_kind)}</strong> ({shortRef(a.id)}) on{' '}
                    {targetText(a)}, reason <Coded code={a.reason_code} />
                  </p>
                  {recordedInputText(a).length === 0 ? null : (
                    <p data-testid="action-input">
                      Recorded with the proposal: {recordedInputText(a).join('; ')}
                    </p>
                  )}
                  <p data-testid="action-state">{actionStateText(a.state, view.case.state)}</p>
                  {a.outcome_code === null ? null : (
                    <p>
                      Outcome: <Coded code={a.outcome_code} />{' '}
                      {outcomeNextStep(a.action_kind, a.outcome_code)}
                    </p>
                  )}
                  <p className="row-note">
                    Proposed by {shortRef(a.proposed_by_user_id)}, <When iso={a.proposed_at} />
                    {a.authorized_by_user_id === null || a.authorized_at === null ? null : (
                      <>
                        ; authorized by {shortRef(a.authorized_by_user_id)},{' '}
                        <When iso={a.authorized_at} />
                      </>
                    )}
                    {a.finished_at === null ? null : (
                      <>
                        ; finished <When iso={a.finished_at} />
                      </>
                    )}
                  </p>
                  {context === undefined ? null : (
                    // a re-read that moves the action is a new panel: no confirmation survives it
                    <ActionSteps
                      key={a.version}
                      context={context}
                      action={a}
                      permissions={permissions}
                      caseState={view.case.state}
                    />
                  )}
                </li>
              ))}
            </ol>
          )}
          {context === undefined || kinds.length === 0 ? null : (
            <ProposeForm context={context} view={view} kinds={kinds} />
          )}
        </>
      ) : null}
    </section>
  );
}
