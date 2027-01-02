'use client';

import type { ClaimDetailResponse } from '@fixora/api-client';
import { useEffect, useState } from 'react';

import { useServices } from '../../lib/app-context';
import { claimScope, isUuid } from '../../lib/claims/claim-api';
import { claimOffer, claimOfferFor, holdsPayout } from '../../lib/claims/offer';
import type { ClaimRefusal } from '../../lib/claims/refusals';
import { useClaim, useClaimDeps } from '../../lib/claims/use-claim-data';
import { ShellContext, useShell } from '../../lib/shell-context';
import { shortRef } from '../review/labels';
import { ClaimActionForm, type ClaimContext } from './claim-forms';
import { ClaimNotice } from './claim-notice';
import { CLAIM_STATUS, EVIDENCE_KIND } from './labels';
import { Coded, DoneHere, type DoneMessage, Empty, Fact, Loading, When } from '../blocks';
import { OfflineNotice } from '../offline-notice';
import { PageHead, RefreshButton } from '../page-head';
import { useSecondFactor } from '../use-second-factor';

/**
 * One claim's workbench (FIX-OPSW-009 D-3 to D-10): the Trust & Risk record, its evidence references
 * and steps, the payout-hold statement and the commands the state allows. Everything shown is the
 * server's read; the offers are a presentation of the claim chain and the server decides each
 * command. No money, payout or remediation control exists here (D-6).
 */

export function PayoutHold({
  status,
}: {
  readonly status: ClaimDetailResponse['claim']['status'];
}) {
  if (!holdsPayout(status)) {
    return (
      <p className="help" data-testid="payout-hold" data-holds="false">
        This claim is closed, so it no longer holds the payout of its work order. This screen shows
        no payout and moves no money.
      </p>
    );
  }
  return (
    <p className="notice" data-testid="payout-hold" data-holds="true">
      While this claim is open, a payout of its work order that was not sent yet waits. Any open
      claim holds it back. This screen shows no payout and moves no money, and no rework, refund,
      credit or insurance can be started from it. <small>(Placeholder)</small>
    </p>
  );
}

