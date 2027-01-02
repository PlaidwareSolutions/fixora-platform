'use client';

import type {
  OpsCaseViewResponse,
  StatusStreamEvent,
  StreamingApiClient,
} from '@fixora/api-client';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';

import { useServices } from '../../lib/app-context';
import type { StaffMember } from '../../lib/cases/case-api';
import { type CaseOffer, NO_OFFER, caseOffer } from '../../lib/cases/offer';
import type { CaseRefusal } from '../../lib/cases/refusals';
import {
  type CaseRead,
  useCase,
  useCaseAge,
  useCaseDeps,
  useManualActions,
  useStaff,
  useTimeline,
} from '../../lib/cases/use-case-data';
import {
  CREDENTIAL_REVIEW_PERMISSION,
  DISPATCH_EXCEPTION_PERMISSION,
  INCIDENT_READ_PERMISSION,
} from '../../lib/access';
import { DISPATCH_CASE_SUBJECT } from '../../lib/dispatch/case-link';
import { OPS_ESCALATION_REASONS } from '../../lib/reason-codes';
import { caseStateLabel } from '../../lib/queues/filters';
import { readableCode } from '../../lib/words';
import { ShellContext, useShell } from '../../lib/shell-context';
import { isUrgent } from '../../lib/queues/urgent';
import { useLiveRefresh, useStreamOpener } from '../../lib/use-live-refresh';
import { LiveStatus } from '../live-status';
import { UrgentMark } from '../queues/incident-notice';
import { shortRef } from '../review/labels';
import { AuditHistorySection } from './audit-history';
import { CaseAgeSection } from './case-age';
import { CaseNotice } from './case-notice';
import { ManualActionsSection } from './manual-actions';
import { TimelineSection } from './timeline-section';
import {
  AssignForm,
  type CaseContext,
  CloseForm,
  EscalateForm,
  NoteForm,
  ResolveForm,
  TakeForm,
} from './case-forms';
import { Cell, DoneHere, type DoneMessage, Fact, Loading, Records, When } from '../blocks';
import { OfflineNotice } from '../offline-notice';
import { PageHead, RefreshButton } from '../page-head';

/**
 * The case workspace (FIX-OPSW-010 D-1 to D-5): the server's answer for one case, and the commands
 * the person's list and the case's state allow. Every command states what it changes, is confirmed,
 * carries the version read, and reads the case again when the server answers; a refusal that says
 * the case is not as shown reads again too. Offline, a failed re-read or a read in flight switch the
 * commands off (D-4). Notes are staff-only free text, rendered as text and never reported (D-7).
 */

const personLabel = (id: string, userId: string | undefined): string =>
  id === userId ? `${shortRef(id)} (you)` : shortRef(id);

const reasonLabel = (code: string): string =>
  OPS_ESCALATION_REASONS.find((o) => o.code === code)?.label ?? code;

interface DetailsProps {
  readonly view: OpsCaseViewResponse;
  readonly userId: string | undefined;
}

