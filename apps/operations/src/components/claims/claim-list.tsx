'use client';

import { StateView } from '@fixora/staff-shell';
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
import { shortRef, when } from '../review/labels';
import { NotForRealData } from '../review/not-for-real-data';
import { ClaimCommand } from './claim-forms';
import { ClaimNotice } from './claim-notice';
import { CLAIM_STATUS } from './labels';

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
      aria-label="Open a claim by identifier"
      onSubmit={(event) => {
        event.preventDefault();
      }}
    >
      <label htmlFor="open-claim-id">Claim identifier</label>
      <input
        id="open-claim-id"
        value={value}
        autoComplete="off"
        spellCheck={false}
        aria-invalid={value !== '' && !valid}
        onChange={(event) => {
          setValue(event.target.value);
        }}
      />
      {valid ? (
        <Link href={`/ops/claims/${trimmed}`} data-testid="open-by-id">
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
  const [opened, setOpened] = useState<string | undefined>(undefined);
  const [workOrder, setWorkOrder] = useDraft(`${OPEN_SCOPE}:work-order`);
  const [incident, setIncident] = useDraft(`${OPEN_SCOPE}:incident`);
  const [notice, setNotice] = useState<ClaimRefusal | undefined>(undefined);
  const wo = workOrder.trim().toLowerCase();
  const inc = incident.trim().toLowerCase();
  if (deps === undefined) return null;
  return (
    <section aria-labelledby="open-claim-title" data-section="open-claim">
      <h2 id="open-claim-title">Open a claim</h2>
      {notice === undefined ? null : <ClaimNotice refusal={notice} />}
      {opened === undefined ? null : (
        <p data-testid="opened-claim">
          <Link href={`/ops/claims/${encodeURIComponent(opened)}`}>
            Open the new claim {shortRef(opened)}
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
        id="claim-open"
        reportAs="open_claim"
        title="Open a claim on a work order"
        statement="This opens a claim of damage, injury or defective work on the work order, optionally naming one of its incidents. No category, amount or text is taken. While the claim is open, the payout of the work order is held (the placeholder rule: any open claim holds the payout); no block, suspension or notification follows."
        valid={isUuid(wo) && (inc === '' || isUuid(inc))}
        send={() => openClaim(deps, wo, inc)}
        done={(data) => {
          setWorkOrder('');
          setIncident('');
          // a link, not a redirect: the person moves when they choose (no programmatic navigation)
          setOpened(data.claim_id);
          onOpened();
          return 'The claim is open.';
        }}
      >
        <label htmlFor="claim-work-order">Work order identifier</label>
        <input
          id="claim-work-order"
          value={workOrder}
          autoComplete="off"
          spellCheck={false}
          aria-invalid={workOrder !== '' && !isUuid(wo)}
          onChange={(event) => {
            setWorkOrder(event.target.value);
          }}
        />
        <label htmlFor="claim-incident">Incident identifier (optional, of that work order)</label>
        <input
          id="claim-incident"
          value={incident}
          autoComplete="off"
          spellCheck={false}
          aria-invalid={inc !== '' && !isUuid(inc)}
          onChange={(event) => {
            setIncident(event.target.value);
          }}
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
  const [blocked, setBlocked] = useState<ClaimRefusal | undefined>(undefined);

  useEffect(() => {
    reporter.report({ kind: 'funnel', name: 'queue_opened', route: '/ops/claims' });
  }, [reporter]);

  const listRefusal =
    state.phase === 'failed' ? state.refusal : state.phase === 'ready' ? state.stale : undefined;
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
      <h1>Claims</h1>
      <NotForRealData />
      <p>
        <button type="button" onClick={refresh} disabled={busy}>
          Refresh
        </button>
      </p>
      {offline ? (
        <p className="notice" role="status" data-testid="offline">
          You are offline. Actions are switched off; the list is read again when you are back
          online.
        </p>
      ) : null}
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
      {state.phase === 'loading' ? <p role="status">Reading the claims.</p> : null}
      {state.phase === 'failed' ? <ClaimNotice refusal={state.refusal} /> : null}
      {state.phase === 'ready' ? (
        <section aria-labelledby="claim-list-title" data-section="claim-list">
          {state.stale === undefined ? null : <ClaimNotice refusal={state.stale} />}
          <h2 id="claim-list-title">Claims {CLAIM_STATUS[status].toLowerCase()}</h2>
          {state.data.claims.length === 0 ? (
            <p data-testid="claim-list-empty">No claim is in this state.</p>
          ) : (
            <table>
              <caption>Oldest opened first</caption>
              <thead>
                <tr>
                  <th scope="col">Claim</th>
                  <th scope="col">Work order</th>
                  <th scope="col">State</th>
                  <th scope="col">Opened</th>
                  <th scope="col">Last changed</th>
                </tr>
              </thead>
              <tbody>
                {state.data.claims.map((c) => (
                  <tr key={c.claim_id}>
                    <th scope="row">
                      <Link
                        href={`/ops/claims/${c.claim_id}`}
                        aria-label={`Open claim ${shortRef(c.claim_id)}`}
                      >
                        {shortRef(c.claim_id)}
                      </Link>
                    </th>
                    <td>
                      <code>{shortRef(c.work_order_id)}</code>
                    </td>
                    <td>{CLAIM_STATUS[c.status]}</td>
                    <td>{when(c.opened_at)}</td>
                    <td>{when(c.updated_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {state.data.truncated ? (
            <p data-testid="claim-list-truncated">
              More claims are in this state than the 50 shown; the oldest are listed first.
            </p>
          ) : null}
        </section>
      ) : null}
      <p>
        The Operations queue of complaint and claim cases is where claims are worked from; each
        claim case links to its claim.
      </p>
      <OpenById />
      {holdsAny(shell.permissions ?? [], CLAIM_OPEN_PERMISSION) ? (
        // opening does not depend on the list, so only a lost connection switches it off (D-3)
        <ShellContext.Provider value={{ ...shell, staleLists: offline, readingAgain: false }}>
          <OpenClaimForm onBlock={setBlocked} onOpened={refresh} />
        </ShellContext.Provider>
      ) : null}
    </>
  );
}
