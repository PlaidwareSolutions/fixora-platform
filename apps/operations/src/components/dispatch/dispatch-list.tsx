'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';

import { useServices } from '../../lib/app-context';
import { UUID } from '../../lib/dispatch/bodies';
import { type DispatchException, useExceptions } from '../../lib/dispatch/use-dispatch-data';
import { readableCode } from '../../lib/words';
import { shortRef } from '../review/labels';
import { OfflineNotice } from '../offline-notice';
import { DispatchNotice } from './dispatch-notice';
import { dispatchReason, requestStateLabel, timesPassedNote } from './labels';
import { Cell, Empty, Loading, Records, RowHead, When } from '../blocks';
import { PageHead, RefreshButton } from '../page-head';
import { useSecondFactor } from '../use-second-factor';

/**
 * The open dispatch exceptions (FIX-OPSW-006 D-1, D-3): the requests automation could not place, oldest
 * state change first, as the server's read returns them (at most 50, no paging), and any other request by its
 * identifier. It
 * decides nothing: no "overdue", no priority, no age band (the server returns the time; no threshold
 * is invented).
 */

/**
 * The most the server returns in one read; it sends no total. The same number as `LIST_LIMIT` in
 * `domains/marketplace-fulfillment/src/application/queries/queries.ts`: change both.
 */
const LIST_LIMIT = 50;

function Row({ entry }: { readonly entry: DispatchException }) {
  const note = timesPassedNote(entry);
  return (
    <tr role="row">
      <RowHead>
        <Link
          href={`/ops/dispatch/${entry.service_request_id}`}
          aria-label={`Open request ${shortRef(entry.service_request_id)}`}
        >
          Request {shortRef(entry.service_request_id)}
        </Link>
      </RowHead>
      <Cell label="State">
        <span className="chip">{requestStateLabel(entry.state)}</span>
      </Cell>
      <Cell label="In this state since">
        <When iso={entry.state_changed_at} />
      </Cell>
      <Cell label="Trade">{readableCode(entry.trade_code)}</Cell>
      <Cell label="ZIP">{entry.postal_code ?? 'Not recorded'}</Cell>
      <Cell label="Recorded reason">
        {entry.reason === null ? 'None recorded' : dispatchReason(entry.reason)}
        {note === undefined ? null : <p className="row-note">{note}</p>}
      </Cell>
    </tr>
  );
}

/** Any request by its identifier: one the list does not hold opens the same workbench. */
function OpenById() {
  const [value, setValue] = useState('');
  const trimmed = value.trim().toLowerCase();
  const valid = UUID.test(trimmed);
  return (
    <form
      aria-label="Open a request by reference"
      onSubmit={(event) => {
        event.preventDefault();
      }}
    >
      <div className="field">
        <label htmlFor="open-request">Request reference</label>
        <input
          id="open-request"
          value={value}
          autoComplete="off"
          spellCheck={false}
          aria-invalid={value !== '' && !valid}
          aria-describedby="open-request-hint"
          onChange={(event) => {
            setValue(event.target.value);
          }}
        />
        <p id="open-request-hint" className="hint">
          For a request that is not in this list, for example one that already has a technician. Use
          the full reference, not the short one the list shows.
        </p>
      </div>
      {valid ? (
        <Link
          href={`/ops/dispatch/${trimmed}`}
          className="button secondary"
          data-testid="open-by-id"
        >
          Open request {shortRef(trimmed)}
        </Link>
      ) : null}
    </form>
  );
}

export function DispatchList() {
  const { state, refresh, busy, offline } = useExceptions();
  const code = useSecondFactor(refresh);
  const { reporter } = useServices();

  useEffect(() => {
    reporter.report({ kind: 'funnel', name: 'queue_opened', route: '/ops/dispatch' });
  }, [reporter]);

  const listRefusal =
    state.phase === 'failed' ? state.refusal : state.phase === 'ready' ? state.stale : undefined;
  const codeNeeded = code.needed(listRefusal);
  if (codeNeeded !== undefined) return codeNeeded;

  return (
    <>
      <PageHead title="Dispatch exceptions" lead="Requests that need a person.">
        <RefreshButton busy={busy} onRefresh={refresh} />
      </PageHead>
      {offline ? (
        <OfflineNotice>The list is read again when you are back online.</OfflineNotice>
      ) : null}
      {state.phase === 'loading' ? <Loading>Reading the requests.</Loading> : null}
      {state.phase === 'failed' ? <DispatchNotice refusal={state.refusal} reads="unsaid" /> : null}
      {state.phase === 'ready' ? (
        <section aria-labelledby="dispatch-list-title" data-section="dispatch-list">
          {state.stale === undefined ? null : (
            <DispatchNotice refusal={state.stale} reads="unsaid" />
          )}
          <h2 id="dispatch-list-title">Requests that need a person</h2>
          {state.data.length === 0 ? (
            <Empty icon="route" testId="dispatch-list-empty">
              No request is waiting for a person.
            </Empty>
          ) : (
            <>
              {state.data.length < LIST_LIMIT ? null : (
                <p className="help" role="status" data-testid="dispatch-list-full">
                  This list shows {LIST_LIMIT} requests at most, so more may be waiting. They appear
                  here once some of these are handled and the list is refreshed.
                </p>
              )}
              <Records
                label="Requests a person must handle"
                caption="Longest in its state first, 50 at most"
                columns={[
                  'Request',
                  'State',
                  'In this state since',
                  'Trade',
                  'ZIP',
                  'Recorded reason',
                ]}
              >
                {state.data.map((entry) => (
                  <Row key={entry.service_request_id} entry={entry} />
                ))}
              </Records>
            </>
          )}
        </section>
      ) : null}
      <section className="card" aria-labelledby="open-request-title">
        <h2 id="open-request-title">Open a request</h2>
        <OpenById />
      </section>
    </>
  );
}
