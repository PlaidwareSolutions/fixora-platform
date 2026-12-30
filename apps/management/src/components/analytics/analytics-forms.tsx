'use client';

import { When } from '@fixora/staff-shell';
import type { ScreenReads } from '@fixora/staff-shell';
import type {
  AnalyticsCatalogMetric,
  AnalyticsCatalogProjection,
  AnalyticsCatalogVersion,
  AnalyticsDisplayedValue,
  AnalyticsMetricDefinitionResponse,
  AnalyticsProjectionCommandResponse,
} from '@fixora/api-client';
import type { ReactNode } from 'react';

import { inSentence, plainEvent } from '../../lib/plain';
import {
  ANALYTICS_SCOPE,
  type AnalyticsResult,
  defineMetric,
  rebuildProjection,
} from '../../lib/analytics/analytics-api';
import { type AnalyticsRefusal, analyticsCopy } from '../../lib/analytics/refusals';
import {
  MAX_REASON_LENGTH,
  isShown,
  kindWords,
  metricWords,
  periodText,
  placeText,
  projectionStateWords,
  reasonProblem,
  recordedVersion,
  valueText,
} from '../../lib/analytics/rules';
import type { ManagementOperation } from '../../lib/commands/power-actions';
import type { ActionReportNames } from '../../lib/commands/use-action';
import { useDraft } from '../../lib/commands/use-draft';
import {
  Command,
  type FormContext as CommonFormContext,
  type Outcome,
  applied,
} from '../common/command';
import { OutcomeNotice } from '../common/outcome';
import { Empty, TableWrap } from '../common/screen';

/**
 * The shared parts of the analytics screens (FIX-MGMT-011 D-5 to D-8): the table of values, in
 * which a figure is the server's answer or the words of why it is withheld, and the two confirmed
 * commands. Each command states what it will change before "Confirm" (the FIX-MGMT-014 pattern) and
 * takes a reason, kept in the audit row. No form takes a metric key, an event, a threshold or a
 * target: a definition comes from the reviewed list only.
 */

/** The report names (OD-W8-26 A): closed action names only. */
export const ANALYTICS_REPORTS: ActionReportNames = Object.freeze({
  ok: 'analytics_changed',
  failed: 'analytics_action',
  route: '/manage/analytics',
});

export type AnalyticsFormContext = CommonFormContext<AnalyticsRefusal>;

export const REBUILD_LOSS_TEXT =
  'A rebuild deletes every stored count and figure and works them out again from the events the platform still holds. Events are held for 30 days, so any figure for an earlier period is gone for good.';

export function AnalyticsOutcomeView({
  outcome,
  reads,
}: {
  readonly outcome: Outcome<AnalyticsRefusal>;
  readonly reads: ScreenReads;
}) {
  return (
    <OutcomeNotice
      outcome={outcome}
      reads={reads}
      copyOf={(refusal) => analyticsCopy(refusal.id)}
    />
  );
}

/** What a version counts, in one sentence made of the events' own words. */
export function countsText(version: AnalyticsCatalogVersion): string {
  const list = (events: readonly string[]): string =>
    events.map((event) => inSentence(plainEvent(event))).join(', ');
  const over = version.denominator_events;
  return over === null
    ? `Counts: ${list(version.numerator_events)}.`
    : `Compares: ${list(version.numerator_events)}, with: ${list(over)}.`;
}

/** The events a version counts: read plainly, and as the registry names them. */
export function Events({ version }: { readonly version: AnalyticsCatalogVersion }) {
  const both = (nameOf: (event: string) => string): string => {
    const over = version.denominator_events;
    const list = (events: readonly string[]): string => events.map(nameOf).join(', ');
    return `${list(version.numerator_events)}${over === null ? '' : ` over ${list(over)}`}`;
  };
  return (
    <>
      {both(plainEvent)} <code className="raw">{both((event) => event)}</code>
    </>
  );
}

