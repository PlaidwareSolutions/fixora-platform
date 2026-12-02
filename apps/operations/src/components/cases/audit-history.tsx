'use client';

import type { OpsCaseViewResponse, OpsManualActionHistoryResponse } from '@fixora/api-client';
import { useState } from 'react';

import { AUDIT_EVENT_READ_PERMISSION } from '../../lib/access';
import {
  type AuditRow,
  type AuditSubject,
  CASE_AUDIT_TYPE,
  MANUAL_ACTION_AUDIT_TYPE,
  appendAuditPage,
  readAuditTrail,
  recordedParts,
  shownField,
  subjectAuditType,
} from '../../lib/cases/audit-history';
import type { CaseDeps } from '../../lib/cases/case-api';
import type { CaseRefusal } from '../../lib/cases/refusals';
import { shortRef, when } from '../review/labels';
import { CaseNotice } from './case-notice';

/**
 * The audit trails of the case workspace (FIX-OPSW-012 D-1 to D-5; OD-W8-08 A): the case's own
 * trail, each manual action's and the trail of the record the case concerns. Administrators only:
 * without `audit-event.read` the section is absent and nothing is sent. Every read is audited by the
 * server, so each trail is read when asked for and never with the case. Rows are the server's
 * answer, newest first; the reason and the summaries are never in it (only whether they are
 * recorded). The section changes nothing and never switches a case action on or off.
 */

type TrailState =
  | { readonly phase: 'idle' }
  | { readonly phase: 'reading' }
  | { readonly phase: 'failed'; readonly refusal: CaseRefusal }
  | {
      readonly phase: 'shown';
      readonly rows: readonly AuditRow[];
      readonly nextAfter: string | null;
      readonly reading: boolean;
      readonly refusal: CaseRefusal | undefined;
    };

/** A read that threw instead of answering: shown as the service being unavailable. */
const THREW: CaseRefusal = Object.freeze({ id: 'unavailable', effect: 'retry', reference: '' });

function actorText(row: AuditRow, userId: string | undefined): string {
  const type = shownField(row, 'actor_type');
  const id = shownField(row, 'actor_id');
  if (row.withheld.includes('actor_id') || row.actor_id === null) return `${type} (${id})`;
  return `${type} ${shortRef(row.actor_id)}${row.actor_id === userId ? ' (you)' : ''}`;
}

