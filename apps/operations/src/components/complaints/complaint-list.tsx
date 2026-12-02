'use client';

import { StateView } from '@fixora/staff-shell';
import Link from 'next/link';
import { useEffect, useState } from 'react';

import { COMPLAINT_OPEN_PERMISSION, holdsAny } from '../../lib/access';
import { useServices } from '../../lib/app-context';
import { isUuid } from '../../lib/claims/claim-api';
import type { ClaimRefusal } from '../../lib/claims/refusals';
import { useClaimDeps } from '../../lib/claims/use-claim-data';
import {
  CODE_PATTERN,
  COMPLAINT_LIST_SCOPE,
  SUBJECT_KINDS,
  openComplaint,
} from '../../lib/complaints/complaint-api';
import { useComplaintList } from '../../lib/complaints/use-complaint-data';
import { useDraft } from '../../lib/review/use-draft';
import { ShellContext, useShell } from '../../lib/shell-context';
import { ClaimCommand } from '../claims/claim-forms';
import { ClaimNotice } from '../claims/claim-notice';
import { shortRef, when } from '../review/labels';
import { NotForRealData } from '../review/not-for-real-data';
import { COMPLAINT_REPORTS, COMPLAINT_STATUS, SUBJECT_KIND } from './labels';
import { WorkOrderField, workOrderOf } from './work-order-field';

/**
 * The complaints (FIX-OPSW-009 Part 2 D-13): the complaints of one work order, newest first, as
 * Trust & Risk lists them (at most 50; the server says when more exist), and the open form. It decides
 * nothing: no priority, severity or consequence (OD-W6-15 placeholder). The Operations queue of
 * complaint and claim cases stays the place staff work from; a complaint's case links here.
 */

function OpenById() {
  const [value, setValue] = useState('');
  const trimmed = value.trim().toLowerCase();
  return (
    <form
      aria-label="Open a complaint by identifier"
      onSubmit={(event) => {
        event.preventDefault();
      }}
    >
      <label htmlFor="open-complaint-id">Complaint identifier</label>
      <input
        id="open-complaint-id"
        value={value}
        autoComplete="off"
        spellCheck={false}
        aria-invalid={value !== '' && !isUuid(trimmed)}
        onChange={(event) => {
          setValue(event.target.value);
        }}
      />
      {isUuid(trimmed) ? (
        <Link href={`/ops/complaints/${trimmed}`} data-testid="open-by-id">
          Open complaint {shortRef(trimmed)}
        </Link>
      ) : null}
    </form>
  );
}

