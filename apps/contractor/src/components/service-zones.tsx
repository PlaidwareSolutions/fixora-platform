'use client';

import {
  type CommandOutcome,
  type ServiceZoneOptionsResponse,
  type SupplyServiceZonesResponse,
  type TechniciansResponse,
  mayBeCarriedOut,
} from '@fixora/api-client';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useId, useRef, useState } from 'react';

import { useServices } from '../lib/app-context';
import { offersSection } from '../lib/org-context';
import { useOrganization } from '../lib/organization';
import { ROUTES } from '../lib/routes';
import {
  type Coverage,
  type Draft,
  PROBLEM_COPY,
  TRADE_LIST_REGISTER,
  type Zone,
  addZone,
  coverageOf,
  removeZone,
  sameZones,
  zoneKey,
} from '../lib/service-zones';
import { everyTechnician } from '../lib/every-technician';
import { useLeaveQuestion } from '../lib/use-leave-question';
import { useCommand, useLoad } from '../lib/use-server';
import { codeWords } from '../lib/words';
import { CommandFailure } from './command-failure';
import { OrganizationView } from './organization-view';
import { PageHead, RefusedPage, focusOnMount } from './page';
import { StateView } from './state-view';
import { TechnicianCodeNote, technicianText } from './technician-name';

/**
 * Service areas (FIX-CON-007). The administrator chooses regions, ZIP codes and trades for the
 * company or for one technician and submits the whole set through `SetServiceZone`. Nothing
 * selectable is written here: the regions and their ZIP lists come from Home Intelligence's data
 * (FD-01 statement 6) and the trades from Supply's, both through `getServiceZoneOptions`. A zone the
 * coverage does not list is kept and shown as outside coverage. A write compares and bumps the
 * contractor's version, also for a technician's zones (FIX-SUP-001 D-15), so a conflict reloads the
 * latest set and never overwrites. The views are pure (props in, markup out).
 */

/** A trade the zone names that Fixora no longer offers (the server's `held_retired_trades`). */
const RETIRED_TRADE_COPY = 'no longer offered';

const COVERAGE_COPY: Readonly<Record<Coverage, string>> = Object.freeze({
  covered: 'Fixora works here',
  closed: 'Not open yet',
  outside: 'Fixora does not work here yet',
});

const zipWords = (zone: Zone): string =>
  zone.postal_code === null ? 'All ZIP codes' : `ZIP ${zone.postal_code}`;

