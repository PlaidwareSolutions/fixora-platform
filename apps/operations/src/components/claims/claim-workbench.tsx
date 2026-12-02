'use client';

import type { ClaimDetailResponse } from '@fixora/api-client';
import { StateView } from '@fixora/staff-shell';
import Link from 'next/link';
import { useEffect, useState } from 'react';

import { useServices } from '../../lib/app-context';
import { claimScope, isUuid } from '../../lib/claims/claim-api';
import { claimOffer, claimOfferFor, holdsPayout } from '../../lib/claims/offer';
import type { ClaimRefusal } from '../../lib/claims/refusals';
import { useClaim, useClaimDeps } from '../../lib/claims/use-claim-data';
import { ShellContext, useShell } from '../../lib/shell-context';
import { shortRef, when } from '../review/labels';
import { NotForRealData } from '../review/not-for-real-data';
import { ClaimActionForm, type ClaimContext } from './claim-forms';
import { ClaimNotice } from './claim-notice';
import { CLAIM_STATUS, EVIDENCE_KIND } from './labels';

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
      <p data-testid="payout-hold" data-holds="false">
        This claim is closed, so it no longer holds the payout of its work order. This screen shows
        no payout and moves no money.
      </p>
    );
  }
  return (
    <p className="notice" data-testid="payout-hold" data-holds="true">
      While this claim is open, the payout of its work order is held (the placeholder rule: any open
      claim holds the payout). This screen shows no payout and moves no money, and no remediation
      (rework, refund, credit or insurance) can be started from it.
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
      <section aria-labelledby="claim-title" data-section="claim">
        <h2 id="claim-title">The claim</h2>
        <dl>
          <dt>State</dt>
          <dd data-testid="claim-status">{CLAIM_STATUS[claim.status]}</dd>
          <dt>Opened</dt>
          <dd>{when(claim.opened_at)}</dd>
          <dt>Last changed</dt>
          <dd>{when(claim.updated_at)}</dd>
          <dt>Work order</dt>
          <dd>
            <code>{shortRef(claim.work_order_id)}</code>
          </dd>
          <dt>Service request</dt>
          <dd>
            <code>{shortRef(claim.service_request_id)}</code>
          </dd>
          <dt>Incident named</dt>
          <dd>
            {claim.incident_id === null ? 'None' : <code>{shortRef(claim.incident_id)}</code>}
          </dd>
          <dt>Outcome</dt>
          <dd data-testid="claim-outcome">
            {claim.outcome_code === null ? (
              'Not decided'
            ) : (
              <>
                <code>{claim.outcome_code}</code>
                {claim.outcome_policy_version === null
                  ? ''
                  : ` (outcome list ${claim.outcome_policy_version})`}
              </>
            )}
          </dd>
        </dl>
        <PayoutHold status={claim.status} />
      </section>
      <section aria-labelledby="evidence-title" data-section="evidence">
        <h2 id="evidence-title">Evidence references</h2>
        {evidence.length === 0 ? (
          <p data-testid="evidence-none">None recorded.</p>
        ) : (
          <ul>
            {evidence.map((e) => (
              <li key={e.evidence_id} data-evidence={e.evidence_id}>
                {EVIDENCE_KIND[e.kind]} <code>{shortRef(e.reference_id)}</code>, recorded{' '}
                {when(e.recorded_at)}
              </li>
            ))}
          </ul>
        )}
        <p className="hint">References only; the records stay with their owners.</p>
      </section>
      <section aria-labelledby="steps-title" data-section="steps">
        <h2 id="steps-title">Steps</h2>
        {steps.length === 0 ? (
          <p>No step after opening yet.</p>
        ) : (
          <ol>
            {steps.map((s) => (
              <li key={`${s.from}:${s.to}:${s.at}`}>
                {CLAIM_STATUS[s.from]} to {CLAIM_STATUS[s.to]}, {when(s.at)}
              </li>
            ))}
          </ol>
        )}
      </section>
      <section aria-labelledby="actions-title" data-section="actions">
        <h2 id="actions-title">Actions</h2>
        {notice === undefined ? null : <ClaimNotice refusal={notice} />}
        {allowed.length === 0 ? (
          <p data-testid="no-action">No action is open for a closed claim.</p>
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
    </>
  );
}

export function ClaimWorkbench({ claimId }: { readonly claimId: string }) {
  const valid = isUuid(claimId);
  const { state, refresh, busy, offline } = useClaim(valid ? claimId : undefined);
  const deps = useClaimDeps();
  const shell = useShell();
  const { reporter } = useServices();
  const [blocked, setBlocked] = useState<ClaimRefusal | undefined>(undefined);
  const [notice, setNotice] = useState<ClaimRefusal | undefined>(undefined);
  const [done, setDone] = useState<string | undefined>(undefined);

  useEffect(() => {
    reporter.report({ kind: 'funnel', name: 'case_opened', route: '/ops/claims' });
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
          scope: claimScope(claimId),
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
  // actions wait for a failed re-read, a lost connection and a read in flight (D-3)
  const actionsOff = (state.phase === 'ready' && state.stale !== undefined) || offline;

  return (
    <>
      <h1>Claim {shortRef(claimId)}</h1>
      <NotForRealData />
      <p>
        <Link href="/ops/claims">Back to the claims</Link>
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
          You are offline. Actions are switched off; the claim is read again when you are back
          online. What you typed is kept.
        </p>
      ) : null}
      {done === undefined ? null : (
        <p role="status" data-testid="done">
          {done}
        </p>
      )}
      {!valid ? (
        <p role="status" data-testid="not-found">
          That is not a claim identifier.
        </p>
      ) : null}
      {valid && state.phase === 'loading' ? <p role="status">Reading the claim.</p> : null}
      {valid && state.phase === 'failed' ? <ClaimNotice refusal={state.refusal} /> : null}
      {state.phase === 'ready' && state.stale !== undefined ? (
        <ClaimNotice refusal={state.stale} />
      ) : null}
      {valid && state.phase === 'ready' && context !== undefined ? (
        <ShellContext.Provider value={{ ...shell, staleLists: actionsOff, readingAgain: busy }}>
          <ClaimBody data={state.data} context={context} notice={notice} />
        </ShellContext.Provider>
      ) : null}
    </>
  );
}
