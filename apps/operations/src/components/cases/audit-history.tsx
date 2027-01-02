'use client';

import { MoreButton, ReadButton, plainAction } from '@fixora/staff-shell';
import type { OpsCaseViewResponse, OpsManualActionHistoryResponse } from '@fixora/api-client';
import { useState } from 'react';

import { useServices } from '../../lib/app-context';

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
import { readableCode } from '../../lib/words';
import { shortRef } from '../review/labels';
import { CaseNotice } from './case-notice';
import { Cell, Coded, Loading, Records, When } from '../blocks';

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
      /** When the first page shown was read, by this browser's clock (review L-4). */
      readonly readAt: string;
    };

/** A read that threw instead of answering: shown as the service being unavailable. */
const THREW: CaseRefusal = Object.freeze({ id: 'unavailable', effect: 'retry', reference: '' });

function actorText(row: AuditRow, userId: string | undefined): string {
  const type = shownField(row, 'actor_type');
  const id = shownField(row, 'actor_id');
  if (row.withheld.includes('actor_id') || row.actor_id === null) return `${type} (${id})`;
  return `${type} ${shortRef(row.actor_id)}${row.actor_id === userId ? ' (you)' : ''}`;
}

/** What was done, in words as Management says it, with the recorded name beside it. */
function ActionText({ row }: { readonly row: AuditRow }) {
  if (row.withheld.includes('action') || row.action === null) {
    return <code>{shownField(row, 'action')}</code>;
  }
  return <Coded code={row.action} words={plainAction(row.action)} />;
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
    <Records
      label="Records of the audit trail"
      caption={caption}
      columns={['When', 'Action', 'By', 'Also recorded', 'Reference']}
      testId="audit-rows"
    >
      {rows.map((row) => (
        <tr role="row" key={row.audit_id} data-audit={row.audit_id}>
          <Cell label="When">
            <When iso={row.occurred_at} seconds />
          </Cell>
          <Cell label="Action">
            <ActionText row={row} />
          </Cell>
          <Cell label="By">{actorText(row, userId)}</Cell>
          <Cell label="Also recorded">{recordedParts(row)}</Cell>
          <Cell label="Reference">
            <code title={row.audit_id}>{shortRef(row.audit_id)}</code>
          </Cell>
        </tr>
      ))}
    </Records>
  );
}