/** What the case is about and who holds it. */
export function CaseFacts({ view, userId }: DetailsProps) {
  const { permissions } = useShell();
  const c = view.case;
  return (
    <section className="card" aria-labelledby="case-title" data-section="case">
      <h2 id="case-title">The case</h2>
      <dl className="facts">
        <Fact label="State" testId="case-state">
          {caseStateLabel(c.state)}
        </Fact>
        <Fact label="Kind">{readableCode(c.case_kind)}</Fact>
        <Fact label="About">
          {readableCode(c.subject_type)} <code>{shortRef(c.subject_id)}</code>
          {c.subject_type === DISPATCH_CASE_SUBJECT &&
          permissions?.includes(DISPATCH_EXCEPTION_PERMISSION) ? (
            // a route, no call; the request's dispatch page checks its own key
            <>
              {' '}
              <Link
                href={`/ops/dispatch/${encodeURIComponent(c.subject_id)}`}
                data-testid="request-link"
              >
                Open the request
              </Link>
            </>
          ) : null}
          {c.subject_type === 'CLAIM' ? (
            // FIX-OPSW-009 D-10: a route, no call; the claim page checks its own key
            <>
              {' '}
              <Link
                href={`/ops/claims/${encodeURIComponent(c.subject_id)}`}
                data-testid="claim-link"
              >
                Open the claim
              </Link>
            </>
          ) : null}
          {c.subject_type === 'COMPLAINT' ? (
            // FIX-OPSW-009 Part 2 D-18: a route, no call; the complaint page checks its own key
            <>
              {' '}
              <Link
                href={`/ops/complaints/${encodeURIComponent(c.subject_id)}`}
                data-testid="complaint-link"
              >
                Open the complaint
              </Link>
            </>
          ) : null}
          {c.subject_type === 'INCIDENT' && permissions?.includes(INCIDENT_READ_PERMISSION) ? (
            // G-OPS-004-9: a route, no call; the incident page checks its own key
            <>
              {' '}
              <Link
                href={`/ops/incidents/${encodeURIComponent(c.subject_id)}`}
                data-testid="incident-link"
              >
                Open the incident
              </Link>
            </>
          ) : null}
          {c.subject_type === 'INCIDENT' &&
          !permissions?.includes(INCIDENT_READ_PERMISSION) &&
          caseOffer(view, permissions ?? [], userId).assign ? (
            // D-12: said only beside the form it names, in the words of that form and its list
            <>
              {' '}
              <span data-testid="incident-no-access">
                Your account cannot open this incident. Under &apos;Assign to a staff member&apos;,
                choose a person marked Platform admin, and tell them yourself: no message is sent.
              </span>
            </>
          ) : null}
          {(c.subject_type === 'TECHNICIAN' || c.subject_type === 'CONTRACTOR') &&
          permissions?.includes(CREDENTIAL_REVIEW_PERMISSION) ? (
            // G-OPS-006-2: a route, no call; the record's page checks its own key
            <>
              {' '}
              <Link
                href={`/ops/credentials/${c.subject_type === 'CONTRACTOR' ? 'companies/' : ''}${encodeURIComponent(c.subject_id)}`}
                data-testid="credentials-link"
              >
                {c.subject_type === 'CONTRACTOR' ? 'Open the company' : 'Open the technician'}
              </Link>
            </>
          ) : null}
          {c.subject_type === 'PAYMENT' || c.subject_type === 'PAYOUT' ? (
            // FIX-OPSW-008 D-1: a route, no call; the payment pages check their own key
            <>
              {' '}
              <Link
                href={`/ops/payments/${c.subject_type === 'PAYOUT' ? 'payouts/' : ''}${encodeURIComponent(c.subject_id)}`}
                data-testid="payment-link"
              >
                {c.subject_type === 'PAYOUT' ? 'Open the payout' : 'Open the payment'}
              </Link>
            </>
          ) : null}
        </Fact>
        <Fact label="Held by" testId="case-assignee">
          {view.current_assignment === null
            ? 'Nobody'
            : personLabel(view.current_assignment.assignee_user_id, userId)}
        </Fact>
        <Fact label="Opened">
          <When iso={c.opened_at} />
        </Fact>
        <Fact label="Last change">
          <When iso={c.state_changed_at} />
        </Fact>
        {view.escalations.length === 0 ? <Fact label="Escalated">No</Fact> : null}
      </dl>
      <details className="support" data-testid="case-support">
        <summary>Details for support</summary>
        <dl className="facts">
          <Fact label="Version">{c.version}</Fact>
          <Fact label="State code">
            <code>{c.state}</code>
          </Fact>
          <Fact label="Kind code">
            <code>{c.case_kind}</code>
          </Fact>
          {view.escalations.map((e) => (
            <Fact key={e.id} label="Escalation code">
              <code>{e.reason_code}</code>
            </Fact>
          ))}
        </dl>
      </details>
      {c.state === 'ASSIGNED' ||
      c.state === 'IN_PROGRESS' ||
      c.state === 'WAITING_EXTERNAL' ||
      c.state === 'WAITING_CUSTOMER' ? (
        <p className="hint" data-testid="no-work-moves">
          Starting work, waiting and resuming cannot be recorded here yet. Use an internal note to
          say where the case stands.
        </p>
      ) : null}
    </section>
  );
}

/** Who held it before. */
export function CaseAssignments({ view, userId }: DetailsProps) {
  return (
    <section className="card" aria-labelledby="assignments-title" data-section="assignments">
      <h2 id="assignments-title">Assignments</h2>
      {view.assignments.length === 0 ? (
        <p className="nothing-yet">The case has never been assigned.</p>
      ) : (
        <Records
          label="Assignments of the case"
          caption="Everyone the case was assigned to"
          columns={['Held by', 'Assigned by', 'From', 'Until']}
        >
          {view.assignments.map((a) => (
            <tr role="row" key={a.id}>
              <Cell label="Held by">{personLabel(a.assignee_user_id, userId)}</Cell>
              <Cell label="Assigned by">{personLabel(a.assigned_by_user_id, userId)}</Cell>
              <Cell label="From">
                <When iso={a.assigned_at} />
              </Cell>
              <Cell label="Until">{a.ended_at === null ? 'Now' : <When iso={a.ended_at} />}</Cell>
            </tr>
          ))}
        </Records>
      )}
    </section>
  );
}

