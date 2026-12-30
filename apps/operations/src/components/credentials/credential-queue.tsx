'use client';

import type { TechnicianActivationReviewResponse } from '@fixora/api-client';
import Link from 'next/link';
import { useEffect, useState } from 'react';

import { useServices } from '../../lib/app-context';
import { UUID } from '../../lib/credentials/bodies';
import {
  NEW_COMPANY_SCOPE,
  QUEUE_STATUSES,
  type QueueStatus,
} from '../../lib/credentials/credential-api';
import type { CredentialRefusal } from '../../lib/credentials/refusals';
import { useCompanyNames } from '../../lib/credentials/use-company-names';
import { useCredentialDeps, useQueue } from '../../lib/credentials/use-credential-data';
import { ShellContext, useShell } from '../../lib/shell-context';
import { shortRef } from '../review/labels';
import { OfflineNotice } from '../offline-notice';
import { CreateCompany, OpenCompany } from './company-create';
import { CredentialNotice } from './credential-notice';
import type { DecisionContext } from './decision-forms';
import { TECHNICIAN_STATUS } from './labels';
import { CompanyLink, TechnicianLink } from './names';
import { Cell, Empty, Loading, Records, RowHead, When } from '../blocks';
import { PageHead, RefreshButton } from '../page-head';
import { useSecondFactor } from '../use-second-factor';

/**
 * The credential and technician review queue (FIX-OPSW-007 D-1, D-3): the technicians a staff step is
 * open for, oldest record first, as the server's read model returns them (FIX-SUP-007 D-4). It decides
 * nothing: no "ready", no priority, no age band (OD-W8-05 B). An active or suspended technician is
 * listed on its company's page only (G-OPSW-007-2) and is opened from there or by id. Onboarding
 * starts here too: the company is created on this page (Part 2, P2-3).
 */

type Item = TechnicianActivationReviewResponse['items'][number];

function Row({
  item,
  company,
}: {
  readonly item: Item;
  /** The company's legal name, once it is known. */
  readonly company: string | undefined;
}) {
  const open = item.credentials.filter(
    (c) => c.status === 'SUBMITTED' || c.status === 'VERIFYING',
  ).length;
  return (
    <tr role="row">
      <RowHead>
        <TechnicianLink id={item.technician_id} added={item.created_at} />
      </RowHead>
      <Cell label="Company">
        <CompanyLink id={item.contractor_id} name={company} />
      </Cell>
      <Cell label="Status">
        <span className="chip">{TECHNICIAN_STATUS[item.status]}</span>
        <span className="row-note">
          since <When iso={item.status_changed_at} />
        </span>
      </Cell>
      <Cell label="Service profile approved">{item.service_profile_approved ? 'Yes' : 'No'}</Cell>
      <Cell label="Background check recorded">{item.background_check_recorded ? 'Yes' : 'No'}</Cell>
      <Cell label="Own credentials under review">
        {open} of {item.credentials.length}
      </Cell>
      <Cell label="Company credentials under review">
        {item.contractor_credentials_under_review}
      </Cell>
    </tr>
  );
}

function OpenById() {
  const [value, setValue] = useState('');
  const trimmed = value.trim().toLowerCase();
  const valid = UUID.test(trimmed);
  return (
    <form
      aria-label="Open a technician by reference"
      onSubmit={(event) => {
        event.preventDefault();
      }}
    >
      <div className="field">
        <label htmlFor="open-technician">
          Technician reference (for a technician not in this queue, for example an active one)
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
          The full reference, as the technician or company screen shows it.
        </p>
      </div>
      {valid ? (
        <Link
          href={`/ops/credentials/${trimmed}`}
          className="button secondary"
          data-testid="open-by-id"
        >
          Open technician {shortRef(trimmed)}
        </Link>
      ) : null}
    </form>
  );
}