export function AuditTrail({
  deps,
  subject,
  label,
  userId,
  offline,
  onRefusal,
}: {
  readonly deps: CaseDeps;
  readonly subject: AuditSubject;
  /** What the trail is about, in the screen's words ("this case"). */
  readonly label: string;
  readonly userId: string | undefined;
  readonly offline: boolean;
  /** A refusal of a read, for the workspace's sign-in handling (review M-3). */
  readonly onRefusal: (refusal: CaseRefusal) => void;
}) {
  const { reporter } = useServices();
  const [state, setState] = useState<TrailState>({ phase: 'idle' });
  const busy = state.phase === 'reading' || (state.phase === 'shown' && state.reading);

  /** A refused read: reported by its id only, and handed to the workspace (review M-3). */
  const refused = (refusal: CaseRefusal): void => {
    reporter.report({
      kind: 'error',
      name: 'audit_trail_load_failed',
      route: '/ops/cases',
      state: refusal.id,
      correlationId: refusal.reference,
    });
    onRefusal(refusal);
  };

  const readFirst = (): void => {
    if (busy) return;
    // review L-7: a failed "read again" keeps what is shown and says so
    const kept = state.phase === 'shown' ? state : undefined;
    setState(
      kept === undefined ? { phase: 'reading' } : { ...kept, reading: true, refusal: undefined },
    );
    const failed = (refusal: CaseRefusal): TrailState => {
      refused(refusal);
      return kept === undefined
        ? { phase: 'failed', refusal }
        : { ...kept, reading: false, refusal };
    };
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
                readAt: new Date().toISOString(),
              }
            : failed(answer.refusal),
        (): TrailState => failed(THREW),
      )
      .then(setState);
  };

  const readOlder = (): void => {
    if (state.phase !== 'shown' || state.nextAfter === null || state.reading) return;
    const { rows, nextAfter, readAt } = state;
    setState({ ...state, reading: true, refusal: undefined });
    const failed = (refusal: CaseRefusal): TrailState => {
      refused(refusal);
      return { phase: 'shown', rows, nextAfter, reading: false, refusal, readAt };
    };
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
                readAt,
              }
            : failed(answer.refusal),
        (): TrailState => failed(THREW),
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
        <ReadButton reading={busy} off={offline} onPress={readFirst}>
          {state.phase === 'idle' || state.phase === 'reading'
            ? `Show the audit trail of ${label}`
            : `Read the audit trail of ${label} again`}
        </ReadButton>
      </p>
      {state.phase === 'reading' ? <Loading>Reading the audit trail.</Loading> : null}
      {state.phase === 'failed' ? (
        <CaseNotice
          refusal={state.refusal}
          reads="unsaid"
          withAction={state.refusal.effect === 'second_factor'}
        />
      ) : null}
      {state.phase === 'shown' ? (
        <>
          {state.rows.length === 0 ? (
            <p className="help" role="status" data-testid="audit-empty">
              No audit record is held under {label}&apos;s own reference.
            </p>
          ) : (
            <>
              <AuditRows
                rows={state.rows}
                userId={userId}
                caption={`The audit trail of ${label}, newest first`}
              />
              <p className="help" role="status" data-testid="audit-count">
                {state.rows.length === 1
                  ? '1 record shown'
                  : `${String(state.rows.length)} records shown`}
                {state.nextAfter === null ? '; that is all' : '; older records follow'}, as read at{' '}
                <When iso={state.readAt} seconds />.
              </p>
            </>
          )}
          {state.refusal === undefined ? null : (
            <CaseNotice
              refusal={state.refusal}
              reads="unsaid"
              withAction={state.refusal.effect === 'second_factor'}
            />
          )}
          <MoreButton
            more={state.nextAfter !== null}
            reading={busy}
            failed={state.refusal !== undefined}
            off={offline}
            counted
            onMore={readOlder}
          >
            {state.reading ? `Reading older records of ${label}` : `Show older records of ${label}`}
          </MoreButton>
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
  onRefusal,
}: {
  readonly deps: CaseDeps | undefined;
  readonly view: OpsCaseViewResponse;
  /** The case's manual actions as last read; undefined while they are not known. */
  readonly actions: OpsManualActionHistoryResponse | undefined;
  readonly permissions: readonly string[];
  readonly userId: string | undefined;
  readonly offline: boolean;
  readonly onRefusal: (refusal: CaseRefusal) => void;
}) {
  // AC-1: without the key (or before the calls can be made) the section is absent
  if (deps === undefined || !canReadAudit(permissions)) return null;
  const c = view.case;
  const subjectType = subjectAuditType(c.subject_type);
  return (
    <section className="card" aria-labelledby="audit-title" data-section="audit">
      <h2 id="audit-title">Audit history</h2>
      <p className="hint">
        Who did what, and when. Administrators only; every time you read it is recorded too.
      </p>
      <details className="support">
        <summary>What is in it, and what is not</summary>
        <p className="hint">
          A trail holds the records written under that case, record or action itself, including each
          time staff opened the case. Records written under a related record (a credential, a
          review) are not in it. Reasons and before and after details are not shown here.
        </p>
      </details>
      <h3>The case</h3>
      <AuditTrail
        key={`case:${c.id}`}
        deps={deps}
        subject={{ resourceType: CASE_AUDIT_TYPE, resourceId: c.id }}
        label="this case"
        userId={userId}
        offline={offline}
        onRefusal={onRefusal}
      />
      <h3>
        The record the case is about ({readableCode(c.subject_type)}{' '}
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
          onRefusal={onRefusal}
        />
      )}
      {actions === undefined || actions.manual_actions.length === 0 ? null : (
        <>
          <h3>Manual actions</h3>
          <ul className="plain-rows">
            {actions.manual_actions.map((a) => (
              <li key={a.id}>
                <AuditTrail
                  deps={deps}
                  subject={{ resourceType: MANUAL_ACTION_AUDIT_TYPE, resourceId: a.id }}
                  label={`manual action ${shortRef(a.id)}`}
                  userId={userId}
                  offline={offline}
                  onRefusal={onRefusal}
                />
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
