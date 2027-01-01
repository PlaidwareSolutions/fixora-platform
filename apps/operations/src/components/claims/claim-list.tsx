'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';

import { CLAIM_OPEN_PERMISSION, holdsAny } from '../../lib/access';
import { useServices } from '../../lib/app-context';
import {
  CLAIM_STATUSES,
  type ClaimStatus,
  OPEN_SCOPE,
  isClaimStatus,
  isUuid,
  openClaim,
} from '../../lib/claims/claim-api';
import type { ClaimRefusal } from '../../lib/claims/refusals';
import { useClaimDeps, useClaimList } from '../../lib/claims/use-claim-data';
import { useDraft } from '../../lib/review/use-draft';
import { ShellContext, useShell } from '../../lib/shell-context';
import { shortRef } from '../review/labels';
import {
  CheckedField,
  NOT_AN_IDENTIFIER,
  OPENS_BELOW,
  WHERE_A_WORK_ORDER_IS,
} from '../checked-field';
import { OpenedRecord, type OpenedNow, openedNow } from './opened-record';
import { ClaimCommand } from './claim-forms';
import { ClaimNotice } from './claim-notice';
import { CLAIM_STATUS } from './labels';
import { Cell, Empty, Loading, Records, RowHead, When } from '../blocks';
import { OfflineNotice } from '../offline-notice';
import { PageHead, RefreshButton } from '../page-head';
import { useSecondFactor } from '../use-second-factor';

/**
 * The claims (FIX-OPSW-009 D-1, D-3): the claims in one state, oldest opened first, as Trust & Risk
 * lists them (at most 50; the server says when more exist). It decides nothing: no priority and no
 * age band (OD-W8-05 B). The Operations queue of complaint and claim cases stays the place staff work
 * from; a claim's case links here. A claim is also opened here, on a work order.
 */

function OpenById() {
  const [value, setValue] = useState('');
  const trimmed = value.trim().toLowerCase();
  const valid = isUuid(trimmed);
  return (
    <form
      className="card"
      aria-label="Open a claim by reference"
      onSubmit={(event) => {
        event.preventDefault();
      }}
    >
      <h2>Open by reference</h2>
      <CheckedField
        id="open-claim-id"
        label="Claim reference"
        value={value}
        invalid={value !== '' && !valid}
        error={NOT_AN_IDENTIFIER}
        hint={OPENS_BELOW}
        onChange={setValue}
      />
      {valid ? (
        <Link href={`/ops/claims/${trimmed}`} className="button secondary" data-testid="open-by-id">
          Open claim {shortRef(trimmed)}
        </Link>
      ) : null}
    </form>
  );
}

function OpenClaimForm({
  onBlock,
  onOpened,
}: {
  readonly onBlock: (refusal: ClaimRefusal) => void;
  readonly onOpened: () => void;
}) {
  const deps = useClaimDeps();
  const [opened, setOpened] = useState<OpenedNow | undefined>(undefined);
  const [workOrder, setWorkOrder] = useDraft(`${OPEN_SCOPE}:work-order`);
  const [incident, setIncident] = useDraft(`${OPEN_SCOPE}:incident`);
  const [notice, setNotice] = useState<ClaimRefusal | undefined>(undefined);
  const wo = workOrder.trim().toLowerCase();
  const inc = incident.trim().toLowerCase();
  if (deps === undefined) return null;
  return (
    <section className="card single" aria-labelledby="open-claim-title" data-section="open-claim">
      <h2 id="open-claim-title">Open a claim</h2>
      {notice === undefined ? null : <ClaimNotice refusal={notice} reads="unsaid" />}
      {opened === undefined ? null : (
        <OpenedRecord noun="claim" path="/ops/claims" opened={opened} />
      )}
      <ClaimCommand
        context={{
          onDone: () => undefined,
          onRefetch: onOpened,
          onBlock,
          onNotice: setNotice,
        }}
        id="claim-open"
        readBack
        reportAs="open_claim"
        title="Open a claim on a work order"
        statement="This opens a claim of damage, injury or defective work on the work order, optionally naming one of its incidents. No category, amount or text is taken. While the claim is open, a payout of the work order that was not sent yet waits: any open claim holds it back. No block, suspension or notification follows. (Placeholder)"
        valid={isUuid(wo) && (inc === '' || isUuid(inc))}
        send={() => openClaim(deps, wo, inc)}
        done={(answer) => {
          const next = openedNow(answer.record.claim_id, answer, CLAIM_STATUS, ['CLOSED']);
          // closed since: what was typed stays, so confirming again opens a new one
          if (next.earlier?.ended !== true) {
            setWorkOrder('');
            setIncident('');
          }
          // a link, not a redirect: the person moves when they choose (no programmatic navigation)
          setOpened(next);
          onOpened();
          return 'The claim is open.';
        }}
      >
        <CheckedField
          id="claim-work-order"
          label="Work order reference"
          value={workOrder}
          invalid={workOrder !== '' && !isUuid(wo)}
          error={NOT_AN_IDENTIFIER}
          hint={WHERE_A_WORK_ORDER_IS}
          onChange={setWorkOrder}
        />
        <CheckedField
          id="claim-incident"
          label="Incident reference (optional, of that work order)"
          value={incident}
          invalid={inc !== '' && !isUuid(inc)}
          error={NOT_AN_IDENTIFIER}
          onChange={setIncident}
        />
      </ClaimCommand>
    </section>
  );
}

