'use client';

import { StateView } from '@fixora/staff-shell';
import Link from 'next/link';
import { useEffect } from 'react';

import { useServices } from '../../lib/app-context';
import { type DispatchException, useExceptions } from '../../lib/dispatch/use-dispatch-data';
import { useShell } from '../../lib/shell-context';
import { shortRef, when } from '../review/labels';
import { OfflineNotice } from '../offline-notice';
import { NotForRealData } from '../review/not-for-real-data';
import { DispatchNotice } from './dispatch-notice';
import { requestStateLabel } from './labels';

/**
 * The open dispatch exceptions (FIX-OPSW-006 D-1, D-3): the requests automation could not place, oldest
 * state change first, as the server's read returns them (at most 50, no paging: G-OPSW-006-2). It
 * decides nothing: no "overdue", no priority, no age band (the server returns the time; no threshold
 * is invented).
 */

function Row({ entry }: { readonly entry: DispatchException }) {
  return (
    <tr>
      <th scope="row">
        <Link
          href={`/ops/dispatch/${entry.service_request_id}`}
          aria-label={`Open request ${shortRef(entry.service_request_id)}`}
        >
          {shortRef(entry.service_request_id)}
        </Link>
      </th>
      <td>{requestStateLabel(entry.state)}</td>
      <td>{when(entry.state_changed_at)}</td>
      <td>
        <code>{entry.trade_code}</code>
      </td>
      <td>{entry.postal_code ?? 'Not recorded'}</td>
      <td>{entry.reason === null ? 'None recorded' : <code>{entry.reason}</code>}</td>
      <td>{entry.version}</td>
    </tr>
  );
}

export function DispatchList() {
  const { state, refresh, busy, offline } = useExceptions();
  const shell = useShell();
  const { reporter } = useServices();

  useEffect(() => {
    reporter.report({ kind: 'funnel', name: 'queue_opened', route: '/ops/dispatch' });
  }, [reporter]);

  const listRefusal =
    state.phase === 'failed' ? state.refusal : state.phase === 'ready' ? state.stale : undefined;
  if (listRefusal?.effect === 'second_factor') {
    return (
      <>
        <StateView state="second_factor_required" reference={listRefusal.reference} />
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
      <h1>Dispatch exceptions</h1>
      <NotForRealData />
      <p>
        <button type="button" onClick={refresh} disabled={busy}>
          Refresh
        </button>
      </p>
      {offline ? (
        <OfflineNotice>The list is read again when you are back online.</OfflineNotice>
      ) : null}
      {state.phase === 'loading' ? <p role="status">Reading the open exceptions.</p> : null}
      {state.phase === 'failed' ? <DispatchNotice refusal={state.refusal} /> : null}
      {state.phase === 'ready' ? (
        <section aria-labelledby="dispatch-list-title" data-section="dispatch-list">
          {state.stale === undefined ? null : <DispatchNotice refusal={state.stale} />}
          <h2 id="dispatch-list-title">Requests automation could not place</h2>
          {state.data.length === 0 ? (
            <p data-testid="dispatch-list-empty">No request is waiting for a person.</p>
          ) : (
            <table>
              <caption>Oldest state change first; the server lists at most 50</caption>
              <thead>
                <tr>
                  <th scope="col">Request</th>
                  <th scope="col">State</th>
                  <th scope="col">In this state since</th>
                  <th scope="col">Trade</th>
                  <th scope="col">ZIP</th>
                  <th scope="col">Recorded reason</th>
                  <th scope="col">Version</th>
                </tr>
              </thead>
              <tbody>
                {state.data.map((entry) => (
                  <Row key={entry.service_request_id} entry={entry} />
                ))}
              </tbody>
            </table>
          )}
        </section>
      ) : null}
    </>
  );
}
