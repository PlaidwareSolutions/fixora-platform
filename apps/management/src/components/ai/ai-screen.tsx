'use client';

import type { AiRolloutResponse } from '@fixora/api-client';
import { StateView, When } from '@fixora/staff-shell';
import { useEffect, useState } from 'react';

import { holds } from '../../lib/access';
import { type AiView, readAi } from '../../lib/ai/ai-api';
import { EVIDENCE_STANDING_TEXT, unreadStates } from '../../lib/ai/evidence';
import { type AiRefusal, aiCopy } from '../../lib/ai/refusals';
import {
  AI_ROLLOUT_DECIDE_PERMISSION,
  AI_ROLLOUT_PROPOSE_PERMISSION,
  AI_VERSION_REGISTER_PERMISSION,
  decisionsFor,
  nameSet,
  pendingOf,
  providerOf,
  rollbackTargets,
  shortId,
  stillCurrent,
} from '../../lib/ai/versions';
import { useServices } from '../../lib/app-context';
import { useCommandDeps } from '../../lib/commands/use-command-deps';
import { useReadWhenActionsReturn, useScreenRead } from '../../lib/commands/use-screen-read';
import { useShell } from '../../lib/shell-context';
import type { Outcome } from '../common/command';
import { RefusalNotice } from '../common/refusal-notice';
import { Changes, Empty, Reading, ScreenHead, TableWrap } from '../common/screen';
import { AgreementView, CostView } from './ai-evidence';
import {
  type AiFormContext,
  AiOutcomeView,
  DecisionForm,
  RegisterContentForm,
  RegisterModelForm,
  RollbackForm,
  RolloutForm,
  SetView,
} from './ai-forms';

/**
 * `/manage/ai` (FIX-MGMT-007 D-1): the model, prompt and rule versions this environment's diagnosis
 * analysis runs as, the proposal waiting for a second person, the rollout history, and the governed
 * commands over the eight FIX-DIAG-011 routes. The screen offers a prompt or rule change and a
 * rollback; it holds no control for the model that runs, the provider or the switch-off (AC-3).
 * Part 2 adds the evidence beside the sets: the evaluation figures of the set that runs and of the
 * proposal waiting (FIX-INT-006) and the month's recorded AI cost beside the monthly ceiling
 * (FIX-DIAG-012), each as the server answers it. The ceiling is monitored: no control changes it.
 */

const REPORT = Object.freeze({ name: 'ai_load_failed', route: '/manage/ai' });

const STATUS_WORDS: Readonly<Record<AiRolloutResponse['status'], string>> = Object.freeze({
  PROPOSED: 'waiting for a second person',
  ACTIVE: 'running now',
  SUPERSEDED: 'replaced',
  DECLINED: 'declined',
});

function who(id: string, me: string | undefined) {
  return <span title={id}>{id === me ? 'you' : `account ${shortId(id)}`}</span>;
}

