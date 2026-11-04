'use client';

import {
  type ApiFailure,
  type ApiResult,
  type EquipmentDetailResponse,
  type EquipmentListResponse,
  type FactResponse,
  type PropertyTwinResponse,
  isUuid,
} from '@fixora/api-client';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';

import { useServices } from '../../lib/app-context';
import { isExpiredAnswer } from '../../lib/commands';
import { waitForPropertyAccess } from '../../lib/property/grant-wait';
import { propertyStores } from '../../lib/property/stores';
import { factDetail, historyView } from '../../lib/property-dashboard/fact-detail';
import type { DataState } from '../../lib/property-dashboard/revalidating-load';
import { useRevalidatingLoad } from '../../lib/property-dashboard/use-revalidating-load';
import {
  chooseView,
  groupFacts,
  pickerItems,
  provenanceReports,
} from '../../lib/property-dashboard/views';
import { ROUTES } from '../../lib/routes';
import { Protected } from '../protected';
import { StateView } from '../state-view';
import { FactHistory, FactList } from './fact-list';
import {
  EmptyTwin,
  EquipmentTable,
  PendingAccess,
  PropertyPicker,
  PropertySummary,
  StaleNotice,
} from './property-views';

/** The property screens (FIX-HO-003 D1, D2, D6 to D8): thin glue over the presentational components. */

function BackToHomes() {
  return (
    <p>
      <Link href={ROUTES.property}>Back to your homes</Link>
    </p>
  );
}

/** Renders the non-success states of a load; returns null when the data should be shown. */
function Gate<T>({
  state,
  retry,
  onRecheck,
  waiting = false,
  children,
}: {
  readonly state: DataState<T>;
  readonly retry: () => void;
  readonly onRecheck?: () => void;
  /** True for a property this tab just created: the first load is the bounded access wait (D7). */
  readonly waiting?: boolean;
  readonly children: (data: T, stale: boolean) => React.ReactNode;
}) {
  if (state.phase === 'loading') {
    return waiting ? <PendingAccess waiting /> : <StateView state="loading" />;
  }
  if (state.phase === 'pending')
    return <PendingAccess waiting={false} onRecheck={onRecheck ?? retry} />;
  if (state.phase === 'error') {
    return (
      <>
        <StateView state={state.state} reference={state.failure.correlationId} onRetry={retry} />
        <BackToHomes />
      </>
    );
  }
  return (
    <>
      {state.stale ? <StaleNotice onRetry={retry} /> : null}
      {children(state.data, state.stale)}
    </>
  );
}

function useParam(name: string): string | null {
  return useSearchParams().get(name);
}

function useDropOnRevoke(propertyId: string, state: DataState<unknown>): void {
  const { session } = useServices();
  useEffect(() => {
    if (state.phase === 'error' && (state.state === 'not_found' || state.state === 'forbidden')) {
      propertyStores(session).recentCreation.remove(propertyId);
    }
  }, [state, propertyId, session]);
}

/** Reads a property resource through the bounded 404 wait (only for an id this tab created). */
function useGatedRead<T>(
  propertyId: string,
  key: string,
  read: (correlationId: string) => Promise<ApiResult<T>>,
) {
  const { session } = useServices();
  const expectGrant = propertyStores(session).recentCreation.has(propertyId);
  const loaded = useRevalidatingLoad<T>(async (correlationId, signal) => {
    // wait only for an id this tab created; any other 404 is final at once (D7)
    const outcome = await waitForPropertyAccess(() => read(correlationId), { expectGrant, signal });
    switch (outcome.kind) {
      case 'ready':
        return { ok: true, data: outcome.data };
      case 'pending':
      case 'aborted':
        return 'pending';
      default:
        return outcome.result;
    }
  }, key);
  return { ...loaded, waiting: expectGrant };
}

function useViewedReports(
  facts: readonly FactResponse[],
  marketId: string | null,
  event: string,
): void {
  const { reporter } = useServices();
  useEffect(() => {
    const route = window.location.pathname;
    reporter.report({
      kind: 'funnel',
      name: event,
      route,
      ...(marketId === null ? {} : { marketId }),
    });
    for (const report of provenanceReports(facts, route, 'client')) {
      reporter.report({ ...report, ...(marketId === null ? {} : { marketId }) });
    }
  }, [facts, marketId, event, reporter]);
}

function NotFound() {
  return (
    <>
      <StateView state="not_found" />
      <BackToHomes />
    </>
  );
}