export interface ValueRow {
  readonly period_start: string;
  readonly period_end: string;
  readonly market_id: string | null;
  readonly service_region_id: string | null;
  readonly computed_at: string;
  readonly value: AnalyticsDisplayedValue;
  /** Present on a table of several metrics. */
  readonly metric_key?: string;
  readonly definition_version?: number;
}

/**
 * Values, newest period first as the server sent them. A figure is printed only when the server
 * marked it shown; otherwise the cell says why it is withheld. No total, average or percentage is
 * worked out here: a sum over shown cells could reveal a withheld one.
 */
export function ValueTable({
  testId,
  caption,
  rows,
  kindOf,
  cut,
}: {
  readonly testId: string;
  readonly caption: string;
  readonly rows: readonly ValueRow[];
  readonly kindOf: (row: ValueRow) => string;
  readonly cut: boolean;
}) {
  const withMetric = rows.some((row) => row.metric_key !== undefined);
  if (rows.length === 0) {
    return (
      <div data-testid={`${testId}-none`}>
        <Empty icon="chart" title="No figure is stored." />
      </div>
    );
  }
  return (
    <>
      <TableWrap stack label={caption}>
        <table data-testid={testId}>
          <caption>{caption}</caption>
          <thead>
            <tr>
              {withMetric ? <th scope="col">Metric</th> : null}
              <th scope="col">Period</th>
              <th scope="col">Place</th>
              <th scope="col">Figure</th>
              <th scope="col">Worked out</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const kind = kindOf(row);
              return (
                <tr
                  key={`${row.metric_key ?? ''}:${String(row.definition_version ?? '')}:${row.period_start}:${row.market_id ?? ''}:${row.service_region_id ?? ''}`}
                  data-shown={isShown(row.value, kind) ? 'yes' : 'no'}
                >
                  {withMetric ? (
                    <td data-label="Metric">
                      {metricWords(row.metric_key ?? '')}
                      {row.definition_version === undefined
                        ? ''
                        : `, version ${String(row.definition_version)}`}
                    </td>
                  ) : null}
                  <td data-label="Period">{periodText(row.period_start, row.period_end)}</td>
                  <td
                    data-label="Place"
                    title={row.service_region_id ?? row.market_id ?? undefined}
                  >
                    {placeText(row)}
                  </td>
                  <td data-label="Figure" data-testid="figure">
                    {valueText(row.value, kind)}
                  </td>
                  <td data-label="Worked out">
                    <When iso={row.computed_at} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </TableWrap>
      {cut ? (
        <p className="help" data-testid={`${testId}-more`}>
          Only the newest {String(rows.length)} are shown.
        </p>
      ) : null}
    </>
  );
}

function ReasonField({
  id,
  label,
  value,
  onChange,
}: {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
}) {
  // a field nobody typed in yet shows no error
  const shown = value === '' ? undefined : reasonProblem(value);
  return (
    <>
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        type="text"
        value={value}
        maxLength={MAX_REASON_LENGTH}
        autoComplete="off"
        spellCheck={false}
        aria-invalid={shown === undefined ? undefined : true}
        aria-describedby={shown === undefined ? undefined : `${id}-problem`}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      />
      {shown === undefined ? null : (
        <p className="field-error" id={`${id}-problem`}>
          {shown}
        </p>
      )}
    </>
  );
}

/** One command with a reason, kept in the draft store per record until it succeeds. */
function ReasonCommand<T>({
  context,
  id,
  scope,
  reportAs,
  title,
  operation,
  statement,
  send,
  done,
  reasonLabel,
}: {
  readonly context: AnalyticsFormContext;
  readonly id: string;
  /** The record the form belongs to: its reason is never carried to another record. */
  readonly scope: string;
  readonly reportAs: string;
  readonly title: string;
  readonly operation: ManagementOperation;
  readonly statement: ReactNode;
  readonly send: (reason: string) => Promise<AnalyticsResult<T>>;
  readonly done: (data: T) => { readonly title: string; readonly detail: string };
  readonly reasonLabel: string;
}) {
  const [reason, setReason, resetReason] = useDraft(`${ANALYTICS_SCOPE}:${id}:reason:${scope}`);
  return (
    <Command<T, AnalyticsRefusal>
      context={context}
      reports={ANALYTICS_REPORTS}
      id={id}
      reportAs={reportAs}
      operation={operation}
      reason={reason}
      title={title}
      level={3}
      statement={statement}
      valid={reasonProblem(reason) === undefined}
      send={() => send(reason)}
      done={(data, replayed) => {
        resetReason();
        const shown = done(data);
        return {
          title: shown.title,
          detail: (
            <p>
              {shown.detail}
              {applied(replayed)}
            </p>
          ),
        };
      }}
    >
      <ReasonField id={`${id}-reason`} label={reasonLabel} value={reason} onChange={setReason} />
    </Command>
  );
}

/**
 * Record the next listed version of a metric (D-7; a power action). Nothing is typed but the
 * reason: the meaning is the reviewed list's, shown here before it is recorded.
 */
export function DefineForm({
  context,
  metric,
  next,
}: {
  readonly context: AnalyticsFormContext;
  readonly metric: AnalyticsCatalogMetric;
  readonly next: AnalyticsCatalogVersion;
}) {
  const recorded = recordedVersion(metric)?.definition_version;
  return (
    <ReasonCommand<AnalyticsMetricDefinitionResponse>
      context={context}
      id="define-metric"
      scope={`${metric.metric_key}:${String(next.definition_version)}`}
      reportAs="define_analytics_metric"
      operation="defineAnalyticsMetric"
      title={`Start using version ${String(next.definition_version)}`}
      reasonLabel="Reason to start using this version"
      statement={
        <>
          <p data-testid="define-stated">
            This puts into use version {String(next.definition_version)} of{' '}
            <q>{metricWords(metric.metric_key)}</q> from the reviewed list:{' '}
            {kindWords(next.value_kind).toLowerCase()}, <Events version={next} />.
          </p>
          <p>
            A version in use is never edited or removed. The scheduled calculation works out its
            figures, only while the counts are up to date, for each closed day the platform still
            holds events for
            {recorded === undefined
              ? '.'
              : `. The figures of version ${String(recorded)} are kept, and this page then shows those of the new version only.`}
          </p>
        </>
      }
      send={(reason) => defineMetric(context.deps, metric.metric_key, recorded, reason)}
      done={(data) => ({
        title: 'The version is in use',
        detail: `Version ${String(data.metric_definition.definition_version)} of ${metricWords(data.metric_definition.metric_key)} is in use. Its figures are worked out by the scheduled calculation while the counts are up to date.`,
      })}
    />
  );
}

/** Start a rebuild (D-8; a power action) of the counts read at their version. */
export function RebuildForm({
  context,
  projection,
  onStarted,
}: {
  readonly context: AnalyticsFormContext;
  readonly projection: AnalyticsCatalogProjection & { readonly version: number };
  /** The server has deleted the figures: the screen stops showing the ones it read (review m-5). */
  readonly onStarted: () => void;
}) {
  return (
    <ReasonCommand<AnalyticsProjectionCommandResponse>
      context={context}
      id="rebuild-projection"
      scope={projection.projection_key}
      reportAs="rebuild_analytics_projection"
      operation="rebuildAnalyticsProjection"
      title="Rebuild the counts"
      reasonLabel="Reason to rebuild the counts"
      statement={
        <>
          <p data-testid="rebuild-stated">
            This starts a rebuild of the counts, which are now{' '}
            {projectionStateWords(projection.state).toLowerCase()}. {REBUILD_LOSS_TEXT}
          </p>
          <p>
            While the rebuild runs no figure is shown on any analytics page. It cannot be stopped
            from here.
          </p>
        </>
      }
      send={(reason) =>
        rebuildProjection(
          context.deps,
          { projection_key: projection.projection_key, version: projection.version },
          reason,
        )
      }
      done={(data) => {
        onStarted();
        return {
          title: 'The rebuild was started',
          detail: `The counts are now ${projectionStateWords(data.projection.state).toLowerCase()}. No figure is shown until the rebuild ends.`,
        };
      }}
    />
  );
}
