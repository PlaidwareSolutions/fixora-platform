'use client';

import { PageTitle, StateView } from '@fixora/staff-shell';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';

import { holds } from '../../lib/access';
import { type MetricView, readMetric } from '../../lib/analytics/analytics-api';
import { type AnalyticsRefusal, analyticsCopy } from '../../lib/analytics/refusals';
import {
  METRIC_DEFINE_PERMISSION,
  at,
  kindWords,
  metricKeyOf,
  metricWords,
  ownMetricWords,
  minimumText,
  nextVersion,
  sourceWords,
} from '../../lib/analytics/rules';
import { useServices } from '../../lib/app-context';
import type { CommandDeps } from '../../lib/commands/command-api';
import { useCommandDeps } from '../../lib/commands/use-command-deps';
import { useReadWhenActionsReturn, useScreenRead } from '../../lib/commands/use-screen-read';
import { useShell } from '../../lib/shell-context';
import type { Outcome } from '../common/command';
import { RefusalNotice } from '../common/refusal-notice';
import { Changes, Reading, ScreenHead, TableWrap } from '../common/screen';
import {
  type AnalyticsFormContext,
  AnalyticsOutcomeView,
  DefineForm,
  Events,
  ValueTable,
} from './analytics-forms';

/**
 * `/manage/analytics/{metricKey}` (FIX-MGMT-011 D-1): one metric of the reviewed list with every
 * listed version, its figures by period and its figures per service region, each as the server
 * shows or withholds it (D-5, D-6), and the command that records its next listed version (D-7).
 * Nothing is read about a metric with no recorded version, and nothing at all for a key the list
 * does not hold.
 */

const ROUTE = '/manage/analytics';
const REPORT = Object.freeze({ name: 'analytics_metric_load_failed', route: ROUTE });

/** The path's key, or the words of a path that is not one. Keyed, so another metric starts fresh. */
export function MetricRoute({ raw }: { readonly raw: string }) {
  const metricKey = metricKeyOf(raw);
  if (metricKey === undefined) {
    return (
      <section className="empty">
        <span className="icon-chip" data-icon="search" aria-hidden="true" />
        <PageTitle name="That is not a metric link" />
        <h1>That is not a metric link</h1>
        <p>The address may be mistyped or cut short.</p>
        <div className="actions">
          <Link className="button" href={ROUTE}>
            All analytics
          </Link>
        </div>
      </section>
    );
  }
  return <MetricScreen key={metricKey} metricKey={metricKey} />;
}

export function MetricScreen({ metricKey }: { readonly metricKey: string }) {
  const deps = useCommandDeps();
  const shell = useShell();
  const { reporter } = useServices();
  const read = useCallback(
    (commandDeps: CommandDeps) => readMetric(commandDeps, metricKey),
    [metricKey],
  );
  const { state, refresh, reading } = useScreenRead<MetricView, AnalyticsRefusal>(read, REPORT);
  const [outcome, setOutcome] = useState<Outcome<AnalyticsRefusal> | undefined>(undefined);
  const [blocked, setBlocked] = useState<AnalyticsRefusal | undefined>(undefined);

  useEffect(() => {
    reporter.report({ kind: 'funnel', name: 'analytics_metric_opened', route: ROUTE });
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
  const canDefine = holds(shell.permissions, METRIC_DEFINE_PERMISSION);
  const view = state.phase === 'ready' ? state.data : undefined;
  const entry = view?.entry;
  const next = entry === undefined ? undefined : nextVersion(entry);
  const metric = view?.metric;
  const density = view?.density;

  return (
    <>
      <ScreenHead
        back={{ href: ROUTE, label: 'All analytics' }}
        kind={entry === undefined ? undefined : 'Metric'}
        // known at the move where it can be: that is when a screen reader is told the page's name
        title={
          entry === undefined
            ? (ownMetricWords(metricKey) ?? 'Metric')
            : metricWords(entry.metric_key)
        }
        code={entry?.metric_key}
        lead="What it counts, its figures by period and by service region."
        again={{ what: 'the metric', onClick: refresh, reading }}
        aboutTitle="When a figure is shown"
        about={
          entry === undefined ? undefined : (
            <p data-testid="minimum">{minimumText(view?.minimumGroupSize ?? null)}</p>
          )
        }
      />
      {outcome === undefined ? null : (
        <AnalyticsOutcomeView
          outcome={outcome}
          reads={{ failed: readRefusal !== undefined, running: reading }}
        />
      )}
      {state.phase === 'loading' ? <Reading>Reading the metric.</Reading> : null}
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
            title: 'The metric could not be read again',
            body: 'What is shown may be out of date, so every change is switched off until a read succeeds.',
          }}
          reference={state.stale.reference}
        />
      ) : null}
      {view === undefined ? null : entry === undefined ? (
        <p className="notice" data-testid="metric-not-listed">
          That is not a metric on the reviewed list. Nothing was read for it.
        </p>
      ) : (
        <>
          <section aria-labelledby="metric-versions">
            <h2 id="metric-versions">Versions</h2>
            <p className="help">
              Named in: {sourceWords(entry.source)}. A changed meaning is a new version; one in use
              is never edited.
            </p>
            <TableWrap stack label="Versions on the reviewed list">
              <table data-testid="versions">
                <caption>Versions on the reviewed list</caption>
                <thead>
                  <tr>
                    <th scope="col">Version</th>
                    <th scope="col">Kind</th>
                    <th scope="col">Events counted</th>
                    <th scope="col">In use since</th>
                  </tr>
                </thead>
                <tbody>
                  {entry.versions.map((version) => (
                    <tr
                      key={version.definition_version}
                      data-recorded={version.defined_at === null ? 'no' : 'yes'}
                    >
                      <th scope="row" data-label="Version">
                        {String(version.definition_version)}
                      </th>
                      <td data-label="Kind">{kindWords(version.value_kind)}</td>
                      <td data-label="Events counted">
                        <Events version={version} />
                      </td>
                      <td data-label="In use since">
                        {version.defined_at === null ? 'Not in use' : at(version.defined_at)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
            {context === undefined || !canDefine || next === undefined ? null : (
              <Changes label="Start using a version">
                <DefineForm
                  key={next.definition_version}
                  context={context}
                  metric={entry}
                  next={next}
                />
              </Changes>
            )}
          </section>
          {metric === undefined || density === undefined ? (
            <p className="notice" data-testid="metric-not-recorded">
              No version of this metric is in use yet, so it has no figures and none was asked for.
            </p>
          ) : (
            <>
              <section aria-labelledby="metric-figures">
                <h2 id="metric-figures">Figures of version {String(metric.definition_version)}</h2>
                <ValueTable
                  testId="figures"
                  caption="Figures by period and place, newest period first"
                  rows={metric.values}
                  kindOf={() => metric.value_kind}
                  cut={metric.has_more}
                />
              </section>
              <section aria-labelledby="metric-regions">
                <h2 id="metric-regions">By service region</h2>
                <p className="help">
                  A service region is the finest place a figure exists for. There is none per ZIP
                  code, community or address.
                </p>
                <ValueTable
                  testId="regions"
                  caption={`Figures of version ${String(density.definition_version)} per service region, newest period first`}
                  rows={density.regions}
                  kindOf={() => metric.value_kind}
                  cut={density.has_more}
                />
              </section>
            </>
          )}
        </>
      )}
    </>
  );
}
