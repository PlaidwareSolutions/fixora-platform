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
  ACTION_STATE_TEXT,
  type KindEntry,
  actionOffer,
  kindEntry,
  proposableKinds,
} from '../../lib/cases/manual-actions';
import type { CaseRead } from '../../lib/cases/use-case-data';
import { caseCopy } from '../../lib/cases/refusals';
import { isListed } from '../../lib/reason-codes';
import { type ActionReportNames, useAction } from '../../lib/review/use-action';
import { useDraft } from '../../lib/review/use-draft';
import { ActionPanel } from '../review/action-panel';
import { shortRef, when } from '../review/labels';
import { ReasonSelect } from '../reason-select';
import type { CaseContext } from './case-forms';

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
          onOk: (data) => {
            onOk?.();
            context.onDone(done(data));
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
  const { deps, caseId, version } = context;
  const scope = caseScope(caseId);
  const [picked, setPicked] = useDraft(`${scope}:propose-kind`);
  const entry = kinds.find((k) => k.kind === picked) ?? kinds[0];
  const [reason, setReason] = useDraft(`${scope}:propose-reason:${entry?.kind ?? ''}`);
  if (entry === undefined) return null;
  const reasons = entry.reasons ?? [];
  const listed = isListed(reasons, reason);
  const subject = `${view.case.subject_type} ${shortRef(view.case.subject_id)}`;
  return (
    <Step
      context={context}
      id="propose"
      reportAs="propose"
      reports={STARTED_REPORTS}
      title="Propose a manual action"
      statement={`Propose "${entry.label}" on ${subject}, the record this case is about, with the reason ${listed ? reason : ''}. ${entry.changes} Nothing changes until it is authorized and executed.`}
      valid={listed}
      send={() =>
        proposeAction(
          deps,
          caseId,
          {
            kind: entry.kind,
            targetType: entry.targetType,
            targetId: view.case.subject_id,
            reasonCode: reason,
          },
          version,
        )
      }
      onOk={() => {
        setReason('');
      }}
      done={() => `"${entry.label}" is proposed. It waits to be authorized.`}
    >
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
      <p className="hint">On {subject}, the record this case is about.</p>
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
          statement={`Authorize "${label}" with the reason ${action.reason_code}. Where a second person is required, the server refuses the person who proposed it.`}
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
          statement={`Execute "${label}" on ${action.target_type} ${shortRef(action.target_id)}. ${kindEntry(action.action_kind)?.changes ?? ''} The server calls the owning domain once; its answer is shown when the case is read again. This needs a sign-in from the last 15 minutes.`}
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
    <section aria-labelledby="manual-actions-title" data-section="manual-actions">
      <h2 id="manual-actions-title">Manual actions</h2>
      {state.phase === 'loading' ? <p role="status">Reading the manual actions.</p> : null}
      {state.phase === 'failed' ? (
        <p className="notice" role="status" data-testid="actions-failed">
          {caseCopy(state.refusal.id).title}. The manual actions could not be read, so none is
          offered.
        </p>
      ) : null}
      {state.phase === 'ready' ? (
        <>
          {state.data.manual_actions.length === 0 ? (
            <p>No manual action has been proposed on this case.</p>
          ) : (
            <ol data-testid="manual-actions">
              {state.data.manual_actions.map((a) => (
                <li key={a.id} data-manual-action={a.id} data-state={a.state}>
                  <p>
                    <strong>{kindLabel(a.action_kind)}</strong> ({shortRef(a.id)}) on{' '}
                    <code>{a.target_type}</code> <code>{shortRef(a.target_id)}</code>, reason{' '}
                    <code>{a.reason_code}</code>
                  </p>
                  <p data-testid="action-state">{ACTION_STATE_TEXT[a.state]}</p>
                  {a.outcome_code === null ? null : (
                    <p>
                      Outcome: <code>{a.outcome_code}</code>
                    </p>
                  )}
                  <p>
                    Proposed by {shortRef(a.proposed_by_user_id)}, {when(a.proposed_at)}
                    {a.authorized_by_user_id === null || a.authorized_at === null
                      ? ''
                      : `; authorized by ${shortRef(a.authorized_by_user_id)}, ${when(a.authorized_at)}`}
                    {a.finished_at === null ? '' : `; finished ${when(a.finished_at)}`}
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
