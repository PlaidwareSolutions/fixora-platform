'use client';

import type { ComplaintResponse } from '@fixora/api-client';
import { StateView } from '@fixora/staff-shell';
import Link from 'next/link';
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
import { ClaimCommand, type ClaimContext } from '../claims/claim-forms';
import { ClaimNotice } from '../claims/claim-notice';
import { shortRef, when } from '../review/labels';
import { NotForRealData } from '../review/not-for-real-data';
import { COMPLAINT_REPORTS, COMPLAINT_STATUS, SUBJECT_KIND } from './labels';

/**
 * One complaint's workbench (FIX-OPSW-009 Part 2 D-15, D-16): the Trust & Risk record and the one
 * step its state allows. A step carries no content: no severity, finding or outcome is decided and no
 * consequence follows (FIX-RISK-008; OD-W6-15 placeholder). Everything shown is the server's read;
 * the server decides each step.
 */

const NO_EFFECT =
  'Nothing else changes: no finding, outcome, block, suspension, eligibility effect, payout hold or notification follows (the placeholder rule).';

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
      <section aria-labelledby="complaint-title" data-section="complaint">
        <h2 id="complaint-title">The complaint</h2>
        <dl>
          <dt>State</dt>
          <dd data-testid="complaint-status">{COMPLAINT_STATUS[complaint.status]}</dd>
          <dt>About</dt>
          <dd>{SUBJECT_KIND[complaint.subject_kind]}</dd>
          <dt>Category</dt>
          <dd>
            <code>{complaint.category_code}</code> (category list {complaint.policy_version})
          </dd>
          <dt>Opened</dt>
          <dd>{when(complaint.opened_at)}</dd>
          <dt>Last changed</dt>
          <dd>{when(complaint.updated_at)}</dd>
          <dt>Work order</dt>
          <dd>
            <code>{shortRef(complaint.work_order_id)}</code>
          </dd>
          <dt>Service request</dt>
          <dd>
            <code>{shortRef(complaint.service_request_id)}</code>
          </dd>
        </dl>
        <p className="hint">
          A complaint holds no text, severity or party: only what it is about and its category.
          Nothing follows from it on this screen (the placeholder rule).
        </p>
      </section>
      <section aria-labelledby="actions-title" data-section="actions">
        <h2 id="actions-title">Actions</h2>
        {notice === undefined ? null : <ClaimNotice refusal={notice} />}
        {step === undefined ? (
          <p data-testid="no-action">No action is open for a closed complaint.</p>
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
            send={() => complaintStep(deps, scope, complaint.complaint_id, step, complaint.version)}
            done={() => STEP_DONE[step]}
          />
        ) : null}
      </section>
    </>
  );
}

export function ComplaintWorkbench({ complaintId }: { readonly complaintId: string }) {
  const valid = isUuid(complaintId);
  const { state, refresh, busy, offline } = useComplaint(valid ? complaintId : undefined);
  const deps = useClaimDeps();
  const shell = useShell();
  const { reporter } = useServices();
  const [blocked, setBlocked] = useState<ClaimRefusal | undefined>(undefined);
  const [notice, setNotice] = useState<ClaimRefusal | undefined>(undefined);
  const [done, setDone] = useState<string | undefined>(undefined);

  useEffect(() => {
    reporter.report({ kind: 'funnel', name: 'case_opened', route: '/ops/complaints' });
  }, [reporter]);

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

  const context: ClaimContext | undefined =
    deps === undefined
      ? undefined
      : {
          deps,
          scope: complaintScope(complaintId),
          onDone: (message) => {
            setDone(message);
            refresh();
          },
          onRefetch: refresh,
          onBlock: setBlocked,
          onNotice: (refusal) => {
            if (refusal !== undefined) setDone(undefined);
            setNotice(refusal);
          },
        };
  // actions wait for a failed re-read, a lost connection and a read in flight
  const actionsOff = (state.phase === 'ready' && state.stale !== undefined) || offline;

  return (
    <>
      <h1>Complaint {shortRef(complaintId)}</h1>
      <NotForRealData />
      <p>
        <Link href="/ops/complaints">Back to the complaints</Link>
      </p>
      <p>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            shell.retryAccess?.();
            refresh();
          }}
        >
          Refresh
        </button>
      </p>
      {offline ? (
        <p className="notice" role="status" data-testid="offline">
          You are offline. Actions are switched off; the complaint is read again when you are back
          online.
        </p>
      ) : null}
      {done === undefined ? null : (
        <p role="status" data-testid="done">
          {done}
        </p>
      )}
      {!valid ? (
        <p role="status" data-testid="not-found">
          That is not a complaint identifier.
        </p>
      ) : null}
      {valid && state.phase === 'loading' ? <p role="status">Reading the complaint.</p> : null}
      {valid && state.phase === 'failed' ? <ClaimNotice refusal={state.refusal} /> : null}
      {state.phase === 'ready' && state.stale !== undefined ? (
        <ClaimNotice refusal={state.stale} />
      ) : null}
      {valid && state.phase === 'ready' && context !== undefined ? (
        <ShellContext.Provider value={{ ...shell, staleLists: actionsOff, readingAgain: busy }}>
          <ComplaintBody complaint={state.data} context={context} notice={notice} />
        </ShellContext.Provider>
      ) : null}
    </>
  );
}
