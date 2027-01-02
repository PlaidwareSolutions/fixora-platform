'use client';

import Link from 'next/link';
import { useEffect } from 'react';

import { CLAIM_READ_PERMISSION, holdsAny } from '../../lib/access';
import { useServices } from '../../lib/app-context';
import { isUuid } from '../../lib/claims/claim-api';
import { useIncident } from '../../lib/complaints/use-complaint-data';
import { useShell } from '../../lib/shell-context';
import { ClaimNotice } from '../claims/claim-notice';
import { incidentReason } from '../../lib/risk-lists';
import { shortRef } from '../review/labels';
import { Coded, Empty, Fact, Loading, When } from '../blocks';
import { OfflineNotice } from '../offline-notice';
import { PageHead, RefreshButton } from '../page-head';
import { useSecondFactor } from '../use-second-factor';

/**
 * One incident (FIX-OPSW-009 Part 2 D-13): the Trust & Risk record. An incident has one state and no
 * step, so nothing is offered; a claim may name it, from the claims page.
 */
export function IncidentView({ incidentId }: { readonly incidentId: string }) {
  const valid = isUuid(incidentId);
  const { state, refresh, busy, offline } = useIncident(valid ? incidentId : undefined);
  const code = useSecondFactor(refresh);
  const shell = useShell();
  const { reporter } = useServices();

  useEffect(() => {
    reporter.report({ kind: 'funnel', name: 'case_opened', route: '/ops/incidents' });
  }, [reporter]);

  const readRefusal =
    state.phase === 'failed' ? state.refusal : state.phase === 'ready' ? state.stale : undefined;
  const codeNeeded = code.needed(readRefusal);
  if (codeNeeded !== undefined) return codeNeeded;
  return (
    <>
      <PageHead
        title={`Incident ${shortRef(incidentId)}`}
        lead="A safety or loss event that happened during service on a work order."
        state={valid && state.phase === 'ready' ? 'Open' : undefined}
        back={{ href: '/ops/incidents', label: 'Back to the incidents' }}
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
        <OfflineNotice>The incident is read again when you are back online.</OfflineNotice>
      ) : null}
      {!valid ? (
        <Empty icon="search" testId="not-found" announced>
          That is not an incident reference.
        </Empty>
      ) : null}
      {valid && state.phase === 'loading' ? <Loading>Reading the incident.</Loading> : null}
      {valid && state.phase === 'failed' ? (
        <ClaimNotice refusal={state.refusal} reads="unsaid" />
      ) : null}
      {valid && state.phase === 'ready' ? (
        <section className="card" aria-labelledby="incident-title" data-section="incident">
          {state.stale === undefined ? null : <ClaimNotice refusal={state.stale} reads="unsaid" />}
          <h2 id="incident-title">The incident</h2>
          <dl className="facts">
            <Fact label="State" testId="incident-status">
              Open
            </Fact>
            <Fact label="Reason">
              <Coded code={state.data.reason_code} words={incidentReason(state.data.reason_code)} />
              <span className="row-note">reason list {state.data.policy_version}</span>
            </Fact>
            <Fact label="Occurred">
              <When iso={state.data.occurred_at} />
            </Fact>
            <Fact label="Opened">
              <When iso={state.data.opened_at} />
            </Fact>
            <Fact label="Work order">
              <code>{shortRef(state.data.work_order_id)}</code>
            </Fact>
            <Fact label="Service request">
              <code>{shortRef(state.data.service_request_id)}</code>
            </Fact>
          </dl>
          <details className="support">
            <summary>Details for support</summary>
            <dl className="facts">
              <Fact label="Work order reference">
                <code>{state.data.work_order_id}</code>
              </Fact>
            </dl>
          </details>
          <p className="hint" data-testid="no-action">
            An incident has no further step, and nothing follows from it on this screen.
            {holdsAny(shell.permissions ?? [], CLAIM_READ_PERMISSION) ? (
              <>
                {' '}
                A claim on its work order may name it:{' '}
                <Link className="in-text" href="/ops/claims">
                  the claims
                </Link>
                .
              </>
            ) : null}
          </p>
        </section>
      ) : null}
    </>
  );
}