/** Why it was escalated: read before anything is done with the case. Without one, the facts say so. */
export function CaseEscalations({ view, userId }: DetailsProps) {
  if (view.escalations.length === 0) return null;
  return (
    <section className="card" aria-labelledby="escalations-title" data-section="escalations">
      <h2 id="escalations-title">Escalations</h2>
      <ul className="plain-rows">
        {view.escalations.map((e) => (
          <li key={e.id}>
            {reasonLabel(e.reason_code)}, by {personLabel(e.escalated_by_user_id, userId)},{' '}
            <When iso={e.escalated_at} />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** What staff wrote about it; staff only. */
export function CaseNotes({ view, userId }: DetailsProps) {
  return (
    <section className="card" aria-labelledby="notes-title" data-section="notes">
      <h2 id="notes-title">Internal notes</h2>
      <p className="hint">Staff only. Never shown to the person the case is about.</p>
      {view.notes.length === 0 ? (
        <p className="nothing-yet">No note yet.</p>
      ) : (
        <ol className="plain-rows" data-testid="notes">
          {view.notes.map((n) => (
            <li key={n.id}>
              <p className="row-note">
                {personLabel(n.author_user_id, userId)}, <When iso={n.written_at} />
              </p>
              <p className="note-text">{n.body_text}</p>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

export function CaseActions({
  offer,
  context,
  staff,
  currentAssignee,
}: {
  readonly offer: CaseOffer;
  readonly context: CaseContext | undefined;
  readonly staff: CaseRead<readonly StaffMember[]>;
  readonly currentAssignee: string | undefined;
}) {
  if (context === undefined) return null;
  const any =
    offer.take || offer.assign || offer.escalate || offer.note || offer.resolve || offer.close;
  return (
    <section
      className="card deeds"
      aria-labelledby="case-actions-title"
      data-section="case-actions"
    >
      <h2 id="case-actions-title">Actions</h2>
      {any ? null : (
        <p className="nothing-yet">No action is open to you on this case in its current state.</p>
      )}
      {offer.take ? <TakeForm context={context} /> : null}
      {offer.assign ? (
        <AssignForm context={context} staff={staff} currentAssignee={currentAssignee} />
      ) : null}
      {offer.assignNeedsStaffRead ? (
        <p className="hint" data-testid="assign-needs-staff-read">
          Assigning the case to someone else needs the staff list, which your account cannot read.
        </p>
      ) : null}
      {offer.escalate ? <EscalateForm context={context} /> : null}
      {offer.note ? <NoteForm context={context} /> : null}
      {offer.resolve ? <ResolveForm context={context} /> : null}
      {offer.close ? <CloseForm context={context} /> : null}
    </section>
  );
}

/** Under the page head: the case is about an open incident (G-OPS-004-10 D-1). */
export function CaseUrgency({ view }: { readonly view: OpsCaseViewResponse }) {
  return isUrgent(view.case) ? (
    <p className="urgent-line">
      <UrgentMark />
    </p>
  ) : null;
}

export function CaseWorkspace({ caseId }: { readonly caseId: string }) {
  const { state, refresh: refreshCase, busy: caseBusy, offline } = useCase(caseId);
  // FIX-OPSW-011 D-1: the case's manual actions, read with the case and again with it
  const actions = useManualActions(caseId);
  // FIX-OPSW-004 D-3: the timeline, read with the case and again with it; it never gates an action
  const timeline = useTimeline(caseId);
  const busy = caseBusy || actions.busy;
  const refreshActions = actions.refresh;
  const refreshTimeline = timeline.read.refresh;
  // FIX-OPSW-013 D-1: the server's measure of the case's age, read with the case; never a gate
  const age = useCaseAge(caseId);
  const refreshAge = age.refresh;
  const refresh = useCallback(() => {
    refreshCase();
    refreshActions();
    refreshTimeline();
    refreshAge();
  }, [refreshCase, refreshActions, refreshTimeline, refreshAge]);
  const deps = useCaseDeps();
  // FIX-OPSW-014 D-8: the case's stream, opened once the first read answered; it only reads the
  // case and its manual actions again
  const openCaseStream = useCallback(
    (api: StreamingApiClient, onEvent: (event: StatusStreamEvent) => void) =>
      api.openStatusStream('streamOpsCaseEvents', { params: { caseId }, onEvent }),
    [caseId],
  );
  const live = useLiveRefresh({
    open: useStreamOpener(deps?.api, openCaseStream, state.phase === 'ready'),
    refresh,
    busy,
    route: '/ops/cases',
  });
  const shell = useShell();
  const { reporter, session, notices } = useServices();
  const [notice, setNotice] = useState<CaseRefusal | undefined>(undefined);
  const [done, setDone] = useState<DoneMessage | undefined>(undefined);

  useEffect(() => {
    reporter.report({ kind: 'funnel', name: 'case_opened', route: '/ops/cases' });
  }, [reporter]);

  const view = state.phase === 'ready' ? state.data : undefined;
  const queueId = view?.case.ops_queue_id ?? undefined;
  const offer =
    view === undefined ? NO_OFFER : caseOffer(view, shell.permissions ?? [], shell.userId);
  const staff = useStaff(offer.assign);
  const context: CaseContext | undefined =
    deps === undefined || view === undefined
      ? undefined
      : {
          deps,
          caseId,
          version: view.case.version,
          userId: shell.userId,
          onDone: (message) => {
            setNotice(undefined);
            setDone({ text: message });
            refresh();
          },
          onRefusal: (refusal) => {
            setDone(undefined);
            setNotice(refusal);
            if (refusal.effect === 'refetch') refresh();
            else if (refusal.effect === 'step_up') {
              // FIX-OPSW-011 D-5 (the dispatch takeover's way, FIX-MGMT-001 D10): the gate shows the
              // sign-in form in place; the draft store keeps what was picked, and the same step is
              // confirmed again after
              notices.raise('recent_sign_in_required');
              session.markExpired('recent_sign_in');
            }
          },
        };
  const readFailed =
    state.phase === 'failed' ||
    (state.phase === 'ready' && state.stale !== undefined) ||
    (actions.state.phase === 'ready' && actions.state.stale !== undefined);
  // actions wait for a failed re-read and a lost connection (D-4, A-43), and for a read in flight:
  // that one is `readingAgain`, because nothing has failed then and nobody may be told so
  const actionsOff = readFailed || offline;

  return (
    <>
      <PageHead
        title={`Case ${shortRef(caseId)}`}
        lead="Who holds the case, what was done, and what you can do next."
        back={
          queueId === undefined
            ? { href: '/ops', label: 'Back to the Operations home' }
            : { href: `/ops/queues/${queueId}`, label: 'Back to the queue' }
        }
        state={view === undefined ? undefined : caseStateLabel(view.case.state)}
      >
        <LiveStatus state={live.state} />
        <RefreshButton
          busy={busy}
          onRefresh={() => {
            shell.retryAccess?.();
            refresh();
            live.reconnect();
            if (offer.assign) staff.refresh();
          }}
        />
      </PageHead>
      {view === undefined ? null : <CaseUrgency view={view} />}
      {offline ? (
        <OfflineNotice>
          Every action is switched off; the case is read again when you are back online. What you
          typed is kept.
        </OfflineNotice>
      ) : null}
      {done === undefined ? null : <DoneHere message={done} settled={!busy} />}
      {notice === undefined ? null : (
        <CaseNotice refusal={notice} reads={{ failed: readFailed, running: busy }} />
      )}
      {state.phase === 'loading' ? <Loading>Reading the case.</Loading> : null}
      {state.phase === 'failed' ? <CaseNotice refusal={state.refusal} reads="unsaid" /> : null}
      {view === undefined ? null : (
        <>
          {state.phase === 'ready' && state.stale !== undefined ? (
            <CaseNotice refusal={state.stale} reads="unsaid" />
          ) : null}
          <div className="bench">
            <div className="bench-facts">
              <CaseFacts view={view} userId={shell.userId} />
              <CaseAgeSection age={age} />
              <CaseAssignments view={view} userId={shell.userId} />
            </div>
            <div className="bench-main">
              <CaseEscalations view={view} userId={shell.userId} />
              <CaseNotes view={view} userId={shell.userId} />
              <ShellContext.Provider
                value={{ ...shell, staleLists: actionsOff, readFailed, readingAgain: busy }}
              >
                {/* review M-1: a re-read that changes the version or the holder is a new set of panels, so a
                confirmation started on what was read before is dropped and never sent at the new
                version; typed drafts are in the draft store and stay */}
                <CaseActions
                  key={`${String(view.case.version)}:${view.current_assignment?.assignee_user_id ?? ''}`}
                  offer={offer}
                  context={context}
                  staff={staff}
                  currentAssignee={view.current_assignment?.assignee_user_id}
                />
                <ManualActionsSection
                  key={`actions:${String(view.case.version)}`}
                  view={view}
                  actions={actions}
                  context={context}
                  permissions={shell.permissions ?? []}
                />
              </ShellContext.Provider>
              <TimelineSection timeline={timeline} />
              {/* FIX-OPSW-012: administrators only; read on request, never with the case */}
              <AuditHistorySection
                deps={deps}
                view={view}
                actions={actions.state.phase === 'ready' ? actions.state.data : undefined}
                permissions={shell.permissions ?? []}
                userId={shell.userId}
                offline={offline}
                onRefusal={(refusal) => {
                  // review M-3: a sign-in the audit read asks for goes to the gate, as a command's does;
                  // nothing else about the case changes
                  if (refusal.effect === 'step_up') {
                    notices.raise('recent_sign_in_required');
                    session.markExpired('recent_sign_in');
                  }
                }}
              />
            </div>
          </div>
        </>
      )}
    </>
  );
}
