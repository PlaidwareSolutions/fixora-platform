'use client';

import type { ComplaintResponse } from '@fixora/api-client';
import { useEffect, useState } from 'react';

import { useServices } from '../../lib/app-context';
import { isUuid } from '../../lib/claims/claim-api';
import type { ClaimRefusal } from '../../lib/claims/refusals';
import { useClaimDeps } from '../../lib/claims/use-claim-data';
import {
  type ComplaintStep,
  complaintScope,
  complaintStep,
} from '../../lib/complaints/complaint-api';
import { COMPLAINT_STEP_KEY, complaintOffer } from '../../lib/complaints/offer';
import { useComplaint } from '../../lib/complaints/use-complaint-data';
import { ShellContext, useShell } from '../../lib/shell-context';
import { complaintCategory } from '../../lib/risk-lists';
import { ClaimCommand, type ClaimContext } from '../claims/claim-forms';
import { ClaimNotice } from '../claims/claim-notice';
import { shortRef } from '../review/labels';
import { COMPLAINT_REPORTS, COMPLAINT_STATUS, SUBJECT_KIND } from './labels';
import { DoneHere, type DoneMessage, Empty, Fact, Loading, When } from '../blocks';
import { OfflineNotice } from '../offline-notice';
import { PageHead, RefreshButton } from '../page-head';
import { useSecondFactor } from '../use-second-factor';

/**
 * One complaint's workbench (FIX-OPSW-009 Part 2 D-15, D-16): the Trust & Risk record and the one
 * step its state allows. A step carries no content: no severity, finding or outcome is decided and no
 * consequence follows (FIX-RISK-008; OD-W6-15 placeholder). Everything shown is the server's read;
 * the server decides each step.
 */

const NO_EFFECT =
  'Nothing else changes: no finding, outcome, block, suspension, eligibility effect, payout hold or notification follows.';

export const COMPLAINT_STEP_STATEMENT: Readonly<Record<ComplaintStep, string>> = Object.freeze({
  triage: `This records that the complaint is triaged. ${NO_EFFECT}`,
  investigate: `This records that an investigation of the complaint has started. ${NO_EFFECT}`,
  propose: `This records that a resolution is proposed. No resolution text or outcome is taken here. ${NO_EFFECT}`,
  resolve: `This records that the complaint is resolved. ${NO_EFFECT}`,
  close: `This closes the resolved complaint. A closed complaint cannot be moved again. ${NO_EFFECT}`,
});

const STEP_TITLE: Readonly<Record<ComplaintStep, string>> = Object.freeze({
  triage: 'Triage the complaint',
  investigate: 'Start the investigation',
  propose: 'Propose a resolution',
  resolve: 'Resolve the complaint',
  close: 'Close the complaint',
});

const STEP_DONE: Readonly<Record<ComplaintStep, string>> = Object.freeze({
  triage: 'The complaint is triaged.',
  investigate: 'The complaint is being investigated.',
  propose: 'A resolution is proposed.',
  resolve: 'The complaint is resolved.',
  close: 'The complaint is closed.',
});

export function ComplaintBody({
  complaint,
  context,
  notice,
}: {
  readonly complaint: ComplaintResponse;
  readonly context: ClaimContext;
  readonly notice: ClaimRefusal | undefined;
}) {
  const { permissions = [] } = useShell();
  const step = complaintOffer(complaint.status);
  const mayStep = permissions.includes(COMPLAINT_STEP_KEY);
  const { deps, scope } = context;
  return (
    <>
      <div className="bench">
        <div className="bench-facts">
          <section className="card" aria-labelledby="complaint-title" data-section="complaint">
            <h2 id="complaint-title">The complaint</h2>
            <dl className="facts">
              <Fact label="State" testId="complaint-status">
                {COMPLAINT_STATUS[complaint.status]}
              </Fact>
              <Fact label="About">{SUBJECT_KIND[complaint.subject_kind]}</Fact>
              <Fact label="Category">{complaintCategory(complaint.category_code)}</Fact>
              <Fact label="Opened">
                <When iso={complaint.opened_at} />
              </Fact>
              <Fact label="Last changed">
                <When iso={complaint.updated_at} />
              </Fact>
              <Fact label="Work order">
                <code>{shortRef(complaint.work_order_id)}</code>
              </Fact>
              <Fact label="Service request">
                <code>{shortRef(complaint.service_request_id)}</code>
              </Fact>
            </dl>
            <p className="hint">
              Fixora keeps only what a complaint is about and its category. What the customer wrote
              is not here, and nothing else changes when you move it to its next step.
            </p>
            <details className="support">
              <summary>Details for support</summary>
              <dl className="facts">
                <Fact label="Work order reference">
                  <code>{complaint.work_order_id}</code>
                </Fact>
                <Fact label="Category code">
                  <code>{complaint.category_code}</code>
                </Fact>
                <Fact label="Category list">{complaint.policy_version}</Fact>
              </dl>
            </details>
          </section>
        </div>
        <div className="bench-main">
          <section className="card deeds" aria-labelledby="actions-title" data-section="actions">
            <h2 id="actions-title">Actions</h2>
            {notice === undefined ? null : <ClaimNotice refusal={notice} />}
            {step === undefined ? (
              <p className="nothing-yet" data-testid="no-action">
                No action is open for a closed complaint.
              </p>
            ) : null}
            {step !== undefined && !mayStep ? (
              <p className="hint" data-testid="not-your-action">
                Your account cannot move a complaint.
              </p>
            ) : null}
            {step !== undefined && mayStep ? (
              <ClaimCommand
                key={`${step}:${String(complaint.version)}`}
                context={context}
                reports={COMPLAINT_REPORTS}
                id={`complaint-${step}`}
                reportAs={`complaint_${step}`}
                title={STEP_TITLE[step]}
                statement={COMPLAINT_STEP_STATEMENT[step]}
                send={() =>
                  complaintStep(deps, scope, complaint.complaint_id, step, complaint.version)
                }
                done={() => STEP_DONE[step]}
              />
            ) : null}
          </section>
        </div>
      </div>
    </>
  );
}

