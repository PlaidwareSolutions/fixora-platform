'use client';

import {
  type ApiFailure,
  type ApiResult,
  type ClientState,
  type EquipmentDetailResponse,
  type EquipmentListResponse,
  type FactResponse,
  type PropertyTwinResponse,
  classifyFailure,
  createCorrelation,
  isUuid,
} from '@fixora/api-client';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useRef, useState } from 'react';

import { useServices } from '../../lib/app-context';
import { isExpiredAnswer } from '../../lib/commands';
import { keptPropertySummary } from '../../lib/offline/kept-reads';
import { useKeptRead, useRetainKept } from '../../lib/offline/use-kept-read';
import { propertyStores } from '../../lib/property/stores';
import { gatedRead } from '../../lib/property-dashboard/gated-read';
import { categoryLabel, factDetail, historyView } from '../../lib/property-dashboard/fact-detail';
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
import { HistoryLink } from '../history/history-screen';
import { EquipmentWarranties, RecordsLink } from '../records/records-screen';
import { KeptReadPanel } from '../offline/kept-read-view';
import { StateView } from '../state-view';
import { Tile } from '../tile';
import { FactHistory, FactList } from './fact-list';
import { IdentifyEquipment } from './identify-equipment';
import {
  EmptyTwin,
  EquipmentList,
  EquipmentSummary,
  PendingAccess,
  PropertyPicker,
  PropertySummary,
  StaleNotice,
} from './property-views';

/** The property screens (FIX-HO-003 D1, D2, D6 to D8): thin glue over the presentational components. */

