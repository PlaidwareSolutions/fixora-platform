'use client';

import type { AuditEventListResponse, RevealedAuditEventResponse } from '@fixora/api-client';
import { StateView } from '@fixora/staff-shell';
import Link from 'next/link';
import { type SyntheticEvent, useCallback, useEffect, useRef, useState } from 'react';

import { holds } from '../../lib/access';
import { useServices } from '../../lib/app-context';
import { type AuditResult, readAuditEvents, revealAuditEvent } from '../../lib/audit/audit-api';
import { type AuditRefusal, auditCopy } from '../../lib/audit/refusals';
import {
  AREA_LABEL,
  AUDIT_AREAS,
  AUDIT_EVENT_REVEAL_PERMISSION,
  type AuditArea,
  type AuditEvent,
  type AuditFilter,
  type AuditFilterDraft,
  NO_FILTER,
  actorLink,
  filterOf,
  filterProblems,
  recordLink,
  recordedParts,
  shortId,
} from '../../lib/audit/rules';
import type { ActionReportNames } from '../../lib/commands/use-action';
import { useCommandDeps } from '../../lib/commands/use-command-deps';
import { useDraft } from '../../lib/commands/use-draft';
import { useShell } from '../../lib/shell-context';
import { MAX_REASON_LENGTH, reasonProblem } from '../../lib/users/rules';
import { Command, type FormContext, type Outcome } from '../common/command';
import { NotForRealData } from '../common/not-for-real-data';
import { RefusalNotice } from '../common/refusal-notice';

/**
 * `/manage/audit` (FIX-MGMT-013 D-1 to D-6): the history of administrative changes from the audit
 * read of FIX-PLAT-009, newest first, filtered by area, by the account that acted and by time, page
 * by page. Every entry is the server's (AC-2): its identifiers, action, record and time, and whether
 * a reason and before and after summaries were recorded. Their text is shown only on a per-entry
 * reveal (founder round 31, OD-PLAT-009-01 A): a power action with a reason, recorded by the server
 * with the revealer and the reason but never the text; the text is shown once in this component and
 * kept nowhere (not in the draft store, a report or a log). Every read and every reveal writes its own
 * audit row on the server (OD-W8-08 A).
 */

const LIST_ROUTE = '/manage/audit';

/** The report names (OD-W8-26 A; specification section 15): closed names, never an id or a reason. */
export const AUDIT_REPORTS: ActionReportNames = Object.freeze({
  ok: 'audit_row_revealed',
  failed: 'audit_action',
  route: LIST_ROUTE,
});

const EMPTY_DRAFT: AuditFilterDraft = Object.freeze({
  area: '',
  actorId: '',
  fromLocal: '',
  beforeLocal: '',
});

const when = (instant: string): string => `${instant.slice(0, 10)} ${instant.slice(11, 19)} UTC`;

function Summary({ label, value }: { readonly label: string; readonly value: unknown }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>
        {value === null ? (
          'none recorded'
        ) : (
          <pre className="summary">{JSON.stringify(value, null, 2)}</pre>
        )}
      </dd>
    </>
  );
}

function Revealed({
  data,
  onHide,
}: {
  readonly data: RevealedAuditEventResponse;
  readonly onHide: () => void;
}) {
  // focus moves to the heading, so the text is read when the person goes on, not announced at once
  // from a live region (it can be long and hold personal details)
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  const headingId = `revealed-${data.audit_id}`;
  return (
    <section className="notice-box" aria-labelledby={headingId} data-testid="revealed">
      <h4 id={headingId} ref={heading} tabIndex={-1}>
        What this entry recorded
      </h4>
      <dl>
        <dt>Reason</dt>
        <dd>{data.reason ?? 'none recorded'}</dd>
        <Summary label="State before" value={data.before_summary} />
        <Summary label="State after" value={data.after_summary} />
      </dl>
      <button type="button" onClick={onHide}>
        Hide what was revealed
      </button>
    </section>
  );
}