export function ClaimList() {
  const [status, setStatus] = useState<ClaimStatus>('OPEN');
  const { state, refresh, busy, offline } = useClaimList(status);
  const shell = useShell();
  const { reporter } = useServices();
  const code = useSecondFactor(refresh);

  useEffect(() => {
    reporter.report({ kind: 'funnel', name: 'queue_opened', route: '/ops/claims' });
  }, [reporter]);

  const listRefusal =
    state.phase === 'failed' ? state.refusal : state.phase === 'ready' ? state.stale : undefined;
  const codeNeeded = code.needed(listRefusal);
  if (codeNeeded !== undefined) return codeNeeded;
  return (
    <>
      <PageHead
        title="Claims"
        lead="Claims of damage, injury or defective work, in one state at a time."
      >
        <RefreshButton busy={busy} onRefresh={refresh} />
      </PageHead>
      {offline ? (
        <OfflineNotice>
          Actions are switched off; the list is read again when you are back online.
        </OfflineNotice>
      ) : null}
      <div className="field pick">
        <label htmlFor="claim-status">Show claims that are</label>
        <select
          id="claim-status"
          value={status}
          onChange={(event) => {
            const next = event.target.value;
            if (isClaimStatus(next)) setStatus(next);
          }}
        >
          {CLAIM_STATUSES.map((value) => (
            <option key={value} value={value}>
              {CLAIM_STATUS[value]}
            </option>
          ))}
        </select>
      </div>
      {state.phase === 'loading' ? <Loading>Reading the claims.</Loading> : null}
      {state.phase === 'failed' ? <ClaimNotice refusal={state.refusal} reads="unsaid" /> : null}
      {state.phase === 'ready' ? (
        <section aria-labelledby="claim-list-title" data-section="claim-list">
          {state.stale === undefined ? null : <ClaimNotice refusal={state.stale} reads="unsaid" />}
          <h2 id="claim-list-title">Claims {CLAIM_STATUS[status].toLowerCase()}</h2>
          {state.data.claims.length === 0 ? (
            <Empty icon="shield" testId="claim-list-empty">
              No claim is in this state.
            </Empty>
          ) : (
            <Records
              label="Claims in this state"
              caption="Oldest opened first"
              columns={['Claim', 'Work order', 'State', 'Opened', 'Last changed']}
            >
              {state.data.claims.map((c) => (
                <tr role="row" key={c.claim_id}>
                  <RowHead>
                    <Link
                      href={`/ops/claims/${c.claim_id}`}
                      aria-label={`Open claim ${shortRef(c.claim_id)}`}
                    >
                      Claim {shortRef(c.claim_id)}
                    </Link>
                  </RowHead>
                  <Cell label="Work order">
                    <code>{shortRef(c.work_order_id)}</code>
                  </Cell>
                  <Cell label="State">
                    <span className="chip">{CLAIM_STATUS[c.status]}</span>
                  </Cell>
                  <Cell label="Opened">
                    <When iso={c.opened_at} />
                  </Cell>
                  <Cell label="Last changed">
                    <When iso={c.updated_at} />
                  </Cell>
                </tr>
              ))}
            </Records>
          )}
          {state.data.truncated ? (
            <p className="help" data-testid="claim-list-truncated">
              More claims are in this state than the 50 shown; the oldest are listed first.
            </p>
          ) : null}
        </section>
      ) : null}
      <p className="help">
        Claims are worked from the Complaints and claims queue on the Operations home; each case
        there links to its claim.
      </p>
      <div className="desk">
        <OpenById />
        {holdsAny(shell.permissions ?? [], CLAIM_OPEN_PERMISSION) ? (
          // opening does not depend on the list, so only a lost connection switches it off (D-3)
          <ShellContext.Provider value={{ ...shell, staleLists: offline, readingAgain: false }}>
            <OpenClaimForm onBlock={code.onBlock} onOpened={refresh} />
          </ShellContext.Provider>
        ) : null}
      </div>
    </>
  );
}
