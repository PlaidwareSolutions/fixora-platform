'use client';

import { StateView } from '@fixora/staff-shell';
import Link from 'next/link';
import { useEffect, useState } from 'react';

import { INCIDENT_OPEN_PERMISSION, holdsAny } from '../../lib/access';
import { useServices } from '../../lib/app-context';
import { isUuid } from '../../lib/claims/claim-api';
import type { ClaimRefusal } from '../../lib/claims/refusals';
import { useClaimDeps } from '../../lib/claims/use-claim-data';
import { CODE_PATTERN } from '../../lib/complaints/complaint-api';
import { useIncidentList } from '../../lib/complaints/use-complaint-data';
import { INCIDENT_LIST_SCOPE, occurredAtOf, openIncident } from '../../lib/incidents/incident-api';
import { useDraft } from '../../lib/review/use-draft';
import { ShellContext, useShell } from '../../lib/shell-context';
import { ClaimCommand } from '../claims/claim-forms';
import { ClaimNotice } from '../claims/claim-notice';
import { INCIDENT_REPORTS } from '../complaints/labels';
import { WorkOrderField, workOrderOf } from '../complaints/work-order-field';
import { shortRef, when } from '../review/labels';
import { NotForRealData } from '../review/not-for-real-data';

/**
 * The incidents (FIX-OPSW-009 Part 2 D-13): the incidents of one work order, newest first (at most 50;
 * the server says when more exist), and the open form. An incident has one state and no step; a claim
 * may name it (the claims page). Nothing follows from an incident (OD-W5-14).
 */

function OpenIncidentForm({
  onBlock,
  onOpened,
}: {
  readonly onBlock: (refusal: ClaimRefusal) => void;
  readonly onOpened: (workOrderId: string) => void;
}) {
  const deps = useClaimDeps();
  const [opened, setOpened] = useState<string | undefined>(undefined);
  const [workOrder, setWorkOrder] = useDraft(`${INCIDENT_LIST_SCOPE}:open-work-order`);
  const [reason, setReason] = useDraft(`${INCIDENT_LIST_SCOPE}:open-reason`);
  const [occurred, setOccurred] = useDraft(`${INCIDENT_LIST_SCOPE}:open-occurred`);
  const [notice, setNotice] = useState<ClaimRefusal | undefined>(undefined);
  const wo = workOrder.trim().toLowerCase();
  const code = reason.trim();
  const at = occurredAtOf(occurred);
  if (deps === undefined) return null;
  return (
    <section aria-labelledby="open-incident-title" data-section="open-incident">
      <h2 id="open-incident-title">Open an incident</h2>
      {notice === undefined ? null : <ClaimNotice refusal={notice} />}
      {opened === undefined ? null : (
        <p data-testid="opened-incident">
          <Link href={`/ops/incidents/${encodeURIComponent(opened)}`}>
            Open the new incident {shortRef(opened)}
          </Link>
        </p>
      )}
      <ClaimCommand
        context={{
          onDone: () => undefined,
          onRefetch: () => undefined,
          onBlock,
          onNotice: setNotice,
        }}
        reports={INCIDENT_REPORTS}
        id="incident-open"
        reportAs="open_incident"
        title="Open an incident on a work order"
        statement="This records that a safety or loss event happened during service on the work order, with the reason code you typed, which must be on the approved list of incident reasons in force, and the time it occurred (your browser's time zone). No text is taken. No block, suspension, payout hold, consequence or notification follows."
        valid={isUuid(wo) && CODE_PATTERN.test(code) && at !== undefined}
        send={() =>
          at === undefined
            ? Promise.resolve({
                ok: false as const,
                refusal: { id: 'invalid' as const, effect: 'keep' as const, reference: '' },
              })
            : openIncident(deps, wo, code, at)
        }
        done={(data) => {
          setWorkOrder('');
          setReason('');
          setOccurred('');
          // a link, not a redirect: the person moves when they choose (no programmatic navigation)
          setOpened(data.incident_id);
          onOpened(data.work_order_id);
          return 'The incident is open.';
        }}
      >
        <label htmlFor="incident-work-order">Work order identifier</label>
        <input
          id="incident-work-order"
          value={workOrder}
          autoComplete="off"
          spellCheck={false}
          aria-invalid={workOrder !== '' && !isUuid(wo)}
          onChange={(event) => {
            setWorkOrder(event.target.value);
          }}
        />
        <label htmlFor="incident-reason">Reason code (from the approved list)</label>
        <input
          id="incident-reason"
          value={reason}
          autoComplete="off"
          spellCheck={false}
          aria-invalid={reason !== '' && !CODE_PATTERN.test(code)}
          aria-describedby="incident-reason-hint"
          onChange={(event) => {
            setReason(event.target.value);
          }}
        />
        <p id="incident-reason-hint" className="hint">
          Upper-case letters, digits and underscores. This screen has no read of the approved list,
          so none is shown.
        </p>
        <label htmlFor="incident-occurred">When it occurred</label>
        <input
          id="incident-occurred"
          type="datetime-local"
          value={occurred}
          aria-invalid={occurred !== '' && at === undefined}
          onChange={(event) => {
            setOccurred(event.target.value);
          }}
        />
      </ClaimCommand>
    </section>
  );
}

