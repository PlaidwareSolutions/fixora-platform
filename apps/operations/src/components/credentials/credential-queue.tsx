'use client';

import type { TechnicianActivationReviewResponse } from '@fixora/api-client';
import { StateView } from '@fixora/staff-shell';
import Link from 'next/link';
import { useEffect, useState } from 'react';

import { useServices } from '../../lib/app-context';
import { UUID } from '../../lib/credentials/bodies';
import { QUEUE_STATUSES, type QueueStatus } from '../../lib/credentials/credential-api';
import { useQueue } from '../../lib/credentials/use-credential-data';
import { useShell } from '../../lib/shell-context';
import { shortRef, when } from '../review/labels';
import { OfflineNotice } from '../offline-notice';
import { NotForRealData } from '../review/not-for-real-data';
import { CredentialNotice } from './credential-notice';
import { TECHNICIAN_STATUS } from './labels';

/**
 * The credential and technician review queue (FIX-OPSW-007 D-1, D-3): the technicians a staff step is
 * open for, oldest record first, as the server's read model returns them (FIX-SUP-007 D-4). It decides
 * nothing: no "ready", no priority, no age band (OD-W8-05 B). An active or suspended technician is not
 * listed by any read (G-OPSW-007-2) and is opened by id.
 */

type Item = TechnicianActivationReviewResponse['items'][number];

function Row({ item }: { readonly item: Item }) {
  const open = item.credentials.filter(
    (c) => c.status === 'SUBMITTED' || c.status === 'VERIFYING',
  ).length;
  return (
    <tr>
      <th scope="row">
        <Link
          href={`/ops/credentials/${item.technician_id}`}
          aria-label={`Open technician ${shortRef(item.technician_id)}`}
        >
          {shortRef(item.technician_id)}
        </Link>
      </th>
      <td>{shortRef(item.contractor_id)}</td>
      <td>{TECHNICIAN_STATUS[item.status]}</td>
      <td>{when(item.status_changed_at)}</td>
      <td>{item.service_profile_approved ? 'Yes' : 'No'}</td>
      <td>{item.background_check_recorded ? 'Yes' : 'No'}</td>
      <td>
        {open} of {item.credentials.length}
      </td>
      <td>{item.contractor_credentials_under_review}</td>
    </tr>
  );
}

function OpenById() {
  const [value, setValue] = useState('');
  const trimmed = value.trim().toLowerCase();
  const valid = UUID.test(trimmed);
  return (
    <form
      aria-label="Open a technician by identifier"
      onSubmit={(event) => {
        event.preventDefault();
      }}
    >
      <label htmlFor="open-technician">
        Technician identifier (for a technician not in this queue, for example an active one)
      </label>
      <input
        id="open-technician"
        value={value}
        autoComplete="off"
        spellCheck={false}
        aria-invalid={value !== '' && !valid}
        aria-describedby="open-technician-hint"
        onChange={(event) => {
          setValue(event.target.value);
        }}
      />
      <p id="open-technician-hint" className="hint">
        The full identifier, as the technician or company screen shows it.
      </p>
      {valid ? (
        <Link href={`/ops/credentials/${trimmed}`} data-testid="open-by-id">
          Open technician {shortRef(trimmed)}
        </Link>
      ) : null}
    </form>
  );
}

export function CredentialQueue() {
  const [status, setStatus] = useState<QueueStatus | undefined>(undefined);
  const { state, refresh, busy, offline, more, moreBusy, moreRefusal } = useQueue(status);
  const shell = useShell();
  const { reporter } = useServices();

  useEffect(() => {
    reporter.report({ kind: 'funnel', name: 'queue_opened', route: '/ops/credentials' });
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
      <h1>Credential review</h1>
      <NotForRealData />
      <p>
        <button type="button" onClick={refresh} disabled={busy}>
          Refresh
        </button>
      </p>
      {offline ? (
        <OfflineNotice>The queue is read again when you are back online.</OfflineNotice>
      ) : null}
      <label htmlFor="queue-status">Show technicians in</label>
      <select
        id="queue-status"
        value={status ?? ''}
        onChange={(event) => {
          const next = event.target.value;
          setStatus(
            next === '' ? undefined : QUEUE_STATUSES.find((candidate) => candidate === next),
          );
        }}
      >
        <option value="">Every status with an open staff step</option>
        {QUEUE_STATUSES.map((value) => (
          <option key={value} value={value}>
            {TECHNICIAN_STATUS[value]}
          </option>
        ))}
      </select>
      {state.phase === 'loading' ? <p role="status">Reading the queue.</p> : null}
      {state.phase === 'failed' ? <CredentialNotice refusal={state.refusal} /> : null}
      {state.phase === 'ready' ? (
        <section aria-labelledby="credential-queue-title" data-section="credential-queue">
          {state.stale === undefined ? null : <CredentialNotice refusal={state.stale} />}
          <h2 id="credential-queue-title">Technicians waiting for a staff step</h2>
          {state.data.items.length === 0 ? (
            <p data-testid="credential-queue-empty">No technician is waiting.</p>
          ) : (
            <table>
              <caption>Oldest record first</caption>
              <thead>
                <tr>
                  <th scope="col">Technician</th>
                  <th scope="col">Company</th>
                  <th scope="col">Status</th>
                  <th scope="col">In this status since</th>
                  <th scope="col">Service profile approved</th>
                  <th scope="col">Background check recorded</th>
                  <th scope="col">Own credentials under review</th>
                  <th scope="col">Company credentials under review</th>
                </tr>
              </thead>
              <tbody>
                {state.data.items.map((item) => (
                  <Row key={item.technician_id} item={item} />
                ))}
              </tbody>
            </table>
          )}
          {state.data.nextAfter === null ? null : (
            <p>
              <button type="button" onClick={more} disabled={moreBusy || busy || offline}>
                Show more
              </button>
            </p>
          )}
          {moreRefusal === undefined ? null : <CredentialNotice refusal={moreRefusal} />}
        </section>
      ) : null}
      <section aria-labelledby="open-by-id-title">
        <h2 id="open-by-id-title">Open a technician</h2>
        <OpenById />
      </section>
    </>
  );
}