function BackToHomes() {
  return (
    <p className="foot-links">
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
  heading,
  children,
}: {
  /** FIX-HO-020 (A4): the page's heading, kept when the read fails. */
  readonly heading: string;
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
        <StateView
          state={state.state}
          reference={state.failure.correlationId}
          onRetry={retry}
          pageHeading={heading}
        />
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

/**
 * Reads a property resource through the bounded 404 wait (only for an id this tab created). The
 * wait message is shown only while a retry is actually in progress (D7), never before the first answer.
 */
function useGatedRead<T>(
  propertyId: string,
  key: string,
  read: (correlationId: string) => Promise<ApiResult<T>>,
) {
  const { session } = useServices();
  const [retryingKey, setRetryingKey] = useState<string | null>(null);
  const loaded = useRevalidatingLoad<T>(
    (correlationId, signal) =>
      gatedRead({
        propertyId,
        store: propertyStores(session).recentCreation,
        read: () => read(correlationId),
        signal,
        onRetrying: () => {
          setRetryingKey(key);
        },
      }),
    key,
  );
  return { ...loaded, waiting: retryingKey === key && loaded.state.phase === 'loading' };
}

/** Funnel and drift reports once per property view, not once per revalidation. */
function useViewedReports(propertyId: string, facts: readonly FactResponse[], event: string): void {
  const { reporter } = useServices();
  const reported = useRef<string | null>(null);
  useEffect(() => {
    if (reported.current === propertyId) return;
    reported.current = propertyId;
    const route = window.location.pathname;
    // FIX-HO-020 (OD-W7-21 A): no market id travels in an event any more
    reporter.report({ kind: 'funnel', name: event, route });
    for (const report of provenanceReports(facts, route)) reporter.report({ ...report });
  }, [propertyId, facts, event, reporter]);
}

function NotFound() {
  return (
    <>
      <StateView state="not_found" pageHeading="Your home" />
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
  // FIX-HO-019 D-6: the summary kept on this device, while the server has not answered or cannot be reached
  const kept = useKeptRead('property', propertyId, state, keptTwinSummary);
  if (kept !== undefined && !waiting) {
    return (
      <>
        <h1>Your home</h1>
        <KeptReadPanel page={kept.page} mode={kept.mode} onRetry={retry} />
        {kept.mode === 'checking' ? <StateView state="loading" /> : <BackToHomes />}
      </>
    );
  }
  return (
    <Gate state={state} retry={retry} waiting={waiting} heading="Your home">
      {(twin) => <TwinView twin={twin} />}
    </Gate>
  );
}

/** FIX-HO-019 D-2: only the summary of the twin answer is kept (never its equipment or facts). */
function keptTwinSummary(twin: PropertyTwinResponse, at: number) {
  return keptPropertySummary(twin.property, at);
}

function TwinView({ twin }: { readonly twin: PropertyTwinResponse }) {
  const { property } = twin;
  const zone = property.geography.time_zone;
  useViewedReports(property.property_id, twin.facts, 'property_dashboard_viewed');
  const empty = twin.systems.length === 0 && twin.equipment.length === 0;
  // the server refuses every change to an archived home
  const editable = property.status !== 'ARCHIVED';
  const groups = groupFacts(twin);
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Your home</h1>
          <p className="lead">
            The address, the equipment and everything else recorded for this home.
          </p>
        </div>
        <p className="actions">
          <Link href={ROUTES.diagnoseFor(property.property_id)} className="button">
            Start a diagnosis for this home
          </Link>
        </p>
      </div>
      <PropertySummary property={property} />
      {editable ? (
        <p>
          <Link href={ROUTES.propertyAddress(property.property_id)}>
            {property.address === null ? 'Add the address' : 'Change the address'}
          </Link>
        </p>
      ) : null}
      <div className="grid home-links">
        <RecordsLink propertyId={property.property_id} />
        <HistoryLink propertyId={property.property_id} />
        <Tile href={ROUTES.property} icon="building" title="All your homes" />
      </div>
      {empty ? (
        <EmptyTwin addHref={ROUTES.propertyOnboardEquipment(property.property_id)} />
      ) : (
        <>
          <section aria-labelledby="eq" className="plain">
            <div className="section-title">
              <h2 id="eq">Equipment</h2>
              <p className="actions">
                {editable ? (
                  <Link href={ROUTES.propertyAddEquipment(property.property_id)}>
                    Add equipment
                  </Link>
                ) : null}
                <Link href={ROUTES.propertyEquipmentList(property.property_id)}>
                  Equipment list
                </Link>
              </p>
            </div>
            <EquipmentList
              equipment={twin.equipment}
              hrefFor={(id) => ROUTES.propertyEquipmentItem(property.property_id, id)}
            />
          </section>
          <section aria-labelledby="facts" className="plain">
            <div className="section-title">
              <h2 id="facts">What Fixora knows, and where it comes from</h2>
            </div>
            <div className="grid fact-groups">
              {groups.map((group) => (
                <section key={group.heading} className="card">
                  <h3>{group.heading}</h3>
                  <FactList
                    label={group.heading}
                    facts={group.facts.map((fact) => factDetail(fact, zone, twin.equipment))}
                  />
                </section>
              ))}
            </div>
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
  useRetainKept(state);
  return (
    <Gate state={state} retry={retry} heading="Your homes">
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
            <p className="lead">Choose the home you want to look at.</p>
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
    <section className="empty" data-state="empty" role="status" aria-live="polite">
      <span aria-hidden="true" className="icon-chip" data-icon="property" />
      <h2>No homes yet</h2>
      <p>Add your home to see what Fixora knows about it.</p>
      <p>
        <Link href={ROUTES.propertyOnboarding} className="button">
          Add your home
        </Link>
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
    <Gate state={state} retry={retry} waiting={waiting} heading="Equipment">
      {(data) => (
        <>
          <h1>Equipment</h1>
          <p className="lead">
            Everything recorded for this home. Open an item to see its details.
          </p>
          {data.equipment.length === 0 ? (
            <EmptyTwin addHref={ROUTES.propertyOnboardEquipment(propertyId)} />
          ) : (
            <>
              <EquipmentList
                equipment={data.equipment}
                hrefFor={(id) => ROUTES.propertyEquipmentItem(propertyId, id)}
              />
              <p>
                <Link href={ROUTES.propertyAddEquipment(propertyId)} className="button secondary">
                  Add equipment
                </Link>
              </p>
            </>
          )}
          <p className="foot-links">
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
  onDenied,
}: {
  readonly propertyId: string;
  readonly factId: string;
  readonly timeZone: string | null;
  readonly equipment: EquipmentDetailResponse['equipment'][];
  /** A 403 or 404 on the history read: the parent drops the screen's data (the failure flow). */
  readonly onDenied: (state: ClientState, failure: ApiFailure) => void;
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
    const { correlationId } = createCorrelation();
    void session
      .withRenewal(
        () => api.call('getProvenanceHistory', { params: { propertyId, factId }, correlationId }),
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
          return;
        }
        const failureState = classifyFailure(answer.failure);
        if (failureState === 'not_found' || failureState === 'forbidden') {
          onDenied(failureState, answer.failure);
          return;
        }
        setPhase({ kind: 'failed', failure: answer.failure });
      });
  };
  return (
    <div>
      {phase.kind === 'shown' ? (
        <FactHistory entries={historyView(phase.facts, timeZone, equipment)} />
      ) : (
        <button
          className="secondary"
          type="button"
          onClick={load}
          disabled={phase.kind === 'loading'}
        >
          {phase.kind === 'failed' ? 'Try showing the history again' : 'Show history'}
        </button>
      )}
      {phase.kind === 'failed' ? <p role="alert">The history could not be loaded.</p> : null}
    </div>
  );
}

interface ItemWithZone {
  readonly item: EquipmentDetailResponse;
  readonly zone: string | null;
  readonly version: number;
  readonly archived: boolean;
}

function EquipmentItemScreen({
  propertyId,
  equipmentId,
}: {
  readonly propertyId: string;
  readonly equipmentId: string;
}) {
  const { api } = useServices();
  // the property's time zone is read in the same load as the item, so one answer carries both, under
  // one correlation id, and a 403 or 404 on either drops both
  const { state, retry, waiting, revision, fail } = useGatedRead<ItemWithZone>(
    propertyId,
    `item:${propertyId}:${equipmentId}`,
    async (cid) => {
      const [item, property] = await Promise.all([
        api.call('getEquipment', { params: { propertyId, equipmentId }, correlationId: cid }),
        api.call('getProperty', { params: { propertyId }, correlationId: cid }),
      ]);
      if (!item.ok) return item;
      if (!property.ok) return property;
      const { geography, version, status } = property.data;
      return {
        ...item,
        data: {
          item: item.data,
          zone: geography.time_zone,
          version,
          archived: status === 'ARCHIVED',
        },
      };
    },
  );
  useDropOnRevoke(propertyId, state);
  return (
    <Gate state={state} retry={retry} waiting={waiting} heading="Equipment details">
      {({ item: data, zone, version, archived }) => (
        <>
          <h1>Equipment details</h1>
          <p className="lead">What is recorded for this item, and where it comes from.</p>
          <EquipmentSummary equipment={data.equipment} />
          {archived ? null : (
            <>
              <IdentifyEquipment
                propertyId={propertyId}
                equipment={data.equipment}
                version={version}
                onSaved={retry}
              />
              {data.equipment.identifiers.model === null &&
              data.equipment.identifiers.serial === null ? null : (
                <p>
                  <Link
                    href={ROUTES.propertyEquipmentEdit(propertyId, data.equipment.equipment_id)}
                  >
                    Correct model and serial number
                  </Link>
                </p>
              )}
            </>
          )}
          {data.facts.length === 0 ? (
            <p className="notice">No facts are recorded for this item yet.</p>
          ) : (
            <ul className="grid fact-groups" aria-label="Facts">
              {data.facts.map((fact) => (
                <li key={fact.fact_id} className="card">
                  <FactList
                    label={fact.attribute}
                    facts={[factDetail(fact, zone, [data.equipment])]}
                  />
                  <HistoryButton
                    key={`${fact.fact_id}#${String(revision)}`}
                    propertyId={propertyId}
                    factId={fact.fact_id}
                    timeZone={zone}
                    equipment={[data.equipment]}
                    onDenied={fail}
                  />
                </li>
              ))}
            </ul>
          )}
          <EquipmentWarranties
            propertyId={propertyId}
            equipmentId={data.equipment.equipment_id}
            name={categoryLabel(data.equipment.category_key)}
            zone={zone}
          />
          <p className="foot-links">
            <Link href={ROUTES.propertyEquipmentList(propertyId)}>Back to the equipment list</Link>
          </p>
        </>
      )}
    </Gate>
  );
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
