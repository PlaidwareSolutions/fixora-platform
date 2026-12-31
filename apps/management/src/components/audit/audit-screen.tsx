'use client';

import {
  TwiceNote,
  clockText,
  twiceText,
  utcText,
  MoreButton,
  oncePerPress,
} from '@fixora/staff-shell';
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
  isUnfiltered,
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
import { plainAction, plainName } from '../../lib/plain';
import { dayText } from '../../lib/when';
import { useShell } from '../../lib/shell-context';
import { MAX_REASON_LENGTH, reasonProblem } from '../../lib/users/rules';
import { Command, type FormContext, type Outcome } from '../common/command';
import { RefusalNotice } from '../common/refusal-notice';
import { Codes, Empty, Reading, ScreenHead } from '../common/screen';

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

/** The time of day of an entry, to the second; its day is the heading over it. */
const timeOf = (instant: string): string => clockText(instant, { seconds: true });

function Summary({ label, value }: { readonly label: string; readonly value: unknown }) {
  return (
    <div className="wide">
      <dt>{label}</dt>
      <dd>
        {value === null ? (
          'none recorded'
        ) : (
          <pre className="summary">{JSON.stringify(value, null, 2)}</pre>
        )}
      </dd>
    </div>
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
      <h5 id={headingId} ref={heading} tabIndex={-1}>
        What this entry recorded
      </h5>
      <dl className="pairs">
        <div className="wide">
          <dt>Reason</dt>
          <dd>{data.reason ?? 'none recorded'}</dd>
        </div>
        <Summary label="State before" value={data.before_summary} />
        <Summary label="State after" value={data.after_summary} />
      </dl>
      <div className="actions">
        <button type="button" className="secondary" onClick={onHide}>
          Hide what was revealed
        </button>
      </div>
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
        <RefusalNotice
          id={refusal.id}
          copy={auditCopy(refusal.id)}
          reference={refusal.reference}
          sent
        />
      )}
      <Command<RevealedAuditEventResponse, AuditRefusal>
        context={rowContext}
        reports={AUDIT_REPORTS}
        id={id}
        reportAs="reveal_audit_row"
        operation="revealAuditEvent"
        reason={reason}
        title="Reveal what this entry recorded"
        level={5}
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
      ? undefined
      : (AREA_LABEL[event.resource_type] ?? plainName(event.resource_type));
  return (
    <li data-audit={event.audit_id}>
      <time dateTime={event.occurred_at} title={utcText(event.occurred_at)}>
        {timeOf(event.occurred_at)}
      </time>
      <div className="row-text">
        <h4 className="row-title">
          {event.action === null ? 'An action not shown' : plainAction(event.action)}
        </h4>
        <p className="row-note">
          By{' '}
          {actor === undefined || event.actor_id === null ? (
            (event.actor_type ?? 'someone not shown')
          ) : (
            <Link href={actor} title={event.actor_id}>
              Account {shortId(event.actor_id)}
            </Link>
          )}
          {area === undefined ? null : `, on ${area}`}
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
          . Recorded with it: {parts.length === 0 ? 'no reason and no summary' : parts.join(', ')}.
        </p>
        {event.withheld.length === 0 ? null : (
          <p className="help" data-testid={`withheld-${event.audit_id}`}>
            Not shown, because the stored value is not in a form that can be shown:{' '}
            {event.withheld.join(', ')}.
          </p>
        )}
        {event.action === null ? null : (
          <Codes
            title="Code of this action"
            items={[{ name: plainAction(event.action), code: event.action }]}
          />
        )}
        {context === undefined || !canReveal || parts.length === 0 ? null : (
          <RevealForm event={event} context={context} />
        )}
      </div>
    </li>
  );
}

/** The entries under the day they were recorded on, in the server's order. */
function byDay(events: readonly AuditEvent[]): readonly [string, readonly AuditEvent[]][] {
  const days: [string, AuditEvent[]][] = [];
  for (const event of events) {
    const day = dayText(event.occurred_at);
    const last = days.at(-1);
    if (last?.[0] === day) last[1].push(event);
    else days.push([day, [event]]);
  }
  return days;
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
      {next === undefined && refusal === undefined ? <Reading>Reading the history.</Reading> : null}
      {next === undefined ? null : events.length === 0 ? (
        <div data-testid="no-entries">
          <Empty icon="history" title="No entry matches.">
            {isUnfiltered(filter) ? undefined : 'Change or clear the filter above.'}
          </Empty>
        </div>
      ) : (
        <div role="group" aria-label="Audit entries, newest first">
          {byDay(events).map(([day, entries]) => (
            <section key={entries[0]?.audit_id ?? day} aria-label={day}>
              <h3 className="day">{day}</h3>
              <ol className="rows timeline">
                {entries.map((event) => (
                  <Entry
                    key={event.audit_id}
                    event={event}
                    context={context}
                    canReveal={canReveal}
                  />
                ))}
              </ol>
            </section>
          ))}
        </div>
      )}
      <MoreButton
        more={typeof next === 'string'}
        reading={busy}
        failed={refusal !== undefined}
        onMore={() => {
          if (typeof next === 'string') more(next);
        }}
      >
        Show older entries
      </MoreButton>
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
      'aria-describedby':
        problem !== undefined
          ? `filter-${key}-problem`
          : twiceText(draft[key]) === undefined
            ? undefined
            : `filter-${key}-twice`,
    } as const;
  };
  const problemOf = (key: 'actorId' | 'fromLocal' | 'beforeLocal') => {
    const problem = problems[key];
    return problem === undefined ? (
      <TwiceNote value={draft[key]} id={`filter-${key}-twice`} />
    ) : (
      <p className="field-error" id={`filter-${key}-problem`}>
        {problem}
      </p>
    );
  };
  return (
    <form
      onKeyDown={oncePerPress}
      className="card"
      onSubmit={onSubmit}
      aria-labelledby="filter-heading"
    >
      <h2 id="filter-heading">Filter</h2>
      <div className="fields four">
        <div>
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
        </div>
        <div>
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
        </div>
        <div>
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
        </div>
        <div>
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
        </div>
      </div>
      <div className="actions">
        <button type="submit" disabled={Object.keys(problems).length > 0}>
          Show the history
        </button>
        <button
          type="button"
          className="secondary"
          onClick={() => {
            setDraft(EMPTY_DRAFT);
            onApply(NO_FILTER);
          }}
        >
          Clear the filter
        </button>
      </div>
    </form>
  );
}

export function AuditScreen() {
  const deps = useCommandDeps();
  const shell = useShell();
  const { reporter } = useServices();
  const [filter, setFilter] = useState<AuditFilter>(NO_FILTER);
  const [blocked, setBlocked] = useState<AuditRefusal | undefined>(undefined);
  const entries = useRef<HTMLHeadingElement>(null);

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
      <ScreenHead
        title="Audit history"
        lead="The changes and lookups the server recorded, newest first."
        guard="Reading this history is recorded, and so is every reveal."
        aboutTitle="What an entry shows"
        about={
          <p data-testid="audit-rules">
            Each entry shows who acted, on which record and when, and whether a reason and before
            and after summaries were recorded. Their text is shown only when you reveal one entry,
            with a reason.
          </p>
        }
      />
      <FilterForm
        onApply={(next) => {
          setFilter(next);
          // the answer is below the filter, on a phone out of sight
          entries.current?.focus({ preventScroll: true });
          entries.current?.scrollIntoView({ block: 'start' });
        }}
      />
      <section aria-labelledby="entries-heading">
        <h2 id="entries-heading" ref={entries} tabIndex={-1}>
          Entries
        </h2>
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