/** One entry's reveal (D-4, D-5): the reason is drafted; the text shown lives in this state only. */
function RevealForm({
  event,
  context,
}: {
  readonly event: AuditEvent;
  readonly context: FormContext<AuditRefusal>;
}) {
  const id = `reveal-${event.audit_id}`;
  const [reason, setReason, resetReason] = useDraft(`audit:reveal:${event.audit_id}:reason`);
  const [shown, setShown] = useState<RevealedAuditEventResponse | undefined>(undefined);
  const [refusal, setRefusal] = useState<AuditRefusal | undefined>(undefined);
  const problem = reason === '' ? undefined : reasonProblem(reason);
  const rowContext: FormContext<AuditRefusal> = {
    ...context,
    onOutcome: (outcome: Outcome<AuditRefusal>) => {
      if (outcome.kind === 'refused') setRefusal(outcome.refusal);
    },
    // nothing to read again: a reveal changes no entry, and a list read writes its own audit row
    refresh: () => undefined,
  };
  if (shown !== undefined) {
    return (
      <Revealed
        data={shown}
        onHide={() => {
          setShown(undefined);
        }}
      />
    );
  }
  return (
    <>
      {refusal === undefined ? null : (
        <RefusalNotice id={refusal.id} copy={auditCopy(refusal.id)} reference={refusal.reference} />
      )}
      <Command<RevealedAuditEventResponse, AuditRefusal>
        context={rowContext}
        reports={AUDIT_REPORTS}
        id={id}
        reportAs="reveal_audit_row"
        operation="revealAuditEvent"
        reason={reason}
        title="Reveal what this entry recorded"
        level={4}
        statement={
          <p>
            This shows the reason and the before and after summaries recorded with this entry, which
            can hold personal details, with the reason{' '}
            <q data-testid={`${id}-reason-text`}>{reason}</q>. The reveal is recorded with your name
            and the reason, never with the text shown. The text is shown once here and kept nowhere.
          </p>
        }
        valid={reasonProblem(reason) === undefined}
        send={() => {
          setRefusal(undefined);
          return revealAuditEvent(context.deps, event.audit_id, reason);
        }}
        done={(data) => {
          resetReason();
          setShown(data);
          return { title: 'Revealed', detail: '' };
        }}
      >
        <label htmlFor={`${id}-reason`}>Reason to see what this entry recorded</label>
        <input
          id={`${id}-reason`}
          value={reason}
          maxLength={MAX_REASON_LENGTH}
          autoComplete="off"
          aria-invalid={problem === undefined ? undefined : true}
          aria-describedby={problem === undefined ? undefined : `${id}-reason-problem`}
          onChange={(change) => {
            setReason(change.target.value);
          }}
        />
        {problem === undefined ? null : (
          <p className="field-error" id={`${id}-reason-problem`}>
            {problem}
          </p>
        )}
      </Command>
    </>
  );
}

function Entry({
  event,
  context,
  canReveal,
}: {
  readonly event: AuditEvent;
  readonly context: FormContext<AuditRefusal> | undefined;
  readonly canReveal: boolean;
}) {
  const record = recordLink(event.resource_type, event.resource_id);
  const actor = actorLink(event.actor_type, event.actor_id);
  const parts = recordedParts(event);
  const area =
    event.resource_type === null
      ? 'no record'
      : (AREA_LABEL[event.resource_type] ?? event.resource_type);
  return (
    <li data-audit={event.audit_id}>
      <h3>{event.action ?? 'an action not shown'}</h3>
      <dl>
        <dt>When</dt>
        <dd>
          <time dateTime={event.occurred_at}>{when(event.occurred_at)}</time>
        </dd>
        <dt>Who</dt>
        <dd>
          {actor === undefined || event.actor_id === null ? (
            (event.actor_type ?? 'not shown')
          ) : (
            <Link href={actor} title={event.actor_id}>
              Account {shortId(event.actor_id)}
            </Link>
          )}
        </dd>
        <dt>Record</dt>
        <dd>
          {area}
          {event.resource_id === null ? null : (
            <>
              {' '}
              <span title={event.resource_id}>{shortId(event.resource_id)}</span>
            </>
          )}
          {record === undefined ? null : (
            <>
              {' '}
              (<Link href={record}>open where it is managed</Link>)
            </>
          )}
        </dd>
        <dt>Recorded with it</dt>
        <dd>{parts.length === 0 ? 'no reason and no summary' : parts.join(', ')}</dd>
      </dl>
      {event.withheld.length === 0 ? null : (
        <p className="notice" data-testid={`withheld-${event.audit_id}`}>
          Not shown, because the stored value is not in a form that can be shown:{' '}
          {event.withheld.join(', ')}.
        </p>
      )}
      {context === undefined || !canReveal || parts.length === 0 ? null : (
        <RevealForm event={event} context={context} />
      )}
    </li>
  );
}