function Pending({
  rollout,
  view,
  context,
  canDecide,
  me,
}: {
  readonly rollout: AiRolloutResponse;
  readonly view: AiView;
  readonly context: AiFormContext | undefined;
  readonly canDecide: boolean;
  readonly me: string | undefined;
}) {
  const { active } = view.rollouts;
  const current = stillCurrent(rollout, active);
  const allowed = decisionsFor(rollout, me);
  const mine = rollout.proposed_by === me;
  return (
    <section aria-labelledby="ai-pending" data-rollout={rollout.ai_rollout_id}>
      <h2 id="ai-pending">
        {rollout.kind === 'ROLLBACK' ? 'A rollback' : 'A change'} waiting for a second person
      </h2>
      <dl className="pairs">
        <div>
          <dt>Proposed by</dt>
          <dd>
            {who(rollout.proposed_by, me)} on <When iso={rollout.proposed_at} none="not yet" />
          </dd>
        </div>
        <div>
          <dt>Evidence reference</dt>
          <dd data-testid="pending-evidence">{rollout.evidence_reference}</dd>
        </div>
      </dl>
      <h3>Proposed versions</h3>
      <SetView set={rollout} view={view} testId="pending-set" />
      {view.evidence.pending === undefined ? null : (
        <AgreementView
          evidence={view.evidence.pending}
          of="the proposed versions"
          testId="pending-agreement"
        />
      )}
      {current ? null : (
        <p className="notice" data-testid="pending-stale">
          The versions that run changed since this was proposed: it can no longer be approved.
          Decline it, and propose again from what runs now.
        </p>
      )}
      {context === undefined || !canDecide ? null : (
        <Changes label="Decide this proposal">
          {allowed.approve && current ? (
            <DecisionForm
              context={context}
              view={view}
              rollout={rollout}
              active={active}
              decision="approve"
              mine={mine}
            />
          ) : mine ? (
            <p className="help" data-testid="approve-not-offered">
              You proposed this, so you may not approve it: another administrator must.
            </p>
          ) : null}
          {allowed.decline ? (
            <DecisionForm
              context={context}
              view={view}
              rollout={rollout}
              active={active}
              decision="decline"
              mine={mine}
            />
          ) : null}
        </Changes>
      )}
    </section>
  );
}