export function ClaimBody({
  data,
  context,
  notice,
}: {
  readonly data: ClaimDetailResponse;
  readonly context: ClaimContext;
  readonly notice: ClaimRefusal | undefined;
}) {
  const { claim, evidence, steps } = data;
  const { permissions = [] } = useShell();
  const allowed = claimOffer(claim.status);
  const offers = claimOfferFor(claim.status, permissions);
  return (
    <>
      <div className="bench">
        <div className="bench-facts">
          <section className="card" aria-labelledby="claim-title" data-section="claim">
            <h2 id="claim-title">The claim</h2>
            <dl className="facts">
              <Fact label="State" testId="claim-status">
                {CLAIM_STATUS[claim.status]}
              </Fact>
              <Fact label="Opened">
                <When iso={claim.opened_at} />
              </Fact>
              <Fact label="Last changed">
                <When iso={claim.updated_at} />
              </Fact>
              <Fact label="Work order">
                <code>{shortRef(claim.work_order_id)}</code>
              </Fact>
              <Fact label="Service request">
                <code>{shortRef(claim.service_request_id)}</code>
              </Fact>
              <Fact label="Incident named">
                {claim.incident_id === null ? 'None' : <code>{shortRef(claim.incident_id)}</code>}
              </Fact>
              <Fact label="Outcome" testId="claim-outcome">
                {claim.outcome_code === null ? (
                  'Not decided'
                ) : (
                  <>
                    <Coded code={claim.outcome_code} />
                    {claim.outcome_policy_version === null
                      ? ''
                      : ` (outcome list ${claim.outcome_policy_version})`}
                  </>
                )}
              </Fact>
            </dl>
            <details className="support">
              <summary>Details for support</summary>
              <dl className="facts">
                <Fact label="Work order reference">
                  <code>{claim.work_order_id}</code>
                </Fact>
              </dl>
            </details>
          </section>
        </div>
        <div className="bench-main">
          <PayoutHold status={claim.status} />
          <section className="card" aria-labelledby="evidence-title" data-section="evidence">
            <h2 id="evidence-title">Evidence references</h2>
            {evidence.length === 0 ? (
              <p className="nothing-yet" data-testid="evidence-none">
                None recorded.
              </p>
            ) : (
              <ul className="plain-rows">
                {evidence.map((e) => (
                  <li key={e.evidence_id} data-evidence={e.evidence_id}>
                    {EVIDENCE_KIND[e.kind]} <code>{shortRef(e.reference_id)}</code>, recorded{' '}
                    <When iso={e.recorded_at} />
                  </li>
                ))}
              </ul>
            )}
            <p className="hint">Only the references are kept here, not the records themselves.</p>
          </section>
          <section className="card" aria-labelledby="steps-title" data-section="steps">
            <h2 id="steps-title">Steps</h2>
            {steps.length === 0 ? (
              <p className="nothing-yet">Nothing has changed since the claim was opened.</p>
            ) : (
              <ol className="timeline">
                {steps.map((s) => (
                  <li key={`${s.from}:${s.to}:${s.at}`}>
                    <strong>
                      {CLAIM_STATUS[s.from]} to {CLAIM_STATUS[s.to]}
                    </strong>
                    ,{' '}
                    <span className="row-note">
                      <When iso={s.at} />
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </section>
          <section className="card deeds" aria-labelledby="actions-title" data-section="actions">
            <h2 id="actions-title">Actions</h2>
            {notice === undefined ? null : <ClaimNotice refusal={notice} />}
            {allowed.length === 0 ? (
              <p className="nothing-yet" data-testid="no-action">
                No action is open for a closed claim.
              </p>
            ) : null}
            {allowed.length > 0 && offers.length < allowed.length ? (
              <p className="hint" data-testid="not-your-action">
                {offers.length === 0
                  ? 'Your account cannot act on a claim in this state.'
                  : 'Some actions for this state are not shown: your account cannot use them.'}
              </p>
            ) : null}
            {offers.map((action) => (
              <ClaimActionForm
                key={`${action}:${String(claim.version)}`}
                context={context}
                action={action}
                claimId={claim.claim_id}
                version={claim.version}
              />
            ))}
          </section>
        </div>
      </div>
    </>
  );
}

export function ClaimWorkbench({ claimId }: { readonly claimId: string }) {
  const valid = isUuid(claimId);
  const { state, refresh, busy, offline } = useClaim(valid ? claimId : undefined);
  const deps = useClaimDeps();
  const shell = useShell();
  const { reporter } = useServices();
  const [notice, setNotice] = useState<ClaimRefusal | undefined>(undefined);
  const [done, setDone] = useState<DoneMessage | undefined>(undefined);
  const code = useSecondFactor(refresh, setNotice);

  useEffect(() => {
    reporter.report({ kind: 'funnel', name: 'case_opened', route: '/ops/claims' });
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
          scope: claimScope(claimId),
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
  // actions wait for a failed re-read, a lost connection and a read in flight (D-3)
  const actionsOff = (state.phase === 'ready' && state.stale !== undefined) || offline;

  return (
    <>
      <PageHead
        title={`Claim ${shortRef(claimId)}`}
        lead="What the claim is about, its evidence and what was decided."
        state={state.phase === 'ready' ? CLAIM_STATUS[state.data.claim.status] : undefined}
        back={{ href: '/ops/claims', label: 'Back to the claims' }}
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
          Actions are switched off; the claim is read again when you are back online. What you typed
          is kept.
        </OfflineNotice>
      ) : null}
      {done === undefined ? null : <DoneHere message={done} settled={!busy} />}
      {!valid ? (
        <Empty icon="search" testId="not-found" announced>
          That is not a claim reference.
        </Empty>
      ) : null}
      {valid && state.phase === 'loading' ? <Loading>Reading the claim.</Loading> : null}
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
          <ClaimBody data={state.data} context={context} notice={notice} />
        </ShellContext.Provider>
      ) : null}
    </>
  );
}
