'use client';

import { StateView } from '@fixora/staff-shell';
import Link from 'next/link';
import { useEffect } from 'react';

import { CLAIM_READ_PERMISSION, holdsAny } from '../../lib/access';
import { useServices } from '../../lib/app-context';
import { isUuid } from '../../lib/claims/claim-api';
import { useIncident } from '../../lib/complaints/use-complaint-data';
import { useShell } from '../../lib/shell-context';
import { ClaimNotice } from '../claims/claim-notice';
import { shortRef, when } from '../review/labels';
import { NotForRealData } from '../review/not-for-real-data';

/**
 * One incident (FIX-OPSW-009 Part 2 D-13): the Trust & Risk record. An incident has one state and no
 * step, so nothing is offered; a claim may name it, from the claims page.
 */
export function IncidentView({ incidentId }: { readonly incidentId: string }) {
  const valid = isUuid(incidentId);
  const { state, refresh, busy, offline } = useIncident(valid ? incidentId : undefined);
  const shell = useShell();
  const { reporter } = useServices();

  useEffect(() => {
    reporter.report({ kind: 'funnel', name: 'case_opened', route: '/ops/incidents' });
  }, [reporter]);

  const readRefusal =
    state.phase === 'failed' ? state.refusal : state.phase === 'ready' ? state.stale : undefined;
  if (readRefusal?.effect === 'second_factor') {
    return (
      <>
        <StateView state="second_factor_required" reference={readRefusal.reference} />
        {shell.retryAccess === undefined ? null : (
          <button type="button" onClick={shell.retryAccess}>
            Enter the code
          </button>
        )}
      </>
    );
  }
  return (
    <>
      <h1>Incident {shortRef(incidentId)}</h1>
      <NotForRealData />
      <p>
        <Link href="/ops/incidents">Back to the incidents</Link>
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
          You are offline; the incident is read again when you are back online.
        </p>
      ) : null}
      {!valid ? (
        <p role="status" data-testid="not-found">
          That is not an incident identifier.
        </p>
      ) : null}
      {valid && state.phase === 'loading' ? <p role="status">Reading the incident.</p> : null}
      {valid && state.phase === 'failed' ? <ClaimNotice refusal={state.refusal} /> : null}
      {valid && state.phase === 'ready' ? (
        <section aria-labelledby="incident-title" data-section="incident">
          {state.stale === undefined ? null : <ClaimNotice refusal={state.stale} />}
          <h2 id="incident-title">The incident</h2>
          <dl>
            <dt>State</dt>
            <dd data-testid="incident-status">Open</dd>
            <dt>Reason</dt>
            <dd>
              <code>{state.data.reason_code}</code> (reason list {state.data.policy_version})
            </dd>
            <dt>Occurred</dt>
            <dd>{when(state.data.occurred_at)}</dd>
            <dt>Opened</dt>
            <dd>{when(state.data.opened_at)}</dd>
            <dt>Work order</dt>
            <dd>
              <code>{shortRef(state.data.work_order_id)}</code>
            </dd>
            <dt>Service request</dt>
            <dd>
              <code>{shortRef(state.data.service_request_id)}</code>
            </dd>
          </dl>
          <p className="hint" data-testid="no-action">
            An incident has no further step, and nothing follows from it on this screen.
            {holdsAny(shell.permissions ?? [], CLAIM_READ_PERMISSION) ? (
              <>
                {' '}
                A claim on its work order may name it: <Link href="/ops/claims">the claims</Link>.
              </>
            ) : null}
          </p>
        </section>
      ) : null}
    </>
  );
}
