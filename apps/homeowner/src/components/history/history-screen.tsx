'use client';

import { isUuid } from '@fixora/api-client';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';

import { useServices } from '../../lib/app-context';
import { type HistoryView, loadServiceHistory } from '../../lib/history/load';
import { keptServiceHistory } from '../../lib/offline/kept-reads';
import { useKeptRead, useRetainKept } from '../../lib/offline/use-kept-read';
import { HISTORY_WORDS } from '../../lib/history/words';
import { statesEmpty } from '../../lib/history/read';
import { useRevalidatingLoad } from '../../lib/property-dashboard/use-revalidating-load';
import { chooseView, pickerItems } from '../../lib/property-dashboard/views';
import { ROUTES } from '../../lib/routes';
import { PropertyPicker } from '../property/property-views';
import { KeptReadPanel } from '../offline/kept-read-view';
import { Protected } from '../protected';
import { StateView } from '../state-view';
import { Tile } from '../tile';
import { HistoryList, HistoryStale, HistoryUnreadable } from './history-view';

/**
 * The service-history screen (FIX-HO-015 plan D-10 to D-18): `/history?property=` for one home, the
 * home picker without one. The list is the server's read (D-11): component state only, refetched on
 * return, `online` and retry, dropped on 403, 404 and sign-out; nothing is cached or stored
 * (FIX-HO-019 keeps only the display text of the list on the device, `lib/offline/kept-reads.ts`, under OD-W7-20 A). The client holds no rule: who sees which entry is the server's
 * (OD-W7-09 placeholder C, in the query), and the screen shows what it answers.
 */

/** D-17: one funnel event per shown list, its state a closed code; no id, trade or text. */
function useViewedReport(view: HistoryView | undefined): void {
  const { reporter } = useServices();
  const state =
    view?.kind !== 'list'
      ? undefined
      : statesEmpty(view.entries.length, view.more)
        ? 'empty'
        : 'entries';
  useEffect(() => {
    if (state === undefined) return;
    reporter.report({
      kind: 'funnel',
      name: 'service_history_viewed',
      route: window.location.pathname,
      state,
    });
  }, [state, reporter]);
}

function HistoryScreen({ propertyId }: { readonly propertyId: string }) {
  const { api } = useServices();
  const [pages, setPages] = useState(1);
  const { state, retry } = useRevalidatingLoad(
    (correlationId, signal) => loadServiceHistory(api, propertyId, pages, correlationId, signal),
    `history:${propertyId}:${String(pages)}`,
  );
  useViewedReport(state.phase === 'success' ? state.data : undefined);
  // FIX-HO-019 D-6: the history text kept on this device, while the server has not answered or cannot be reached
  const kept = useKeptRead('history', propertyId, state, (view: HistoryView, at: number) =>
    view.kind === 'list' ? keptServiceHistory(propertyId, view, at) : undefined,
  );
  const back = (
    <p className="foot-links">
      <Link href={ROUTES.propertyFor(propertyId)}>{HISTORY_WORDS.backToHome}</Link>
    </p>
  );
  if (kept !== undefined) {
    return (
      <>
        <KeptReadPanel page={kept.page} mode={kept.mode} onRetry={retry} />
        {kept.mode === 'checking' ? <StateView state="loading" /> : null}
        {back}
      </>
    );
  }
  if (state.phase === 'loading' || state.phase === 'pending') return <StateView state="loading" />;
  if (state.phase === 'error') {
    return (
      <>
        <StateView state={state.state} reference={state.failure.correlationId} onRetry={retry} />
        {back}
      </>
    );
  }
  const view = state.data;
  return (
    <>
      <p className="lead">{HISTORY_WORDS.pageIntro}</p>
      {state.stale ? <HistoryStale onRetry={retry} /> : null}
      {view.kind === 'unreadable' ? (
        <HistoryUnreadable onRetry={retry} />
      ) : (
        <HistoryList
          entries={view.entries}
          zone={view.zone}
          more={view.more}
          onOlder={() => {
            setPages((value) => value + 1);
          }}
        />
      )}
      {back}
    </>
  );
}

function ChooseHome() {
  const { api } = useServices();
  const { state, retry } = useRevalidatingLoad(
    (correlationId) => api.call('listProperties', { correlationId }),
    'history-homes',
  );
  useRetainKept(state);
  if (state.phase === 'loading' || state.phase === 'pending') return <StateView state="loading" />;
  if (state.phase === 'error') {
    return (
      <StateView state={state.state} reference={state.failure.correlationId} onRetry={retry} />
    );
  }
  const choice = chooseView(state.data.properties, null);
  if (choice.kind === 'twin') return <HistoryScreen propertyId={choice.propertyId} />;
  if (choice.kind === 'empty') {
    return (
      <section className="empty">
        <span aria-hidden="true" className="icon-chip" data-icon="property" />
        <p>{HISTORY_WORDS.noHomes}</p>
        <p>
          <Link href={ROUTES.propertyOnboarding} className="button">
            {HISTORY_WORDS.addHome}
          </Link>
        </p>
      </section>
    );
  }
  return (
    <>
      <p className="lead">{HISTORY_WORDS.chooseHome}</p>
      <PropertyPicker items={pickerItems(state.data.properties)} hrefFor={ROUTES.historyFor} />
    </>
  );
}

function HistoryHome() {
  const selected = useSearchParams().get('property');
  return (
    <>
      <h1>{HISTORY_WORDS.pageHeading}</h1>
      {selected === null ? (
        <ChooseHome />
      ) : isUuid(selected) ? (
        <HistoryScreen propertyId={selected} />
      ) : (
        <StateView state="not_found" />
      )}
    </>
  );
}

/** `/history?property=` (FIX-HO-015 Primary Flow 1). */
export function ServiceHistoryPage() {
  return (
    <Protected>
      <Suspense fallback={<StateView state="loading" />}>
        <HistoryHome />
      </Suspense>
    </Protected>
  );
}

/** The property dashboard's link to the history of the home (D-10). */
export function HistoryLink({ propertyId }: { readonly propertyId: string }) {
  return (
    <Tile
      href={ROUTES.historyFor(propertyId)}
      icon="history"
      title={HISTORY_WORDS.linkFromDashboard}
      testId="history-link"
    />
  );
}