export function IncidentList() {
  const [lookup, setLookup] = useDraft(`${INCIDENT_LIST_SCOPE}:work-order`);
  const workOrderId = workOrderOf(lookup);
  const { state, refresh, busy, offline } = useIncidentList(workOrderId);
  const shell = useShell();
  const { reporter } = useServices();
  const [blocked, setBlocked] = useState<ClaimRefusal | undefined>(undefined);

  useEffect(() => {
    reporter.report({ kind: 'funnel', name: 'queue_opened', route: '/ops/incidents' });
  }, [reporter]);

  const shown = workOrderId !== undefined;
  const listRefusal = !shown
    ? undefined
    : state.phase === 'failed'
      ? state.refusal
      : state.phase === 'ready'
        ? state.stale
        : undefined;
  const secondFactor =
    blocked ?? (listRefusal?.effect === 'second_factor' ? listRefusal : undefined);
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
  return (
    <>
      <h1>Incidents</h1>
      <NotForRealData />
      {offline ? (
        <p className="notice" role="status" data-testid="offline">
          You are offline. Actions are switched off; the list is read again when you are back
          online.
        </p>
      ) : null}
      <p>Incidents are listed by work order: type a work order identifier to see its incidents.</p>
      <WorkOrderField
        id="incident-lookup"
        label="Work order identifier"
        value={lookup}
        onChange={setLookup}
      />
      {shown ? (
        <p>
          <button type="button" onClick={refresh} disabled={busy}>
            Refresh
          </button>
        </p>
      ) : null}
      {shown && state.phase === 'loading' ? <p role="status">Reading the incidents.</p> : null}
      {shown && state.phase === 'failed' ? <ClaimNotice refusal={state.refusal} /> : null}
      {shown && state.phase === 'ready' ? (
        <section aria-labelledby="incident-list-title" data-section="incident-list">
          {state.stale === undefined ? null : <ClaimNotice refusal={state.stale} />}
          <h2 id="incident-list-title">Incidents of work order {shortRef(workOrderId)}</h2>
          {state.data.incidents.length === 0 ? (
            <p data-testid="incident-list-empty">No incident is recorded on this work order.</p>
          ) : (
            <table>
              <caption>Newest opened first</caption>
              <thead>
                <tr>
                  <th scope="col">Incident</th>
                  <th scope="col">Reason</th>
                  <th scope="col">Occurred</th>
                  <th scope="col">Opened</th>
                </tr>
              </thead>
              <tbody>
                {state.data.incidents.map((i) => (
                  <tr key={i.incident_id}>
                    <th scope="row">
                      <Link
                        href={`/ops/incidents/${i.incident_id}`}
                        aria-label={`Open incident ${shortRef(i.incident_id)}`}
                      >
                        {shortRef(i.incident_id)}
                      </Link>
                    </th>
                    <td>
                      <code>{i.reason_code}</code>
                    </td>
                    <td>{when(i.occurred_at)}</td>
                    <td>{when(i.opened_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {state.data.truncated ? (
            <p data-testid="incident-list-truncated">
              This work order has more incidents than the 50 shown; the newest are listed first.
            </p>
          ) : null}
        </section>
      ) : null}
      {holdsAny(shell.permissions ?? [], INCIDENT_OPEN_PERMISSION) ? (
        // opening does not depend on the list, so only a lost connection switches it off
        <ShellContext.Provider value={{ ...shell, staleLists: offline, readingAgain: false }}>
          <OpenIncidentForm
            onBlock={setBlocked}
            onOpened={(opened) => {
              if (opened === workOrderId) refresh();
              else setLookup(opened);
            }}
          />
        </ShellContext.Provider>
      ) : null}
    </>
  );
}
