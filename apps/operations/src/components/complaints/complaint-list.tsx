'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';

import {
  COMPLAINT_OPEN_PERMISSION,
  WORK_ORDER_STAFF_READ_PERMISSION,
  holdsAny,
} from '../../lib/access';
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
import { COMPLAINT_CATEGORIES, complaintCategory } from '../../lib/risk-lists';
import { useDraft } from '../../lib/review/use-draft';
import { ShellContext, useShell } from '../../lib/shell-context';
import { OpenedRecord, type OpenedNow, openedNow } from '../claims/opened-record';
import { ClaimCommand } from '../claims/claim-forms';
import { ClaimNotice } from '../claims/claim-notice';
import { QueueWaiting, useWaitingQueue } from '../queues/waiting-in-queue';
import { shortRef } from '../review/labels';
import { CheckedField, NOT_AN_IDENTIFIER, OPENS_BELOW } from '../checked-field';
import type { ListStatus } from '../exceptions/list-section';
import { COMPLAINT_REPORTS, COMPLAINT_STATUS, SUBJECT_KIND } from './labels';
import { ReportedProblems } from './reported-problems';
import { WorkOrderField, workOrderOf } from './work-order-field';
import { Cell, Empty, Loading, Records, RowHead, When } from '../blocks';
import { ReasonSelect } from '../reason-select';
import { OfflineNotice } from '../offline-notice';
import { PageHead, RefreshButton } from '../page-head';
import { useSecondFactor } from '../use-second-factor';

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
      className="card"
      aria-label="Open a complaint by reference"
      onSubmit={(event) => {
        event.preventDefault();
      }}
    >
      <h2>Open by reference</h2>
      <CheckedField
        id="open-complaint-id"
        label="Complaint reference"
        value={value}
        invalid={value !== '' && !isUuid(trimmed)}
        error={NOT_AN_IDENTIFIER}
        hint={OPENS_BELOW}
        onChange={setValue}
      />
      {isUuid(trimmed) ? (
        <Link
          href={`/ops/complaints/${trimmed}`}
          className="button secondary"
          data-testid="open-by-id"
        >
          Open complaint {shortRef(trimmed)}
        </Link>
      ) : null}
    </form>
  );
}

/** What is typed in the open form; held by the page, which can fill in the work order. */
function useOpenDraft() {
  const [workOrder, setWorkOrder] = useDraft(`${COMPLAINT_LIST_SCOPE}:open-work-order`);
  const [subject, setSubject] = useDraft(`${COMPLAINT_LIST_SCOPE}:open-subject`);
  const [category, setCategory] = useDraft(`${COMPLAINT_LIST_SCOPE}:open-category`);
  return { workOrder, setWorkOrder, subject, setSubject, category, setCategory };
}

interface OpenDraft {
  readonly workOrder: string;
  readonly subject: string;
  readonly category: string;
}

/** Only the reference goes into the form; what was chosen for another job does not stay with it. */
export function draftFor(draft: OpenDraft, id: string): OpenDraft {
  return workOrderOf(draft.workOrder) === id
    ? { workOrder: id, subject: draft.subject, category: draft.category }
    : { workOrder: id, subject: '', category: '' };
}