function Twin({ propertyId }: { readonly propertyId: string }) {
  const { api } = useServices();
  const { state, retry, waiting } = useGatedRead<PropertyTwinResponse>(
    propertyId,
    `twin:${propertyId}`,
    (cid) => api.call('getPropertyTwin', { params: { propertyId }, correlationId: cid }),
  );
  useDropOnRevoke(propertyId, state);
  return (
    <Gate state={state} retry={retry} waiting={waiting}>
      {(twin) => <TwinView twin={twin} />}
    </Gate>
  );
}

function TwinView({ twin }: { readonly twin: PropertyTwinResponse }) {
  const { property } = twin;
  const zone = property.geography.time_zone;
  useViewedReports(twin.facts, property.geography.market_id, 'property_dashboard_viewed');
  const empty = twin.systems.length === 0 && twin.equipment.length === 0;
  const groups = groupFacts(twin);
  return (
    <>
      <h1>Your home</h1>
      <PropertySummary property={property} />
      <p>
        <Link href={ROUTES.property}>All your homes</Link>
      </p>
      {empty ? (
        <EmptyTwin addHref={ROUTES.propertyOnboardEquipment(property.property_id)} />
      ) : (
        <>
          <section aria-labelledby="eq">
            <h2 id="eq">Equipment</h2>
            <EquipmentTable
              equipment={twin.equipment}
              hrefFor={(id) => ROUTES.propertyEquipmentItem(property.property_id, id)}
            />
            <p>
              <Link href={ROUTES.propertyEquipmentList(property.property_id)}>Equipment list</Link>
            </p>
          </section>
          <section aria-labelledby="facts">
            <h2 id="facts">What we know, and how</h2>
            {groups.map((group) => (
              <section key={group.heading}>
                <h3>{group.heading}</h3>
                <FactList
                  label={group.heading}
                  facts={group.facts.map((fact) => factDetail(fact, zone, twin.equipment))}
                />
              </section>
            ))}
          </section>
        </>
      )}
    </>
  );
}

function PropertyList() {
  const { api } = useServices();
  const { state, retry } = useRevalidatingLoad(
    (cid) => api.call('listProperties', { correlationId: cid }),
    'list',
  );
  return (
    <Gate state={state} retry={retry}>
      {(data) => {
        const choice = chooseView(data.properties, null);
        if (choice.kind === 'empty') {
          return (
            <>
              <h1>Your homes</h1>
              <EmptyHomes />
            </>
          );
        }
        if (choice.kind === 'twin') return <Twin propertyId={choice.propertyId} />;
        return (
          <>
            <h1>Your homes</h1>
            <PropertyPicker items={pickerItems(data.properties)} hrefFor={ROUTES.propertyFor} />
          </>
        );
      }}
    </Gate>
  );
}

function PropertyHome() {
  const selected = useParam('property');
  if (selected === null) return <PropertyList />;
  // a malformed id is the same not-found state as an unknown one; a uuid is always asked of the server
  return isUuid(selected) ? <Twin propertyId={selected} /> : <NotFound />;
}

function EmptyHomes() {
  return (
    <section className="state" data-state="empty" role="status" aria-live="polite">
      <h2>No homes yet</h2>
      <p>Add your home to see what Fixora knows about it.</p>
      <p>
        <Link href={ROUTES.propertyOnboarding}>Add your home</Link>
      </p>
    </section>
  );
}

function EquipmentListScreen({ propertyId }: { readonly propertyId: string }) {
  const { api } = useServices();
  const { state, retry, waiting } = useGatedRead<EquipmentListResponse>(
    propertyId,
    `equipment:${propertyId}`,
    (cid) => api.call('listEquipment', { params: { propertyId }, correlationId: cid }),
  );
  useDropOnRevoke(propertyId, state);
  const { reporter } = useServices();
  const shown = state.phase === 'success';
  useEffect(() => {
    if (shown)
      reporter.report({
        kind: 'funnel',
        name: 'equipment_list_viewed',
        route: window.location.pathname,
      });
  }, [shown, reporter]);
  return (
    <Gate state={state} retry={retry} waiting={waiting}>
      {(data) => (
        <>
          <h1>Equipment</h1>
          {data.equipment.length === 0 ? (
            <EmptyTwin addHref={ROUTES.propertyOnboardEquipment(propertyId)} />
          ) : (
            <EquipmentTable
              equipment={data.equipment}
              hrefFor={(id) => ROUTES.propertyEquipmentItem(propertyId, id)}
            />
          )}
          <p>
            <Link href={ROUTES.propertyFor(propertyId)}>Back to your home</Link>
          </p>
        </>
      )}
    </Gate>
  );
}