export function ComplaintWorkbench({ complaintId }: { readonly complaintId: string }) {
  const valid = isUuid(complaintId);
  const { state, refresh, busy, offline } = useComplaint(valid ? complaintId : undefined);
  const deps = useClaimDeps();
  const shell = useShell();
  const { reporter } = useServices();
  const [notice, setNotice] = useState<ClaimRefusal | undefined>(undefined);
  const [done, setDone] = useState<DoneMessage | undefined>(undefined);
  const code = useSecondFactor(refresh, setNotice);

  useEffect(() => {
    reporter.report({ kind: 'funnel', name: 'case_opened', route: '/ops/complaints' });
  }, [reporter]);

  const readRefusal =
    state.phase === 'failed' ? state.refusal : state.phase === 'ready' ? state.stale : undefined;
  const codeNeeded = code.needed(readRefusal);
  if (codeNeeded !== undefined) return codeNeeded;

  const context: ClaimContext | undefined =
    deps === undefined
      ? undefined
      : {
          deps,
          scope: complaintScope(complaintId),
          onDone: (message) => {
            setDone({ text: message });
            refresh();
          },
          onRefetch: refresh,
          onBlock: code.onBlock,
          onNotice: (refusal) => {
            if (refusal !== undefined) setDone(undefined);
            setNotice(refusal);
          },
        };
  // actions wait for a failed re-read, a lost connection and a read in flight
  const actionsOff = (state.phase === 'ready' && state.stale !== undefined) || offline;

  return (
    <>
      <PageHead
        title={`Complaint ${shortRef(complaintId)}`}
        lead="What the complaint is about, and the one step its state allows."
        state={state.phase === 'ready' ? COMPLAINT_STATUS[state.data.status] : undefined}
        back={{ href: '/ops/complaints', label: 'Back to the complaints' }}
      >
        <RefreshButton
          busy={busy}
          onRefresh={() => {
            shell.retryAccess?.();
            refresh();
          }}
        />
      </PageHead>
      {offline ? (
        <OfflineNotice>
          Actions are switched off; the complaint is read again when you are back online.
        </OfflineNotice>
      ) : null}
      {done === undefined ? null : <DoneHere message={done} settled={!busy} />}
      {!valid ? (
        <Empty icon="search" testId="not-found" announced>
          That is not a complaint reference.
        </Empty>
      ) : null}
      {valid && state.phase === 'loading' ? <Loading>Reading the complaint.</Loading> : null}
      {valid && state.phase === 'failed' ? (
        <ClaimNotice refusal={state.refusal} reads="unsaid" />
      ) : null}
      {state.phase === 'ready' && state.stale !== undefined ? (
        <ClaimNotice refusal={state.stale} reads="unsaid" />
      ) : null}
      {valid && state.phase === 'ready' && context !== undefined ? (
        <ShellContext.Provider
          value={{
            ...shell,
            staleLists: actionsOff,
            readFailed: state.stale !== undefined,
            readingAgain: busy,
          }}
        >
          <ComplaintBody complaint={state.data} context={context} notice={notice} />
        </ShellContext.Provider>
      ) : null}
    </>
  );
}