export function AuditRows({
  rows,
  userId,
  caption,
}: {
  readonly rows: readonly AuditRow[];
  readonly userId: string | undefined;
  readonly caption: string;
}) {
  return (
    <table data-testid="audit-rows">
      <caption>{caption}</caption>
      <thead>
        <tr>
          <th scope="col">When</th>
          <th scope="col">Action</th>
          <th scope="col">By</th>
          <th scope="col">Also recorded</th>
          <th scope="col">Reference</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.audit_id} data-audit={row.audit_id}>
            <td>{when(row.occurred_at)}</td>
            <td>
              <code>{shownField(row, 'action')}</code>
            </td>
            <td>{actorText(row, userId)}</td>
            <td>{recordedParts(row)}</td>
            <td>
              <code title={row.audit_id}>{shortRef(row.audit_id)}</code>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function AuditTrail({
  deps,
  subject,
  label,
  userId,
  offline,
}: {
  readonly deps: CaseDeps;
  readonly subject: AuditSubject;
  /** What the trail is about, in the screen's words ("this case"). */
  readonly label: string;
  readonly userId: string | undefined;
  readonly offline: boolean;
}) {
  const [state, setState] = useState<TrailState>({ phase: 'idle' });
  const busy = state.phase === 'reading' || (state.phase === 'shown' && state.reading);

  const readFirst = (): void => {
    setState({ phase: 'reading' });
    void readAuditTrail(deps, subject)
      .then(
        (answer): TrailState =>
          answer.ok
            ? {
                phase: 'shown',
                rows: answer.data.audit_events,
                nextAfter: answer.data.next_after,
                reading: false,
                refusal: undefined,
              }
            : { phase: 'failed', refusal: answer.refusal },
        (): TrailState => ({ phase: 'failed', refusal: THREW }),
      )
      .then(setState);
  };

  const readOlder = (): void => {
    if (state.phase !== 'shown' || state.nextAfter === null || state.reading) return;
    const { rows, nextAfter } = state;
    setState({ ...state, reading: true, refusal: undefined });
    void readAuditTrail(deps, subject, nextAfter)
      .then(
        (answer): TrailState =>
          answer.ok
            ? {
                phase: 'shown',
                rows: appendAuditPage(rows, answer.data.audit_events),
                nextAfter: answer.data.next_after,
                reading: false,
                refusal: undefined,
              }
            : { phase: 'shown', rows, nextAfter, reading: false, refusal: answer.refusal },
        (): TrailState => ({ phase: 'shown', rows, nextAfter, reading: false, refusal: THREW }),
      )
      .then(setState);
  };

  return (
    <div
      data-audit-trail={`${subject.resourceType}:${subject.resourceId}`}
      aria-busy={busy}
      className="audit-trail"
    >
      <p>
        <button type="button" disabled={busy || offline} onClick={readFirst}>
          {state.phase === 'idle' || state.phase === 'reading'
            ? `Show the audit trail of ${label}`
            : `Read the audit trail of ${label} again`}
        </button>
      </p>
      {state.phase === 'reading' ? <p role="status">Reading the audit trail.</p> : null}
      {state.phase === 'failed' ? <CaseNotice refusal={state.refusal} withAction={false} /> : null}
      {state.phase === 'shown' ? (
        <>
          {state.rows.length === 0 ? (
            <p role="status" data-testid="audit-empty">
              No audit record names {label}.
            </p>
          ) : (
            <>
              <AuditRows
                rows={state.rows}
                userId={userId}
                caption={`The audit trail of ${label}, newest first, as the server holds it`}
              />
              <p role="status" data-testid="audit-count">
                {state.rows.length === 1
                  ? '1 record shown'
                  : `${String(state.rows.length)} records shown`}
                {state.nextAfter === null ? '; that is all.' : '; older records follow.'}
              </p>
            </>
          )}
          {state.refusal === undefined ? null : (
            <CaseNotice refusal={state.refusal} withAction={false} />
          )}
          {state.nextAfter === null ? null : (
            <button type="button" disabled={busy || offline} onClick={readOlder}>
              {state.reading ? 'Reading older records' : 'Show older records'}
            </button>
          )}
        </>
      ) : null}
    </div>
  );
}

/** True when the person's list holds the audit read's key (presentation only). */
export const canReadAudit = (permissions: readonly string[]): boolean =>
  permissions.includes(AUDIT_EVENT_READ_PERMISSION);

export function AuditHistorySection({
  deps,
  view,
  actions,
  permissions,
  userId,
  offline,
}: {
  readonly deps: CaseDeps | undefined;
  readonly view: OpsCaseViewResponse;
  /** The case's manual actions as last read; undefined while they are not known. */
  readonly actions: OpsManualActionHistoryResponse | undefined;
  readonly permissions: readonly string[];
  readonly userId: string | undefined;
  readonly offline: boolean;
}) {
  // AC-1: without the key (or before the calls can be made) the section is absent
  if (deps === undefined || !canReadAudit(permissions)) return null;
  const c = view.case;
  const subjectType = subjectAuditType(c.subject_type);
  return (
    <section aria-labelledby="audit-title" data-section="audit">
      <h2 id="audit-title">Audit history</h2>
      <p className="hint">
        Administrators only. Each trail is read when you ask for it, and every read is itself
        recorded. Reasons and before and after details are not shown here.
      </p>
      <h3>The case</h3>
      <AuditTrail
        key={`case:${c.id}`}
        deps={deps}
        subject={{ resourceType: CASE_AUDIT_TYPE, resourceId: c.id }}
        label="this case"
        userId={userId}
        offline={offline}
      />
      <h3>
        The record the case is about (<code>{c.subject_type}</code>{' '}
        <code>{shortRef(c.subject_id)}</code>)
      </h3>
      {subjectType === null ? (
        <p data-testid="audit-no-subject-trail">
          No audit trail can be asked for this kind of record.
        </p>
      ) : (
        <AuditTrail
          key={`subject:${c.subject_id}`}
          deps={deps}
          subject={{ resourceType: subjectType, resourceId: c.subject_id }}
          label="the record"
          userId={userId}
          offline={offline}
        />
      )}
      {actions === undefined || actions.manual_actions.length === 0 ? null : (
        <>
          <h3>Manual actions</h3>
          <ul>
            {actions.manual_actions.map((a) => (
              <li key={a.id}>
                <AuditTrail
                  deps={deps}
                  subject={{ resourceType: MANUAL_ACTION_AUDIT_TYPE, resourceId: a.id }}
                  label={`manual action ${shortRef(a.id)}`}
                  userId={userId}
                  offline={offline}
                />
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
