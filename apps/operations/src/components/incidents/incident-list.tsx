'use client';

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
import { readableCode } from '../../lib/words';
import { useDraft } from '../../lib/review/use-draft';
import { ShellContext, useShell } from '../../lib/shell-context';
import { ClaimCommand } from '../claims/claim-forms';
import { ClaimNotice } from '../claims/claim-notice';
import { INCIDENT_REPORTS } from '../complaints/labels';
import { WorkOrderField, workOrderOf } from '../complaints/work-order-field';
import { shortRef } from '../review/labels';
import { CheckedField, NOT_AN_IDENTIFIER } from '../checked-field';
import { Cell, Empty, Loading, Records, RowHead, SecondFactorNeeded, When } from '../blocks';
import { OfflineNotice } from '../offline-notice';
import { PageHead, RefreshButton } from '../page-head';

/**
 * The incidents (FIX-OPSW-009 Part 2 D-13): the incidents of one work order, newest first (at most 50;
 * the server says when more exist), and the open form. An incident has one state and no step; a claim
 * may name it (the claims page). Recording one opens a staff case (G-OPS-004-9); nobody is paged
 * (G-OPS-004-10) and nothing else follows (OD-W5-14).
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
    <section
      className="card single"
      aria-labelledby="open-incident-title"
      data-section="open-incident"
    >
      <h2 id="open-incident-title">Open an incident</h2>
      {notice === undefined ? null : <ClaimNotice refusal={notice} />}
      {opened === undefined ? null : (
        <p className="way-on" data-testid="opened-incident">
          <Link href={`/ops/incidents/${encodeURIComponent(opened)}`}>
            Open the new incident {shortRef(opened)}
          </Link>{' '}
          No message was sent to anyone, so tell the person who must act.
        </p>
      )}
      <ClaimCommand
        context={{
          onDone: () => undefined,
          onRefetch: () => {
            onOpened(wo);
          },
          onBlock,
          onNotice: setNotice,
        }}
        reports={INCIDENT_REPORTS}
        id="incident-open"
        readBack
        reportAs="open_incident"
        title="Open an incident on a work order"
        statement="This records that a safety or loss event happened during service on the work order, with the reason code you typed, which must be on the approved list of incident reasons in force, and the time it occurred (your browser's time zone). No text is taken. A case opens in the Safety queue. No block, suspension, payout hold or consequence follows, and no message is sent to anyone, so tell the person who must act."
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
        <CheckedField
          id="incident-work-order"
          label="Work order reference"
          value={workOrder}
          invalid={workOrder !== '' && !isUuid(wo)}
          error={NOT_AN_IDENTIFIER}
          onChange={setWorkOrder}
        />
        <div className="field">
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
            Capital letters, digits and underscores, as on the approved list. The list cannot be
            shown here yet.
          </p>
        </div>
        <CheckedField
          id="incident-occurred"
          label="When it occurred"
          type="datetime-local"
          value={occurred}
          invalid={occurred !== '' && at === undefined}
          error="Enter a full date and time."
          onChange={setOccurred}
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
    return <SecondFactorNeeded reference={secondFactor.reference} />;
  }
  return (
    <>
      <PageHead title="Incidents" lead="Safety and loss events that happened during service.">
        {shown ? <RefreshButton busy={busy} onRefresh={refresh} /> : null}
      </PageHead>
      {offline ? (
        <OfflineNotice>
          Actions are switched off; the list is read again when you are back online.
        </OfflineNotice>
      ) : null}
      <p className="notice" data-testid="cannot-list">
        This page cannot list incidents that need attention. Look them up by work order. Recording
        one here opens a case in the Safety queue. No message is sent to anyone, so tell the person
        who must act.
      </p>
      <WorkOrderField
        id="incident-lookup"
        label="Work order reference"
        value={lookup}
        onChange={setLookup}
      />
      {shown ? null : (
        <Empty icon="siren">Paste a work order reference to see its incidents.</Empty>
      )}
      {shown && state.phase === 'loading' ? <Loading>Reading the incidents.</Loading> : null}
      {shown && state.phase === 'failed' ? <ClaimNotice refusal={state.refusal} /> : null}
      {shown && state.phase === 'ready' ? (
        <section aria-labelledby="incident-list-title" data-section="incident-list">
          {state.stale === undefined ? null : <ClaimNotice refusal={state.stale} />}
          <h2 id="incident-list-title">Incidents of work order {shortRef(workOrderId)}</h2>
          {state.data.incidents.length === 0 ? (
            <Empty icon="siren" testId="incident-list-empty">
              No incident is recorded on this work order.
            </Empty>
          ) : (
            <Records
              label="Incidents of the work order"
              caption="Newest opened first"
              columns={['Incident', 'Reason', 'Occurred', 'Opened']}
            >
              {state.data.incidents.map((i) => (
                <tr role="row" key={i.incident_id}>
                  <RowHead>
                    <Link
                      href={`/ops/incidents/${i.incident_id}`}
                      aria-label={`Open incident ${shortRef(i.incident_id)}`}
                    >
                      Incident {shortRef(i.incident_id)}
                    </Link>
                  </RowHead>
                  <Cell label="Reason">{readableCode(i.reason_code)}</Cell>
                  <Cell label="Occurred">
                    <When iso={i.occurred_at} />
                  </Cell>
                  <Cell label="Opened">
                    <When iso={i.opened_at} />
                  </Cell>
                </tr>
              ))}
            </Records>
          )}
          {state.data.truncated ? (
            <p className="help" data-testid="incident-list-truncated">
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