export function ZoneList({
  zones,
  options,
  onRemove,
}: {
  readonly zones: readonly Zone[];
  readonly options: ServiceZoneOptionsResponse;
  readonly onRemove?: ((key: string) => void) | undefined;
}) {
  if (zones.length === 0) {
    return (
      <div className="empty">
        <span className="icon-chip" data-icon="pin" aria-hidden="true" />
        <p data-testid="zones-empty" role="status">
          No service areas yet.
          {options.regions.length === 0 ? '' : ' Add the first one here, then save.'}
        </p>
      </div>
    );
  }
  return (
    <ul aria-label="Service areas" className="rows roster">
      {zones.map((zone) => {
        const coverage = coverageOf(zone, options.regions);
        const region = options.regions.find((candidate) => candidate.id === zone.service_region_id);
        const trade = options.trades.find((candidate) => candidate.id === zone.trade_id);
        // FIX-SUP-007: a trade Fixora retired that this zone still names, read from the server's
        // answer; it is shown, never offered as a choice
        const retired =
          trade === undefined
            ? options.held_retired_trades.find((candidate) => candidate.id === zone.trade_id)
            : undefined;
        const key = zoneKey(zone);
        return (
          <li key={key} data-testid="zone-row" data-coverage={coverage}>
            <span className="icon-chip" data-icon="pin" aria-hidden="true" />
            <div className="row-text">
              <strong className="row-title">
                {zone.service_region_id === null
                  ? zipWords(zone)
                  : (region?.display_name ?? 'Unknown region')}
              </strong>
              <span className="row-note">
                {zone.service_region_id === null ? '' : `${zipWords(zone)}, `}
                {zone.trade_id === null ? (
                  zone.service_region_id === null ? (
                    'Every trade'
                  ) : (
                    'every trade'
                  )
                ) : retired !== undefined ? (
                  <span data-testid="zone-trade-retired">
                    {codeWords(retired.trade_code)} ({RETIRED_TRADE_COPY})
                  </span>
                ) : trade === undefined ? (
                  'unknown trade'
                ) : (
                  codeWords(trade.trade_code)
                )}
              </span>
            </div>
            <span
              className="chip"
              data-tone={coverage === 'covered' ? 'good' : 'wait'}
              data-testid="zone-coverage"
            >
              {COVERAGE_COPY[coverage]}
            </span>
            {onRemove === undefined ? null : (
              <button
                type="button"
                className="secondary"
                aria-label={`Remove ${region?.display_name ?? 'area'}${zone.postal_code === null ? '' : ` ZIP ${zone.postal_code}`}`}
                onClick={() => {
                  onRemove(key);
                }}
              >
                Remove
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function ZoneAdder({
  options,
  problem,
  onAdd,
}: {
  readonly options: ServiceZoneOptionsResponse;
  readonly problem?: string | undefined;
  readonly onAdd: (draft: Draft) => void;
}) {
  const id = useId();
  const [draft, setDraft] = useState<Draft>({ regionId: '', postalCode: '', tradeId: '' });
  const region = options.regions.find((candidate) => candidate.id === draft.regionId);
  if (options.regions.length === 0) {
    return (
      <p className="card" data-testid="no-regions" role="status">
        No service areas are set up yet, so there is nothing to choose from. Fixora adds the areas
        it serves; check back later.
      </p>
    );
  }
  return (
    <form
      className="card"
      aria-label="Add a service area"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        onAdd(draft);
      }}
    >
      <h2>Add an area</h2>
      <label htmlFor={`${id}-region`}>Region</label>
      <select
        id={`${id}-region`}
        name="region"
        value={draft.regionId}
        onChange={(event) => {
          setDraft({ ...draft, regionId: event.target.value, postalCode: '' });
        }}
      >
        <option value="">Choose a region</option>
        {options.regions.map((candidate) => (
          <option key={candidate.id} value={candidate.id}>
            {candidate.display_name}
            {candidate.status === 'OPEN' ? '' : ' (not open yet)'}
          </option>
        ))}
      </select>
      <label htmlFor={`${id}-zip`}>ZIP code</label>
      <select
        id={`${id}-zip`}
        name="postal_code"
        value={draft.postalCode}
        disabled={region === undefined}
        onChange={(event) => {
          setDraft({ ...draft, postalCode: event.target.value });
        }}
      >
        <option value="">All ZIP codes of the region</option>
        {(region?.postal_codes ?? []).map((zip) => (
          <option key={zip} value={zip}>
            {zip}
          </option>
        ))}
      </select>
      {options.trades.length === 0 ? (
        <p className="help" data-testid="no-trades" data-register={TRADE_LIST_REGISTER}>
          The list of trades is not ready yet, so an area applies to every trade.
        </p>
      ) : (
        <>
          <label htmlFor={`${id}-trade`}>Trade</label>
          <select
            id={`${id}-trade`}
            name="trade"
            value={draft.tradeId}
            onChange={(event) => {
              setDraft({ ...draft, tradeId: event.target.value });
            }}
          >
            <option value="">Every trade</option>
            {options.trades.map((trade) => (
              <option key={trade.id} value={trade.id}>
                {codeWords(trade.trade_code)}
              </option>
            ))}
          </select>
        </>
      )}
      {problem === undefined ? null : (
        <p className="problem" role="alert" data-testid="zone-problem">
          {problem}
        </p>
      )}
      <p className="actions">
        <button type="submit" className="secondary">
          Add area
        </button>
      </p>
    </form>
  );
}

const SAVE_ID = 'save-service-areas';
const SCOPE_ID = 'service-areas-of';

/** A save: on its way, or answered in a way that leaves open whether it was carried out. */
type Save = 'none' | 'sending' | 'unclear';

/** A conflict has loaded the newest areas, so the page shows what holds, whoever saved it. */
const leftOpen = (outcome: CommandOutcome<unknown>): boolean =>
  !outcome.ok && outcome.state !== 'conflict' && mayBeCarriedOut(outcome);

/** What an editor tells the page around it. */
interface Unsaved {
  /** The areas shown are not the ones that were loaded. */
  readonly changed: boolean;
  /** They are not the ones of the save that is left open either. */
  readonly sinceSave: boolean;
}

/** One set being edited; remounted (keyed by the contractor version) whenever the latest set loads. */
function ZoneEditor({
  saved,
  options,
  pending,
  sent,
  onSave,
  onUnsaved,
  onGone,
}: {
  readonly saved: SupplyServiceZonesResponse;
  readonly options: ServiceZoneOptionsResponse;
  readonly pending: boolean;
  /** The areas of a save, when nobody can say whether it was carried out. */
  readonly sent: readonly Zone[] | undefined;
  readonly onSave: (zones: readonly Zone[]) => void;
  readonly onUnsaved: (unsaved: Unsaved) => void;
  /** This set is no longer shown: it is loaded again, or the page is left. */
  readonly onGone: () => void;
}) {
  const [zones, setZones] = useState<readonly Zone[]>(saved.zones);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const changed = !sameZones(zones, saved.zones);
  const changedSince = sent !== undefined && !sameZones(zones, sent);
  // told in the same step as the change, so that nothing pressed next can come before it
  const edit = (next: readonly Zone[]): void => {
    setProblem(undefined);
    setZones(next);
    onUnsaved({
      changed: !sameZones(next, saved.zones),
      sinceSave: sent !== undefined && !sameZones(next, sent),
    });
  };
  useEffect(() => onGone, [onGone]);
  return (
    <div data-version={saved.version}>
      {/* what would be changed while a save is on its way is in no save, and the answer replaces it */}
      <div className="split" inert={pending}>
        <ZoneList
          zones={zones}
          options={options}
          onRemove={(key) => {
            edit(removeZone(zones, key));
          }}
        />
        <ZoneAdder
          options={options}
          problem={problem}
          onAdd={(draft) => {
            const result = addZone(zones, draft, options);
            if (!result.ok) {
              setProblem(PROBLEM_COPY[result.problem]);
              return;
            }
            edit(result.zones);
          }}
        />
      </div>
      {/* nothing to choose from and nothing to remove: a Save here could never do anything */}
      {options.regions.length === 0 && saved.zones.length === 0 ? null : (
        <div className="actions save-bar">
          <button
            type="button"
            id={SAVE_ID}
            // with a save left open these areas can be sent, whatever they are: again, or to undo it
            disabled={pending || (!changed && sent === undefined)}
            onClick={() => {
              onSave(zones);
            }}
          >
            Save service areas
          </button>
          <span className="help" role="status">
            {pending
              ? 'Saving your changes.'
              : sent !== undefined
                ? !changedSince
                  ? 'We could not confirm whether your changes were saved.'
                  : 'We could not confirm an earlier save. What you changed after it is not saved yet.'
                : changed
                  ? 'Your changes are not saved yet.'
                  : ''}
          </span>
        </div>
      )}
    </div>
  );
}

type Scope = { readonly kind: 'company' } | { readonly kind: 'technician'; readonly id: string };

function ZonePanel({
  contractorId,
  scope,
  options,
  onUnsaved,
  onGone,
  onSaving,
}: {
  readonly contractorId: string;
  readonly scope: Scope;
  readonly options: ServiceZoneOptionsResponse;
  readonly onUnsaved: (unsaved: Unsaved) => void;
  readonly onGone: () => void;
  /** `sinceSave`: with a save left open, the areas shown are not the ones it sent. */
  readonly onSaving: (save: Save, sinceSave?: boolean) => void;
}) {
  const { api, reporter } = useServices();
  const scopeKey = scope.kind === 'company' ? 'company' : scope.id;
  const { result, retry } = useLoad<SupplyServiceZonesResponse>(
    (correlationId) =>
      scope.kind === 'company'
        ? api.call('getContractorServiceZones', { params: { contractorId }, correlationId })
        : api.call('getTechnicianServiceZones', {
            params: { technicianId: scope.id },
            correlationId,
          }),
    `zones:${contractorId}:${scopeKey}`,
  );
  const command = useCommand<SupplyServiceZonesResponse>(retry);
  const [savedNotice, setSavedNotice] = useState(false);
  // the save that is left open and the areas it started from: once others are loaded, the page
  // shows what holds
  const [open, setOpen] = useState<
    { readonly from: SupplyServiceZonesResponse; readonly zones: readonly Zone[] } | undefined
  >(undefined);
  if (result.phase === 'loading') return <StateView state="loading" />;
  if (result.phase === 'error') {
    return (
      <StateView state={result.state} reference={result.failure.correlationId} onRetry={retry} />
    );
  }
  const failed = command.outcome !== undefined && !command.outcome.ok ? command.outcome : undefined;
  const saved = result.data;
  const sent = open?.from === saved ? open.zones : undefined;
  return (
    <>
      <CommandFailure failed={failed} />
      {savedNotice && command.outcome?.ok === true ? (
        <p className="done" tabIndex={-1} ref={focusOnMount} data-testid="zones-saved">
          Service areas saved.
        </p>
      ) : null}
      {/* keyed by scope and version: a reload to the latest set starts the editor from it */}
      <ZoneEditor
        key={`${scopeKey}:${String(saved.version)}`}
        saved={saved}
        options={options}
        pending={command.pending}
        sent={sent}
        onUnsaved={onUnsaved}
        onGone={onGone}
        onSave={(zones) => {
          setSavedNotice(false);
          onSaving('sending');
          // the contractor version, also for a technician's zones (FIX-SUP-001 D-15)
          const body = { expected_version: saved.version, zones: [...zones] };
          void command
            .submit({ contractorId, scope, body }, (intent) =>
              scope.kind === 'company'
                ? api.call('setContractorServiceZones', {
                    params: { contractorId },
                    idempotencyKey: intent.idempotencyKey,
                    correlationId: intent.correlationId,
                    body,
                  })
                : api.call('setTechnicianServiceZones', {
                    params: { technicianId: scope.id },
                    idempotencyKey: intent.idempotencyKey,
                    correlationId: intent.correlationId,
                    body,
                  }),
            )
            .then((outcome) => {
              // a refusal of this save says nothing of an earlier one that was left open
              const refused = !outcome.ok && outcome.state !== 'conflict';
              const still = leftOpen(outcome) ? zones : refused ? sent : undefined;
              setOpen(still === undefined ? undefined : { from: saved, zones: still });
              if (still === undefined) onSaving('none');
              else onSaving('unclear', !sameZones(zones, still));
              if (!outcome.ok) return;
              setSavedNotice(true);
              reporter.report({
                kind: 'funnel',
                name: 'service_zones_saved',
                route: ROUTES.serviceZones,
              });
              retry();
            });
        }}
      />
    </>
  );
}

function ScopePicker({
  contractorId,
  value,
  onChange,
}: {
  readonly contractorId: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
}) {
  const { api } = useServices();
  const { result, retry } = useLoad<TechniciansResponse>(
    (correlationId) =>
      everyTechnician((after) =>
        api.call('listTechnicians', {
          params: { contractorId },
          query: after === null ? {} : { after },
          correlationId,
        }),
      ),
    `zones-scope:${contractorId}`,
  );
  const technicians = result.phase === 'success' ? result.data.technicians : [];
  return (
    <p className="scope">
      <label htmlFor={SCOPE_ID}>Show service areas for</label>
      <select
        id={SCOPE_ID}
        value={value}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      >
        <option value="company">The company</option>
        {technicians.map((technician) => (
          <option key={technician.id} value={technician.id}>
            {technicianText(technician)}
          </option>
        ))}
      </select>
      {result.phase === 'error' ? (
        <span className="help" role="status" data-testid="scope-unread">
          Your technicians could not be listed just now.{' '}
          <button type="button" className="secondary" onClick={retry}>
            Try again
          </button>
        </span>
      ) : null}
    </p>
  );
}

const NOTHING_UNSAVED: Unsaved = Object.freeze({ changed: false, sinceSave: false });

/** What was pressed while changes were not saved: the areas of someone else, or another page. */
type Wanted = { readonly scope: string } | { readonly href: string };

/** Asked before changes that are not saved are dropped. */
export function LeaveUnsaved({
  page = false,
  unclear = false,
  sinceSave = false,
  onStay,
  onLeave,
}: {
  /** Another page was pressed, not other areas. */
  readonly page?: boolean;
  /** A save had no clear answer, so they may have been saved. */
  readonly unclear?: boolean;
  /** And there are changes made after that save, which are in none. */
  readonly sinceSave?: boolean;
  readonly onStay: () => void;
  readonly onLeave: () => void;
}) {
  // nothing is known to be lost: only what that save sent is left open
  const open = unclear && !sinceSave;
  return (
    <div
      ref={focusOnMount}
      tabIndex={-1}
      className="card confirm"
      role="group"
      aria-label="Changes that are not saved"
      data-testid="leave-unsaved"
    >
      <p>
        {unclear && sinceSave ? (
          'We could not confirm an earlier save. What you changed after it is not saved and will be lost.'
        ) : unclear ? (
          'We could not confirm whether the changes you made below were saved. If you go on, look at these areas again later to see what was saved.'
        ) : (
          <>
            The changes you made below are not saved.{' '}
            {page ? 'Leaving this page drops them.' : 'Showing other areas drops them.'}
          </>
        )}
      </p>
      <div className="actions">
        <button type="button" onClick={onStay}>
          {open ? 'Stay here' : 'Keep my changes'}
        </button>
        <button type="button" className="secondary" onClick={onLeave}>
          {open ? 'Go on' : 'Drop them'}
        </button>
      </div>
    </div>
  );
}

/** Said while a save is on its way, each time something else is pressed, where the person can see it. */
function LeaveWait({ wanted }: { readonly wanted: Wanted }) {
  const place = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    place.current?.scrollIntoView({ block: 'nearest' });
  }, [wanted]);
  return (
    <p ref={place} className="card" role="status" data-testid="leave-wait">
      Your changes are being saved. Please wait for the answer, then choose again.
    </p>
  );
}

function ZonesBody({ contractorId }: { readonly contractorId: string }) {
  const { api } = useServices();
  const [scopeValue, setScopeValue] = useState('company');
  const [{ changed, sinceSave }, setUnsaved] = useState<Unsaved>(NOTHING_UNSAVED);
  const [wanted, setWanted] = useState<Wanted | undefined>(undefined);
  const [save, setSave] = useState<Save>('none');
  // a save on its way or left open is not left without a word either, whatever the areas are: also
  // the areas as they were loaded can be on their way, to undo a save that was left open
  const unsaved = changed || save !== 'none';
  const router = useRouter();
  const askToLeave = useCallback((href: string) => {
    setWanted({ href });
  }, []);
  useLeaveQuestion(unsaved, askToLeave);
  const onUnsaved = useCallback((now: Unsaved) => {
    setUnsaved(now);
    // as it was loaded: the question is answered
    if (!now.changed) setWanted(undefined);
  }, []);
  const onGone = useCallback(() => {
    setUnsaved(NOTHING_UNSAVED);
    setSave('none');
    setWanted(undefined);
  }, []);
  const onSaving = useCallback((now: Save, since = false) => {
    setSave(now);
    setUnsaved((before) => ({ ...before, sinceSave: since }));
    // what was asked before the save, or pressed during it, is asked anew with what is known then
    setWanted(undefined);
  }, []);
  const show = (value: string): void => {
    setSave('none');
    setScopeValue(value);
  };
  const { result, retry } = useLoad<ServiceZoneOptionsResponse>(
    (correlationId) =>
      api.call('getServiceZoneOptions', { params: { contractorId }, correlationId }),
    `zone-options:${contractorId}`,
  );
  if (result.phase === 'loading') return <StateView state="loading" />;
  if (result.phase === 'error') {
    return (
      <StateView state={result.state} reference={result.failure.correlationId} onRetry={retry} />
    );
  }
  const scope: Scope =
    scopeValue === 'company' ? { kind: 'company' } : { kind: 'technician', id: scopeValue };
  return (
    <>
      <ScopePicker
        contractorId={contractorId}
        value={scopeValue}
        onChange={(value) => {
          if (unsaved) setWanted({ scope: value });
          else show(value);
        }}
      />
      {scopeValue === 'company' ? null : <TechnicianCodeNote />}
      {wanted === undefined ? null : save === 'sending' ? (
        <LeaveWait wanted={wanted} />
      ) : (
        <LeaveUnsaved
          // asked again for something else: a new question, which takes the focus
          key={'href' in wanted ? wanted.href : wanted.scope}
          page={'href' in wanted}
          unclear={save === 'unclear'}
          sinceSave={sinceSave}
          onStay={() => {
            setWanted(undefined);
            document.getElementById(SAVE_ID)?.focus();
          }}
          onLeave={() => {
            setWanted(undefined);
            if ('href' in wanted) router.push(wanted.href);
            else {
              show(wanted.scope);
              document.getElementById(SCOPE_ID)?.focus();
            }
          }}
        />
      )}
      <ZonePanel
        key={scopeValue}
        contractorId={contractorId}
        scope={scope}
        options={result.data}
        onUnsaved={onUnsaved}
        onGone={onGone}
        onSaving={onSaving}
      />
    </>
  );
}

/** `/service-zones`: the service areas, for the company's administrators. */
export function ServiceZonesScreen() {
  const { view, retry } = useOrganization();
  const { reporter } = useServices();
  const allowed = view.phase === 'ready' && offersSection(view.role, ROUTES.serviceZones);
  useEffect(() => {
    if (allowed) {
      reporter.report({
        kind: 'funnel',
        name: 'service_zones_viewed',
        route: ROUTES.serviceZones,
      });
    }
  }, [allowed, reporter]);
  if (view.phase !== 'ready') return <OrganizationView view={view} retry={retry} />;
  if (!allowed) return <RefusedPage />;
  return (
    <>
      <PageHead
        title="Service areas"
        lead="Choose the places your company serves. Add or remove areas, then save."
      />
      <ZonesBody contractorId={view.organizationId} />
    </>
  );
}