/** One filtered history, read page by page; a new filter is a new list (keyed by it). */
function AuditList({
  filter,
  context,
  canReveal,
  onBlock,
}: {
  readonly filter: AuditFilter;
  readonly context: FormContext<AuditRefusal> | undefined;
  readonly canReveal: boolean;
  readonly onBlock: (refusal: AuditRefusal) => void;
}) {
  const deps = useCommandDeps();
  const { reporter } = useServices();
  const [events, setEvents] = useState<readonly AuditEvent[]>([]);
  const [next, setNext] = useState<string | null | undefined>(undefined);
  const [refusal, setRefusal] = useState<AuditRefusal | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const show = useCallback(
    (result: AuditResult<AuditEventListResponse>, after: string | undefined): void => {
      setBusy(false);
      if (!result.ok) {
        // a failed read is reported as the other screens' reads are (FIX-MGMT-015 D-5; section 20)
        reporter.report({
          kind: 'error',
          name: 'audit_load_failed',
          route: LIST_ROUTE,
          state: result.refusal.id,
          correlationId: result.refusal.reference,
        });
        if (result.refusal.effect === 'second_factor') onBlock(result.refusal);
        setRefusal(result.refusal);
        return;
      }
      setRefusal(undefined);
      setEvents((now) =>
        after === undefined ? result.data.audit_events : [...now, ...result.data.audit_events],
      );
      setNext(result.data.next_after);
    },
    [onBlock, reporter],
  );
  // each first-page read starts a new generation: an answer of an older one (a first page or a
  // "show older entries" still in flight when the filter was applied again) is dropped
  const generation = useRef(0);
  useEffect(() => {
    if (deps === undefined) return;
    const mine = ++generation.current;
    void readAuditEvents(deps, filter, undefined).then((result) => {
      if (mine === generation.current) show(result, undefined);
    });
    return () => {
      generation.current += 1;
    };
  }, [deps, filter, show]);
  const more = (after: string): void => {
    if (deps === undefined) return;
    const mine = generation.current;
    setBusy(true);
    void readAuditEvents(deps, filter, after).then((result) => {
      if (mine === generation.current) show(result, after);
    });
  };
  return (
    <div data-testid="audit-list">
      {refusal === undefined ? null : (
        <RefusalNotice id={refusal.id} copy={auditCopy(refusal.id)} reference={refusal.reference} />
      )}
      {next === undefined && refusal === undefined ? (
        <p role="status">Reading the history.</p>
      ) : null}
      {next === undefined ? null : events.length === 0 ? (
        <p data-testid="no-entries">No entry matches.</p>
      ) : (
        <ol className="audit-entries" aria-label="Audit entries, newest first">
          {events.map((event) => (
            <Entry key={event.audit_id} event={event} context={context} canReveal={canReveal} />
          ))}
        </ol>
      )}
      {typeof next === 'string' ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            more(next);
          }}
        >
          Show older entries
        </button>
      ) : null}
    </div>
  );
}