/** The history of one fact, fetched only when the person asks for it. */
function HistoryButton({
  propertyId,
  factId,
  timeZone,
  equipment,
}: {
  readonly propertyId: string;
  readonly factId: string;
  readonly timeZone: string | null;
  readonly equipment: EquipmentDetailResponse['equipment'][];
}) {
  const { api, session, reporter } = useServices();
  const [phase, setPhase] = useState<
    | { readonly kind: 'idle' }
    | { readonly kind: 'loading' }
    | { readonly kind: 'failed'; readonly failure: ApiFailure }
    | { readonly kind: 'shown'; readonly facts: readonly FactResponse[] }
  >({ kind: 'idle' });
  const load = () => {
    setPhase({ kind: 'loading' });
    void session
      .withRenewal(
        () => api.call('getProvenanceHistory', { params: { propertyId, factId } }),
        isExpiredAnswer,
      )
      .then((answer) => {
        if (answer.ok) {
          reporter.report({
            kind: 'funnel',
            name: 'fact_provenance_viewed',
            route: window.location.pathname,
          });
          setPhase({ kind: 'shown', facts: answer.data.facts });
        } else setPhase({ kind: 'failed', failure: answer.failure });
      });
  };
  return (
    <div>
      {phase.kind === 'shown' ? (
        <FactHistory entries={historyView(phase.facts, timeZone, equipment)} />
      ) : (
        <button type="button" onClick={load} disabled={phase.kind === 'loading'}>
          {phase.kind === 'failed' ? 'Try showing the history again' : 'Show history'}
        </button>
      )}
      {phase.kind === 'failed' ? <p role="alert">The history could not be loaded.</p> : null}
    </div>
  );
}

function EquipmentItemScreen({
  propertyId,
  equipmentId,
}: {
  readonly propertyId: string;
  readonly equipmentId: string;
}) {
  const { api } = useServices();
  const { state, retry, waiting } = useGatedRead<EquipmentDetailResponse>(
    propertyId,
    `item:${propertyId}:${equipmentId}`,
    (cid) => api.call('getEquipment', { params: { propertyId, equipmentId }, correlationId: cid }),
  );
  useDropOnRevoke(propertyId, state);
  // the time zone is the property's; the item read does not carry it, so a second small read supplies it
  const zone = useZone(propertyId);
  return (
    <Gate state={state} retry={retry} waiting={waiting}>
      {(data) => (
        <>
          <h1>Equipment details</h1>
          <EquipmentTable
            equipment={[data.equipment]}
            hrefFor={(id) => ROUTES.propertyEquipmentItem(propertyId, id)}
          />
          {data.facts.length === 0 ? (
            <p>No facts are recorded for this item yet.</p>
          ) : (
            <ul className="facts" aria-label="Facts">
              {data.facts.map((fact) => (
                <li key={fact.fact_id}>
                  <FactList
                    label={fact.attribute}
                    facts={[factDetail(fact, zone, [data.equipment])]}
                  />
                  <HistoryButton
                    propertyId={propertyId}
                    factId={fact.fact_id}
                    timeZone={zone}
                    equipment={[data.equipment]}
                  />
                </li>
              ))}
            </ul>
          )}
          <p>
            <Link href={ROUTES.propertyEquipmentList(propertyId)}>Back to the equipment list</Link>
          </p>
        </>
      )}
    </Gate>
  );
}

function useZone(propertyId: string): string | null {
  const { api, session } = useServices();
  const [zone, setZone] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void session
      .withRenewal(() => api.call('getProperty', { params: { propertyId } }), isExpiredAnswer)
      .then((answer) => {
        if (live && answer.ok) setZone(answer.data.geography.time_zone);
      });
    return () => {
      live = false;
    };
  }, [api, session, propertyId]);
  return zone;
}

function WithProperty({ render }: { readonly render: (propertyId: string) => React.ReactNode }) {
  const selected = useParam('property');
  if (selected === null || !isUuid(selected)) return <NotFound />;
  return <>{render(selected)}</>;
}

export function PropertyPage() {
  return (
    <Protected>
      <Suspense fallback={<StateView state="loading" />}>
        <PropertyHome />
      </Suspense>
    </Protected>
  );
}

export function EquipmentListPage() {
  return (
    <Protected>
      <Suspense fallback={<StateView state="loading" />}>
        <WithProperty render={(id) => <EquipmentListScreen propertyId={id} />} />
      </Suspense>
    </Protected>
  );
}

export function EquipmentItemPage({ equipmentId }: { readonly equipmentId: string }) {
  return (
    <Protected>
      <Suspense fallback={<StateView state="loading" />}>
        <WithProperty
          render={(id) =>
            isUuid(equipmentId) ? (
              <EquipmentItemScreen propertyId={id} equipmentId={equipmentId} />
            ) : (
              <NotFound />
            )
          }
        />
      </Suspense>
    </Protected>
  );
}