function History({ view, me }: { readonly view: AiView; readonly me: string | undefined }) {
  const { rollouts, next_after: more } = view.rollouts;
  return (
    <section aria-labelledby="ai-history">
      <h2 id="ai-history">Rollout history</h2>
      {rollouts.length === 0 ? (
        <div data-testid="no-history">
          <Empty icon="history" title="No rollout is recorded for this environment." />
        </div>
      ) : (
        <TableWrap stack label="Rollouts, newest first">
          <table data-testid="history">
            <caption>The newest rollouts of this environment, newest first</caption>
            <thead>
              <tr>
                <th scope="col">Proposed</th>
                <th scope="col">Kind</th>
                <th scope="col">State</th>
                <th scope="col">Versions</th>
                <th scope="col">Evidence reference</th>
                <th scope="col">Proposed by</th>
                <th scope="col">Decided</th>
              </tr>
            </thead>
            <tbody>
              {rollouts.map((rollout) => {
                const named = nameSet(rollout, view.versions);
                return (
                  <tr key={rollout.ai_rollout_id} data-status={rollout.status}>
                    <td data-label="Proposed">
                      <When iso={rollout.proposed_at} none="not yet" />
                    </td>
                    <td data-label="Kind">
                      {rollout.kind === 'ROLLBACK' ? 'Rollback' : 'Rollout'}
                    </td>
                    <td data-label="State">
                      <span
                        className="chip"
                        data-tone={rollout.status === 'ACTIVE' ? 'good' : undefined}
                      >
                        {STATUS_WORDS[rollout.status]}
                      </span>
                    </td>
                    <td data-label="Versions">
                      {named.model}; {named.prompt}; {named.rule}
                    </td>
                    <td data-label="Evidence reference">{rollout.evidence_reference}</td>
                    <td data-label="Proposed by">{who(rollout.proposed_by, me)}</td>
                    <td data-label="Decided">
                      {rollout.decided_by === null ? (
                        'not yet'
                      ) : (
                        <>
                          <When iso={rollout.decided_at} none="not yet" /> by{' '}
                          {who(rollout.decided_by, me)}
                        </>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </TableWrap>
      )}
      {more === null ? null : (
        <p className="notice" data-testid="history-more">
          Only the 50 newest rollouts are shown. A rollback can return only to one of these.
        </p>
      )}
    </section>
  );
}

export function AiScreen() {
  const deps = useCommandDeps();
  const shell = useShell();
  const { reporter } = useServices();
  const { state, refresh, reading } = useScreenRead<AiView, AiRefusal>(
    readAi,
    REPORT,
    ({ evidence }) => unreadStates(evidence).length > 0,
  );
  const [outcome, setOutcome] = useState<Outcome<AiRefusal> | undefined>(undefined);
  const [blocked, setBlocked] = useState<AiRefusal | undefined>(undefined);

  useEffect(() => {
    reporter.report({ kind: 'funnel', name: 'ai_opened', route: '/manage/ai' });
  }, [reporter]);
  useReadWhenActionsReturn(shell.actionsAllowed, refresh);
  // an evidence read that failed does not fail the screen, so it is reported here (Part 2, D-19)
  const evidence = state.phase === 'ready' ? state.data.evidence : undefined;
  useEffect(() => {
    if (evidence === undefined) return;
    for (const unread of unreadStates(evidence)) {
      reporter.report({
        kind: 'error',
        name: 'ai_evidence_unread',
        route: '/manage/ai',
        state: unread.state,
        ...(unread.reference === undefined ? {} : { correlationId: unread.reference }),
      });
    }
  }, [evidence, reporter]);

  const readRefusal =
    state.phase === 'failed' ? state.refusal : state.phase === 'ready' ? state.stale : undefined;
  const secondFactor =
    blocked ?? (readRefusal?.effect === 'second_factor' ? readRefusal : undefined);
  if (secondFactor !== undefined) {
    return (
      <>
        <StateView state="second_factor_required" reference={secondFactor.reference} />
        {shell.retryAccess === undefined ? null : (
          <button type="button" onClick={shell.retryAccess}>
            Enter the code
          </button>
        )}
      </>
    );
  }

  const context: AiFormContext | undefined =
    deps === undefined || !shell.actionsAllowed
      ? undefined
      : {
          deps,
          blocked:
            state.phase === 'ready' && state.stale !== undefined
              ? 'stale'
              : reading
                ? 'reading'
                : undefined,
          onOutcome: setOutcome,
          refresh,
          onBlock: setBlocked,
        };
  const canPropose = holds(shell.permissions, AI_ROLLOUT_PROPOSE_PERMISSION);
  const canDecide = holds(shell.permissions, AI_ROLLOUT_DECIDE_PERMISSION);
  const canRegister = holds(shell.permissions, AI_VERSION_REGISTER_PERMISSION);
  const view = state.phase === 'ready' ? state.data : undefined;
  const active = view?.rollouts.active ?? null;
  const pending = view === undefined ? undefined : pendingOf(view.rollouts.rollouts);
  const targets =
    view === undefined || active === null ? [] : rollbackTargets(view.rollouts.rollouts, active);
  const provider = view === undefined ? undefined : providerOf(active, view.versions);

  return (
    <>
      <ScreenHead
        title="AI versions"
        lead="The model, the prompt and the rules the diagnosis analysis runs as, and every change of them."
        guard="Whatever versions run, a person still reviews the result where review is required and the fixed safety rules still apply."
        again={{
          what: 'the versions',
          onClick: refresh,
          reading,
        }}
        aboutTitle="How a version changes, and what is not here"
        about={
          <>
            <p data-testid="governed">
              The diagnosis analysis runs as one set of versions per environment: a model, a prompt
              and the safety and decision rules. A change is proposed by one administrator and
              applied only when another approves it.
            </p>
            <p data-testid="not-here">
              Three things are not changed here. The AI provider: that is a founder decision with
              its own architecture record. The model that runs: the owner approves each model
              change, and that approval cannot be recorded yet, so the server refuses a model
              switch. Switching the analysis off: that is the service&rsquo;s own configuration.
            </p>
            <p data-testid="evidence-note">{EVIDENCE_STANDING_TEXT}</p>
          </>
        }
      />
      {outcome === undefined ? null : (
        <AiOutcomeView
          outcome={outcome}
          reads={{ failed: readRefusal !== undefined, running: reading }}
        />
      )}
      {state.phase === 'loading' ? <Reading>Reading the versions.</Reading> : null}
      {state.phase === 'failed' ? (
        <RefusalNotice
          id={state.refusal.id}
          copy={aiCopy(state.refusal.id)}
          reference={state.refusal.reference}
        />
      ) : null}
      {state.phase === 'ready' && state.stale !== undefined ? (
        <RefusalNotice
          id={state.stale.id}
          copy={{
            title: 'The versions could not be read again',
            body: 'What is shown may be out of date, so every change is switched off until a read succeeds.',
          }}
          reference={state.stale.reference}
        />
      ) : null}
      {view === undefined ? null : (
        <>
          <section aria-labelledby="ai-active">
            <h2 id="ai-active">Running now</h2>
            <dl className="pairs">
              <div>
                <dt>Environment</dt>
                <dd data-testid="environment">{view.rollouts.environment}</dd>
              </div>
            </dl>
            <p className="help">
              This is the environment this page is served from. Each environment has its own set;
              the others are not visible from here.
            </p>
            {active === null ? (
              <p className="notice" data-testid="no-active">
                No version set is recorded as running in this environment. The first set includes a
                model, so it cannot be proposed here: it needs the owner&rsquo;s approval, which
                cannot be recorded yet.
              </p>
            ) : (
              <>
                <SetView set={active} view={view} testId="active-set" />
                {view.evidence.active === undefined ? null : (
                  <AgreementView
                    evidence={view.evidence.active}
                    of="the versions running now"
                    testId="active-agreement"
                  />
                )}
                <p className="help" data-testid="active-since">
                  Since <When iso={active.decided_at} none="not yet" />, approved by{' '}
                  {active.decided_by === null ? 'nobody' : who(active.decided_by, shell.userId)}.
                  Evidence reference: {active.evidence_reference}.
                </p>
              </>
            )}
          </section>
          {pending === undefined ? null : (
            // keyed by the proposal: a confirmation belongs to the proposal it was opened for
            <Pending
              key={pending.ai_rollout_id}
              rollout={pending}
              view={view}
              context={context}
              canDecide={canDecide}
              me={shell.userId}
            />
          )}
          <History view={view} me={shell.userId} />
          <CostView evidence={view.evidence.cost} />
          {context === undefined || !canPropose || active === null ? null : pending ===
            undefined ? (
            <section aria-labelledby="ai-propose">
              <h2 id="ai-propose">Propose a change</h2>
              <Changes label="Propose a change">
                {/* keyed by the active rollout: an untyped choice follows what runs now */}
                <RolloutForm
                  key={active.ai_rollout_id}
                  context={context}
                  view={view}
                  active={active}
                />
                {targets.length === 0 ? (
                  <p className="help" data-testid="no-rollback">
                    There is no earlier rollout with this model to return to.
                  </p>
                ) : (
                  <RollbackForm
                    key={`rollback-${active.ai_rollout_id}`}
                    context={context}
                    view={view}
                    active={active}
                    targets={targets}
                  />
                )}
              </Changes>
            </section>
          ) : (
            <p className="notice" data-testid="one-at-a-time">
              One proposal at a time: a new change can be proposed once this one is decided.
            </p>
          )}
          {context === undefined || !canRegister ? null : (
            <section aria-labelledby="ai-register">
              <h2 id="ai-register">Register a version</h2>
              <p className="help">
                A version is registered before it can be proposed. Registering changes nothing that
                runs.
              </p>
              <Changes label="Register a version">
                <RegisterContentForm context={context} kind="prompt" />
                <RegisterContentForm context={context} kind="rule" />
                {provider === undefined ? (
                  <p className="help" data-testid="no-model-registration">
                    A model version cannot be registered here while the provider of the model that
                    runs is not known: the provider is never typed.
                  </p>
                ) : (
                  <RegisterModelForm context={context} provider={provider} />
                )}
              </Changes>
            </section>
          )}
        </>
      )}
    </>
  );
}
