'use client';

import type {
  AnalyticsCatalogProjection,
  AnalyticsDashboardProjectionResponse,
} from '@fixora/api-client';
import { StateView } from '@fixora/staff-shell';
import Link from 'next/link';
import { useEffect, useState } from 'react';

import { holds } from '../../lib/access';
import { type AnalyticsView, readAnalytics } from '../../lib/analytics/analytics-api';
import { type AnalyticsRefusal, analyticsCopy } from '../../lib/analytics/refusals';
import {
  PROJECTION_REBUILD_PERMISSION,
  at,
  kindWords,
  mayRebuild,
  metricWords,
  minimumText,
  nextVersion,
  projectionStateWords,
  recordedVersion,
  sourceWords,
} from '../../lib/analytics/rules';
import { useServices } from '../../lib/app-context';
import { useCommandDeps } from '../../lib/commands/use-command-deps';
import { useReadWhenActionsReturn, useScreenRead } from '../../lib/commands/use-screen-read';
import { useShell } from '../../lib/shell-context';
import type { Outcome } from '../common/command';
import { RefusalNotice } from '../common/refusal-notice';
import { Changes, Reading, ScreenHead, TableWrap } from '../common/screen';
import {
  type AnalyticsFormContext,
  AnalyticsOutcomeView,
  Events,
  RebuildForm,
  ValueTable,
} from './analytics-forms';

/**
 * `/manage/analytics` (FIX-MGMT-011 D-1): what the platform measures, whether its counts are up to
 * date, and the newest figures across the metrics, each as the server shows or withholds it. The
 * counts can be rebuilt from here. One metric opens on its own page. No person, no household and
 * nothing finer than a service region is read or shown (D-10).
 */

const ROUTE = '/manage/analytics';
const REPORT = Object.freeze({ name: 'analytics_load_failed', route: ROUTE });

function Counts({
  projection,
  board,
  context,
  canRebuild,
  kindOf,
  cleared,
  onStarted,
}: {
  readonly projection: AnalyticsCatalogProjection;
  readonly board: AnalyticsDashboardProjectionResponse | undefined;
  readonly context: AnalyticsFormContext | undefined;
  readonly canRebuild: boolean;
  readonly kindOf: (metricKey: string, version: number | undefined) => string;
  /** A rebuild was started from this read: its figures are deleted on the server (review m-5). */
  readonly cleared: boolean;
  readonly onStarted: () => void;
}) {
  // the read of the counts themselves is the newer of the two
  const state = board?.state ?? projection.state;
  const version = board?.version ?? projection.version;
  const changed = board?.state_changed_at ?? projection.state_changed_at;
  return (
    <section aria-labelledby="analytics-counts" data-testid="counts" data-state={state ?? 'NONE'}>
      <h2 id="analytics-counts">The counts</h2>
      <p className="help">
        Every figure is worked out from one set of counts of recorded events. A figure is shown only
        while those counts are up to date.
      </p>
      <dl className="pairs">
        <div>
          <dt>State</dt>
          <dd data-testid="counts-state">{projectionStateWords(state)}</dd>
        </div>
        <div>
          <dt>Since</dt>
          <dd>{at(changed)}</dd>
        </div>
      </dl>
      {cleared ? (
        <p className="notice" data-testid="counts-cleared">
          A rebuild was started: the figures read before it are no longer shown.
        </p>
      ) : board === undefined ? null : board.served_as_current ? (
        <ValueTable
          testId="newest-figures"
          caption="The newest figures of every metric, newest period first"
          rows={board.values}
          kindOf={(row) => kindOf(row.metric_key ?? '', row.definition_version)}
          cut={board.has_more}
        />
      ) : (
        <p className="notice" data-testid="counts-not-current">
          No figure is shown while the counts are {projectionStateWords(state).toLowerCase()}.
          {state === 'STALE'
            ? ' They stay out of date until they are rebuilt: an event arrived late for a day already worked out.'
            : ''}
        </p>
      )}
      {context === undefined ||
      cleared ||
      !canRebuild ||
      !mayRebuild(state) ||
      version === null ? null : (
        <Changes label="Change the counts">
          <RebuildForm
            context={context}
            projection={{ ...projection, state, version }}
            onStarted={onStarted}
          />
        </Changes>
      )}
    </section>
  );
}