function FilterForm({ onApply }: { readonly onApply: (filter: AuditFilter) => void }) {
  const [draft, setDraft] = useState<AuditFilterDraft>(EMPTY_DRAFT);
  const problems = filterProblems(draft);
  const set = (change: Partial<AuditFilterDraft>): void => {
    setDraft((now) => ({ ...now, ...change }));
  };
  const onSubmit = (event: SyntheticEvent): void => {
    event.preventDefault();
    const filter = filterOf(draft);
    if (filter !== undefined) onApply(filter);
  };
  const field = (key: 'actorId' | 'fromLocal' | 'beforeLocal') => {
    const problem = problems[key];
    return {
      'aria-invalid': problem === undefined ? undefined : true,
      'aria-describedby': problem === undefined ? undefined : `filter-${key}-problem`,
    } as const;
  };
  const problemOf = (key: 'actorId' | 'fromLocal' | 'beforeLocal') => {
    const problem = problems[key];
    return problem === undefined ? null : (
      <p className="field-error" id={`filter-${key}-problem`}>
        {problem}
      </p>
    );
  };
  return (
    <form onSubmit={onSubmit} aria-labelledby="filter-heading">
      <h2 id="filter-heading">Filter</h2>
      <label htmlFor="filter-area">Area</label>
      <select
        id="filter-area"
        value={draft.area}
        onChange={(change) => {
          set({ area: change.target.value as AuditArea });
        }}
      >
        {AUDIT_AREAS.map((area) => (
          <option key={area.code} value={area.code}>
            {area.label}
          </option>
        ))}
      </select>
      <label htmlFor="filter-actor">Changed by (account identifier)</label>
      <input
        id="filter-actor"
        value={draft.actorId}
        autoComplete="off"
        spellCheck={false}
        maxLength={36}
        {...field('actorId')}
        onChange={(change) => {
          set({ actorId: change.target.value });
        }}
      />
      {problemOf('actorId')}
      <label htmlFor="filter-from">From (your local time)</label>
      <input
        id="filter-from"
        type="datetime-local"
        value={draft.fromLocal}
        {...field('fromLocal')}
        onChange={(change) => {
          set({ fromLocal: change.target.value });
        }}
      />
      {problemOf('fromLocal')}
      <label htmlFor="filter-before">Before (your local time)</label>
      <input
        id="filter-before"
        type="datetime-local"
        value={draft.beforeLocal}
        {...field('beforeLocal')}
        onChange={(change) => {
          set({ beforeLocal: change.target.value });
        }}
      />
      {problemOf('beforeLocal')}
      <button type="submit" disabled={Object.keys(problems).length > 0}>
        Show the history
      </button>
      <button
        type="button"
        onClick={() => {
          setDraft(EMPTY_DRAFT);
          onApply(NO_FILTER);
        }}
      >
        Clear the filter
      </button>
    </form>
  );
}

export function AuditScreen() {
  const deps = useCommandDeps();
  const shell = useShell();
  const { reporter } = useServices();
  const [filter, setFilter] = useState<AuditFilter>(NO_FILTER);
  const [blocked, setBlocked] = useState<AuditRefusal | undefined>(undefined);

  useEffect(() => {
    reporter.report({ kind: 'funnel', name: 'audit_history_viewed', route: LIST_ROUTE });
  }, [reporter]);

  if (blocked !== undefined) {
    return (
      <>
        <StateView state="second_factor_required" reference={blocked.reference} />
        {shell.retryAccess === undefined ? null : (
          <button type="button" onClick={shell.retryAccess}>
            Enter the code
          </button>
        )}
      </>
    );
  }

  const context: FormContext<AuditRefusal> | undefined =
    deps === undefined || !shell.actionsAllowed
      ? undefined
      : {
          deps,
          blocked: undefined,
          onOutcome: () => undefined,
          refresh: () => undefined,
          onBlock: setBlocked,
        };

  return (
    <>
      <h1>Audit history</h1>
      <NotForRealData />
      <p className="notice" data-testid="audit-rules">
        Administrative changes as the server recorded them, newest first. Each entry shows who
        acted, on which record and when, and whether a reason and before and after summaries were
        recorded. Their text is shown only when you reveal one entry, with a reason; the reveal is
        recorded. Reading this history is recorded too.
      </p>
      <FilterForm onApply={setFilter} />
      <section aria-labelledby="entries-heading">
        <h2 id="entries-heading">Entries</h2>
        <AuditList
          key={`${filter.area}|${filter.actorId}|${filter.from}|${filter.before}`}
          filter={filter}
          context={context}
          canReveal={holds(shell.permissions, AUDIT_EVENT_REVEAL_PERMISSION)}
          onBlock={setBlocked}
        />
      </section>
    </>
  );
}