function OpenComplaintForm({
  draft: { workOrder, setWorkOrder, subject, setSubject, category, setCategory },
  onHeld,
  onBlock,
  onOpened,
}: {
  readonly draft: ReturnType<typeof useOpenDraft>;
  readonly onHeld: (held: boolean) => void;
  readonly onBlock: (refusal: ClaimRefusal) => void;
  readonly onOpened: (workOrderId: string) => void;
}) {
  const deps = useClaimDeps();
  const [opened, setOpened] = useState<OpenedNow | undefined>(undefined);
  const [notice, setNotice] = useState<ClaimRefusal | undefined>(undefined);
  const wo = workOrder.trim().toLowerCase();
  const kind = SUBJECT_KINDS.find((k) => k === subject);
  const code = category.trim();
  if (deps === undefined) return null;
  return (
    <section
      className="card single"
      aria-labelledby="open-complaint-title"
      data-section="open-complaint"
    >
      <h2 id="open-complaint-title">Open a complaint</h2>
      {notice === undefined ? null : <ClaimNotice refusal={notice} reads="unsaid" />}
      {opened === undefined ? null : (
        <OpenedRecord noun="complaint" path="/ops/complaints" opened={opened} />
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
        reports={COMPLAINT_REPORTS}
        id="complaint-open"
        onHeld={onHeld}
        readBack
        reportAs="open_complaint"
        title="Open a complaint on a work order"
        statement="This opens a complaint about the job, the technician on it or the contractor on it, with the category you chose. Fixora refuses a category that is not on the list in force. No text or party is taken. No block, suspension, eligibility effect, payout hold or notification follows."
        valid={isUuid(wo) && kind !== undefined && CODE_PATTERN.test(code)}
        send={() =>
          kind === undefined
            ? Promise.resolve({
                ok: false as const,
                refusal: { id: 'invalid' as const, effect: 'keep' as const, reference: '' },
              })
            : openComplaint(deps, wo, kind, code)
        }
        done={(answer) => {
          const next = openedNow(answer.record.complaint_id, answer, COMPLAINT_STATUS, [
            'RESOLVED',
            'CLOSED',
          ]);
          // closed since: what was typed stays, so confirming again opens a new one
          if (next.earlier?.ended !== true) {
            setWorkOrder('');
            setSubject('');
            setCategory('');
          }
          // a link, not a redirect: the person moves when they choose (no programmatic navigation)
          setOpened(next);
          onOpened(answer.record.work_order_id);
          return 'The complaint is open.';
        }}
      >
        <CheckedField
          id="complaint-work-order"
          label="Work order reference"
          value={workOrder}
          invalid={workOrder !== '' && !isUuid(wo)}
          error={NOT_AN_IDENTIFIER}
          onChange={setWorkOrder}
        />
        <div className="field">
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
        </div>
        <ReasonSelect
          id="complaint-category"
          label="Category"
          none="Choose a category"
          value={category}
          options={COMPLAINT_CATEGORIES}
          onChange={setCategory}
          hint={
            <>
              Choose what fits best. The final list is not approved yet.{' '}
              <small>(Placeholder)</small>
            </>
          }
        />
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
  const permissions = shell.permissions ?? [];
  const mayOpen = holdsAny(permissions, COMPLAINT_OPEN_PERMISSION);
  const mayReadProblems = holdsAny(permissions, WORK_ORDER_STAFF_READ_PERMISSION);
  const draft = useOpenDraft();
  const [held, setHeld] = useState(false);
  const [problems, setProblems] = useState<ListStatus>({ busy: false });
  const [tick, setTick] = useState(0);
  const onProblems = useCallback((_id: string, status: ListStatus) => {
    setProblems(status);
  }, []);

  const openOn = (id: string): void => {
    const next = draftFor(draft, id);
    draft.setWorkOrder(next.workOrder);
    draft.setSubject(next.subject);
    draft.setCategory(next.category);
    // the complaints this job already has are shown before another is opened
    setLookup(id);
    document.getElementById('complaint-work-order')?.focus();
  };

  useEffect(() => {
    reporter.report({ kind: 'funnel', name: 'queue_opened', route: '/ops/complaints' });
  }, [reporter]);

  const waiting = useWaitingQueue('/ops/complaints');
  const shown = workOrderId !== undefined;
  const code = useSecondFactor(() => {
    // the problems are not on the screen now: without this nothing would ever read them again
    setProblems({ busy: false });
    if (shown) refresh();
  });
  const problemsRefusal =
    problems.secondFactor === undefined
      ? undefined
      : { ...problems.secondFactor, effect: 'second_factor' };
  const listRefusal = !shown
    ? undefined
    : state.phase === 'failed'
      ? state.refusal
      : state.phase === 'ready'
        ? state.stale
        : undefined;
  const codeNeeded = code.needed(problemsRefusal, listRefusal);
  if (codeNeeded !== undefined) return codeNeeded;
  return (
    <>
      <PageHead title="Complaints" lead="What a customer said went wrong with a job.">
        {shown || waiting.allowed || mayReadProblems ? (
          <RefreshButton
            busy={busy || waiting.busy || (mayReadProblems && problems.busy)}
            failed={
              listRefusal !== undefined ||
              (mayReadProblems && problems.failed === true) ||
              (waiting.allowed &&
                (waiting.state.phase === 'failed' ||
                  (waiting.state.phase === 'ready' && waiting.state.stale !== undefined)))
            }
            onRefresh={() => {
              if (shown) refresh();
              setTick((value) => value + 1);
              if (waiting.allowed) waiting.refresh();
            }}
          />
        ) : null}
      </PageHead>
      {offline ? (
        <OfflineNotice>
          Actions are switched off; the list is read again when you are back online.
        </OfflineNotice>
      ) : null}
      {waiting.allowed ? (
        <QueueWaiting
          queueKey="COMPLAINT_CLAIM"
          notCounted="A complaint can be open without a case, and is then not counted here."
          state={waiting.state}
        />
      ) : null}
      {mayReadProblems ? (
        <ReportedProblems
          refreshTick={tick}
          onStatus={onProblems}
          onOpen={mayOpen ? openOn : undefined}
          openOff={held}
        />
      ) : (
        <p className="notice" data-testid="problems-not-yours">
          Customers can also report a problem with completed work. Your account cannot read those
          reports, so ask someone who can.
        </p>
      )}
      <p className="notice" data-testid="cannot-list">
        This page cannot list every open complaint. Look them up by work order. Recording one here
        opens a case in the Complaints and claims queue. No message is sent to anyone.
      </p>
      <WorkOrderField
        id="complaint-lookup"
        label="Work order reference"
        value={lookup}
        onChange={setLookup}
      />
      {shown ? null : (
        <Empty icon="message">Paste a work order reference to see its complaints.</Empty>
      )}
      {shown && state.phase === 'loading' ? <Loading>Reading the complaints.</Loading> : null}
      {shown && state.phase === 'failed' ? (
        <ClaimNotice refusal={state.refusal} reads="unsaid" />
      ) : null}
      {shown && state.phase === 'ready' ? (
        <section aria-labelledby="complaint-list-title" data-section="complaint-list">
          {state.stale === undefined ? null : <ClaimNotice refusal={state.stale} reads="unsaid" />}
          <h2 id="complaint-list-title">Complaints of work order {shortRef(workOrderId)}</h2>
          {state.data.complaints.length === 0 ? (
            <Empty icon="message" testId="complaint-list-empty">
              No complaint is recorded on this work order.
            </Empty>
          ) : (
            <Records
              label="Complaints of the work order"
              caption="Newest opened first"
              columns={['Complaint', 'About', 'Category', 'State', 'Opened', 'Last changed']}
            >
              {state.data.complaints.map((c) => (
                <tr role="row" key={c.complaint_id}>
                  <RowHead>
                    <Link
                      href={`/ops/complaints/${c.complaint_id}`}
                      aria-label={`Open complaint ${shortRef(c.complaint_id)}`}
                    >
                      Complaint {shortRef(c.complaint_id)}
                    </Link>
                  </RowHead>
                  <Cell label="About">{SUBJECT_KIND[c.subject_kind]}</Cell>
                  <Cell label="Category">{complaintCategory(c.category_code)}</Cell>
                  <Cell label="State">
                    <span className="chip">{COMPLAINT_STATUS[c.status]}</span>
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
            <p className="help" data-testid="complaint-list-truncated">
              This work order has more complaints than the 50 shown; the newest are listed first.
            </p>
          ) : null}
        </section>
      ) : null}
      <div className="desk">
        <OpenById />
        {mayOpen ? (
          // opening does not depend on the list, so only a lost connection switches it off
          <ShellContext.Provider value={{ ...shell, staleLists: offline, readingAgain: false }}>
            <OpenComplaintForm
              draft={draft}
              onHeld={setHeld}
              onBlock={code.onBlock}
              onOpened={(opened) => {
                // the list shows the work order of the new complaint, read again
                if (opened === workOrderId) refresh();
                else setLookup(opened);
              }}
            />
          </ShellContext.Provider>
        ) : null}
      </div>
    </>
  );
}