function Metrics({ view }: { readonly view: AnalyticsView }) {
  return (
    <section aria-labelledby="analytics-metrics">
      <h2 id="analytics-metrics">What is measured</h2>
      <p className="help">
        The reviewed list of metrics. Each counts recorded events only; none has a target, a band or
        a colour, and none counts people or households.
      </p>
      <TableWrap stack label="What is measured">
        <table data-testid="metrics">
          <caption>Metrics on the reviewed list</caption>
          <thead>
            <tr>
              <th scope="col">Metric</th>
              <th scope="col">Kind</th>
              <th scope="col">Events counted</th>
              <th scope="col">Named in</th>
              <th scope="col">Recorded</th>
            </tr>
          </thead>
          <tbody>
            {view.catalog.metrics.map((metric) => {
              const recorded = recordedVersion(metric);
              const shown = recorded ?? metric.versions.at(-1);
              return (
                <tr
                  key={metric.metric_key}
                  data-metric={metric.metric_key}
                  data-recorded={recorded === undefined ? 'no' : 'yes'}
                >
                  <th scope="row">
                    <Link href={`${ROUTE}/${metric.metric_key}`}>
                      {metricWords(metric.metric_key)}
                    </Link>
                  </th>
                  <td data-label="Kind">
                    {shown === undefined ? '' : kindWords(shown.value_kind)}
                  </td>
                  <td data-label="Events counted">
                    {shown === undefined ? '' : <Events version={shown} />}
                  </td>
                  <td data-label="Named in">{sourceWords(metric.source)}</td>
                  <td data-label="Recorded">
                    {recorded === undefined
                      ? 'Not recorded: it has no figures yet'
                      : `Version ${String(recorded.definition_version)}, ${at(recorded.defined_at)}`}
                    {recorded !== undefined && nextVersion(metric) !== undefined
                      ? '. A newer listed version is not recorded.'
                      : ''}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </TableWrap>
    </section>
  );
}

export function AnalyticsScreen() {
  const deps = useCommandDeps();
  const shell = useShell();
  const { reporter } = useServices();
  const { state, refresh, reading } = useScreenRead<AnalyticsView, AnalyticsRefusal>(
    readAnalytics,
    REPORT,
  );
  const [outcome, setOutcome] = useState<Outcome<AnalyticsRefusal> | undefined>(undefined);
  const [blocked, setBlocked] = useState<AnalyticsRefusal | undefined>(undefined);
  // the read a rebuild was started from; a newer read is a new object and shows what it holds
  const [rebuiltFrom, setRebuiltFrom] = useState<AnalyticsView | undefined>(undefined);

  useEffect(() => {
    reporter.report({ kind: 'funnel', name: 'analytics_opened', route: ROUTE });
  }, [reporter]);
  useReadWhenActionsReturn(shell.actionsAllowed, refresh);

  const readRefusal =
    state.phase === 'failed' ? state.refusal : state.phase === 'ready' ? state.stale : undefined;
  const secondFactor =
    blocked ?? (readRefusal?.effect === 'second_factor' ? readRefusal : undefined);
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

  const context: AnalyticsFormContext | undefined =
    deps === undefined || !shell.actionsAllowed
      ? undefined
      : {
          deps,
          blocked:
            state.phase === 'ready' && state.stale !== undefined
              ? 'stale'
              : reading
                ? 'reading'
                : undefined,
          onOutcome: setOutcome,
          refresh,
          onBlock: setBlocked,
        };
  const canRebuild = holds(shell.permissions, PROJECTION_REBUILD_PERMISSION);
  const view = state.phase === 'ready' ? state.data : undefined;
  const kindOf = (metricKey: string, version: number | undefined): string =>
    view?.catalog.metrics
      .find((metric) => metric.metric_key === metricKey)
      ?.versions.find((candidate) => candidate.definition_version === version)?.value_kind ?? '';

  return (
    <>
      <ScreenHead
        title="Analytics"
        lead="What the platform measures, and whether its counts are up to date."
        again={{ label: 'Read the analytics again', onClick: refresh, disabled: reading }}
        aboutTitle="When a figure is shown"
        about={
          view === undefined ? undefined : (
            <p data-testid="minimum">{minimumText(view.catalog.minimum_group_size)}</p>
          )
        }
      />
      {outcome === undefined ? null : <AnalyticsOutcomeView outcome={outcome} />}
      {state.phase === 'loading' ? <Reading>Reading the analytics.</Reading> : null}
      {state.phase === 'failed' ? (
        <RefusalNotice
          id={state.refusal.id}
          copy={analyticsCopy(state.refusal.id)}
          reference={state.refusal.reference}
        />
      ) : null}
      {state.phase === 'ready' && state.stale !== undefined ? (
        <RefusalNotice
          id={state.stale.id}
          copy={{
            title: 'The analytics could not be read again',
            body: 'What is shown may be out of date, so every change is switched off until a read succeeds.',
          }}
          reference={state.stale.reference}
        />
      ) : null}
      {view === undefined ? null : (
        <>
          {view.catalog.projections.map((projection) => (
            <Counts
              key={projection.projection_key}
              projection={projection}
              board={view.boards.find(
                (board) => board.projection_key === projection.projection_key,
              )}
              context={context}
              canRebuild={canRebuild}
              kindOf={kindOf}
              cleared={rebuiltFrom === view}
              onStarted={() => {
                setRebuiltFrom(view);
              }}
            />
          ))}
          <Metrics view={view} />
        </>
      )}
    </>
  );
}