function OpenComplaintForm({
  onBlock,
  onOpened,
}: {
  readonly onBlock: (refusal: ClaimRefusal) => void;
  readonly onOpened: (workOrderId: string) => void;
}) {
  const deps = useClaimDeps();
  const [opened, setOpened] = useState<string | undefined>(undefined);
  const [workOrder, setWorkOrder] = useDraft(`${COMPLAINT_LIST_SCOPE}:open-work-order`);
  const [subject, setSubject] = useDraft(`${COMPLAINT_LIST_SCOPE}:open-subject`);
  const [category, setCategory] = useDraft(`${COMPLAINT_LIST_SCOPE}:open-category`);
  const [notice, setNotice] = useState<ClaimRefusal | undefined>(undefined);
  const wo = workOrder.trim().toLowerCase();
  const kind = SUBJECT_KINDS.find((k) => k === subject);
  const code = category.trim();
  if (deps === undefined) return null;
  return (
    <section aria-labelledby="open-complaint-title" data-section="open-complaint">
      <h2 id="open-complaint-title">Open a complaint</h2>
      {notice === undefined ? null : <ClaimNotice refusal={notice} />}
      {opened === undefined ? null : (
        <p data-testid="opened-complaint">
          <Link href={`/ops/complaints/${encodeURIComponent(opened)}`}>
            Open the new complaint {shortRef(opened)}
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
        reports={COMPLAINT_REPORTS}
        id="complaint-open"
        reportAs="open_complaint"
        title="Open a complaint on a work order"
        statement="This opens a complaint about the job, the technician on it or the contractor on it, with the category code you typed, which must be on the approved list of complaint categories in force; the server refuses any other code. No text or party is taken. No block, suspension, eligibility effect, payout hold or notification follows (the placeholder rule)."
        valid={isUuid(wo) && kind !== undefined && CODE_PATTERN.test(code)}
        send={() =>
          kind === undefined
            ? Promise.resolve({
                ok: false as const,
                refusal: { id: 'invalid' as const, effect: 'keep' as const, reference: '' },
              })
            : openComplaint(deps, wo, kind, code)
        }
        done={(data) => {
          setWorkOrder('');
          setSubject('');
          setCategory('');
          // a link, not a redirect: the person moves when they choose (no programmatic navigation)
          setOpened(data.complaint_id);
          onOpened(data.work_order_id);
          return 'The complaint is open.';
        }}
      >
        <label htmlFor="complaint-work-order">Work order identifier</label>
        <input
          id="complaint-work-order"
          value={workOrder}
          autoComplete="off"
          spellCheck={false}
          aria-invalid={workOrder !== '' && !isUuid(wo)}
          onChange={(event) => {
            setWorkOrder(event.target.value);
          }}
        />
        <label htmlFor="complaint-subject">What it is about</label>
        <select
          id="complaint-subject"
          value={subject}
          onChange={(event) => {
            setSubject(event.target.value);
          }}
        >
          <option value="">Choose</option>
          {SUBJECT_KINDS.map((k) => (
            <option key={k} value={k}>
              {SUBJECT_KIND[k]}
            </option>
          ))}
        </select>
        <label htmlFor="complaint-category">Category code (from the approved list)</label>
        <input
          id="complaint-category"
          value={category}
          autoComplete="off"
          spellCheck={false}
          aria-invalid={category !== '' && !CODE_PATTERN.test(code)}
          aria-describedby="complaint-category-hint"
          onChange={(event) => {
            setCategory(event.target.value);
          }}
        />
        <p id="complaint-category-hint" className="hint">
          Upper-case letters, digits and underscores. This screen has no read of the approved list,
          so none is shown.
        </p>
      </ClaimCommand>
    </section>
  );
}

export function ComplaintList() {
  const [lookup, setLookup] = useDraft(`${COMPLAINT_LIST_SCOPE}:work-order`);
  const workOrderId = workOrderOf(lookup);
  const { state, refresh, busy, offline } = useComplaintList(workOrderId);
  const shell = useShell();
  const { reporter } = useServices();
  const [blocked, setBlocked] = useState<ClaimRefusal | undefined>(undefined);

  useEffect(() => {
    reporter.report({ kind: 'funnel', name: 'queue_opened', route: '/ops/complaints' });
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
      <h1>Complaints</h1>
      <NotForRealData />
      {offline ? (
        <p className="notice" role="status" data-testid="offline">
          You are offline. Actions are switched off; the list is read again when you are back
          online.
        </p>
      ) : null}
      <p>
        Complaints are listed by work order: type a work order identifier to see its complaints.
      </p>
      <WorkOrderField
        id="complaint-lookup"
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
      {shown && state.phase === 'loading' ? <p role="status">Reading the complaints.</p> : null}
      {shown && state.phase === 'failed' ? <ClaimNotice refusal={state.refusal} /> : null}
      {shown && state.phase === 'ready' ? (
        <section aria-labelledby="complaint-list-title" data-section="complaint-list">
          {state.stale === undefined ? null : <ClaimNotice refusal={state.stale} />}
          <h2 id="complaint-list-title">Complaints of work order {shortRef(workOrderId)}</h2>
          {state.data.complaints.length === 0 ? (
            <p data-testid="complaint-list-empty">No complaint is recorded on this work order.</p>
          ) : (
            <table>
              <caption>Newest opened first</caption>
              <thead>
                <tr>
                  <th scope="col">Complaint</th>
                  <th scope="col">About</th>
                  <th scope="col">Category</th>
                  <th scope="col">State</th>
                  <th scope="col">Opened</th>
                  <th scope="col">Last changed</th>
                </tr>
              </thead>
              <tbody>
                {state.data.complaints.map((c) => (
                  <tr key={c.complaint_id}>
                    <th scope="row">
                      <Link
                        href={`/ops/complaints/${c.complaint_id}`}
                        aria-label={`Open complaint ${shortRef(c.complaint_id)}`}
                      >
                        {shortRef(c.complaint_id)}
                      </Link>
                    </th>
                    <td>{SUBJECT_KIND[c.subject_kind]}</td>
                    <td>
                      <code>{c.category_code}</code>
                    </td>
                    <td>{COMPLAINT_STATUS[c.status]}</td>
                    <td>{when(c.opened_at)}</td>
                    <td>{when(c.updated_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {state.data.truncated ? (
            <p data-testid="complaint-list-truncated">
              This work order has more complaints than the 50 shown; the newest are listed first.
            </p>
          ) : null}
        </section>
      ) : null}
      <OpenById />
      {holdsAny(shell.permissions ?? [], COMPLAINT_OPEN_PERMISSION) ? (
        // opening does not depend on the list, so only a lost connection switches it off
        <ShellContext.Provider value={{ ...shell, staleLists: offline, readingAgain: false }}>
          <OpenComplaintForm
            onBlock={setBlocked}
            onOpened={(opened) => {
              // the list shows the work order of the new complaint, read again
              if (opened === workOrderId) refresh();
              else setLookup(opened);
            }}
          />
        </ShellContext.Provider>
      ) : null}
    </>
  );
}