export function CredentialQueue() {
  const [status, setStatus] = useState<QueueStatus | undefined>(undefined);
  const { state, refresh, busy, offline, more, moreBusy, moreRefusal } = useQueue(status);
  const companies = useCompanyNames(state.phase === 'ready' ? state.data.items : undefined);
  const shell = useShell();
  const { reporter } = useServices();
  const deps = useCredentialDeps();
  const [notice, setNotice] = useState<CredentialRefusal | undefined>(undefined);
  const code = useSecondFactor(refresh, setNotice);
  const context: DecisionContext | undefined =
    deps === undefined
      ? undefined
      : {
          deps,
          scope: NEW_COMPANY_SCOPE,
          onDone: () => undefined,
          onRefetch: refresh,
          onBlock: code.onBlock,
          onNotice: setNotice,
        };

  useEffect(() => {
    reporter.report({ kind: 'funnel', name: 'queue_opened', route: '/ops/credentials' });
  }, [reporter]);

  const listRefusal =
    state.phase === 'failed' ? state.refusal : state.phase === 'ready' ? state.stale : undefined;
  const codeNeeded = code.needed(listRefusal);
  if (codeNeeded !== undefined) return codeNeeded;

  return (
    <>
      <PageHead
        title="Credential review"
        lead="Technicians waiting for a check by staff, oldest first."
      >
        <RefreshButton busy={busy} onRefresh={refresh} />
      </PageHead>
      {offline ? (
        <OfflineNotice>The queue is read again when you are back online.</OfflineNotice>
      ) : null}
      <div className="field pick">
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
          <option value="">Every status that waits for staff</option>
          {QUEUE_STATUSES.map((value) => (
            <option key={value} value={value}>
              {TECHNICIAN_STATUS[value]}
            </option>
          ))}
        </select>
      </div>
      {state.phase === 'loading' ? <Loading>Reading the queue.</Loading> : null}
      {state.phase === 'failed' ? (
        <CredentialNotice refusal={state.refusal} reads="unsaid" />
      ) : null}
      {state.phase === 'ready' ? (
        <section aria-labelledby="credential-queue-title" data-section="credential-queue">
          {state.stale === undefined ? null : (
            <CredentialNotice refusal={state.stale} reads="unsaid" />
          )}
          <h2 id="credential-queue-title">Technicians waiting for staff</h2>
          {state.data.items.length === 0 ? (
            <Empty icon="badge" testId="credential-queue-empty">
              {status === undefined
                ? 'No technician is waiting.'
                : 'No technician in this status is waiting.'}
            </Empty>
          ) : (
            <Records
              label="Technicians waiting (list)"
              caption="Oldest record first"
              columns={[
                'Technician',
                'Company',
                'Status',
                'Service profile approved',
                'Background check recorded',
                'Own credentials under review',
                'Company credentials under review',
              ]}
            >
              {state.data.items.map((item) => (
                <Row
                  key={item.technician_id}
                  item={item}
                  company={companies.get(item.contractor_id)}
                />
              ))}
            </Records>
          )}
          {state.data.nextAfter === null ? null : (
            <p>
              <button
                type="button"
                className="secondary"
                onClick={more}
                disabled={moreBusy || busy || offline}
              >
                Show more
              </button>
            </p>
          )}
          {moreRefusal === undefined ? null : (
            <CredentialNotice refusal={moreRefusal} reads="unsaid" />
          )}
        </section>
      ) : null}
      <div className="desk even">
        <section className="card" aria-labelledby="open-by-id-title">
          <h2 id="open-by-id-title">Open a technician</h2>
          <OpenById />
        </section>
        <section className="card" aria-labelledby="open-company-title">
          <h2 id="open-company-title">Open a company</h2>
          <OpenCompany />
        </section>
      </div>
      {notice === undefined ? null : (
        <CredentialNotice
          refusal={notice}
          reads={{ failed: listRefusal !== undefined, running: busy }}
        />
      )}
      {context === undefined ? null : (
        <ShellContext.Provider value={{ ...shell, staleLists: offline }}>
          <CreateCompany context={context} />
        </ShellContext.Provider>
      )}
    </>
  );
}
