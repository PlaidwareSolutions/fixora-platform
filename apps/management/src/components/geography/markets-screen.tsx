'use client';

import type { ScreenReads } from '@fixora/staff-shell';
import { CopyButton, StateView } from '@fixora/staff-shell';
import { useEffect, useState } from 'react';

import { GEOGRAPHY_MANAGE_PERMISSION, holds } from '../../lib/access';
import { useServices } from '../../lib/app-context';
import { useCommandDeps } from '../../lib/commands/use-command-deps';
import { useReadWhenActionsReturn } from '../../lib/commands/use-screen-read';
import { WAITLIST_DEMAND } from '../../lib/geography/demand';
import { type GeographyRefusal, geographyCopy } from '../../lib/geography/refusals';
import { type Market, type ServiceRegion, useMarkets } from '../../lib/geography/use-markets';
import { useShell } from '../../lib/shell-context';
import { OutcomeNotice } from '../common/outcome';
import { RefusalNotice } from '../common/refusal-notice';
import { Changes, Empty, Reading, ScreenHead } from '../common/screen';
import {
  CommunityForm,
  CoverageForm,
  type FormContext,
  MarketForm,
  type Outcome,
  RegionNameForm,
  RegionStateForm,
} from './geography-forms';
import { ZipList } from './zip-list';

/**
 * `/manage/markets` (FIX-MGMT-002): the markets, their service regions with their ZIP coverage and
 * their communities, as `listMarkets` answers, and the governed geography commands on them. No
 * create or activate control (OD-W8-09 placeholder: no command exists); no waitlist count (OD-W8-11).
 * Every command is sent at the version on screen and confirmed first; the server decides.
 */

const STATUS: Readonly<Record<string, string>> = Object.freeze({
  ACTIVE: 'Active',
  INACTIVE: 'Inactive',
  OPEN: 'Open',
  CLOSED: 'Closed',
});

function OutcomeView({
  outcome,
  reads,
}: {
  readonly outcome: Outcome;
  readonly reads: ScreenReads;
}) {
  return (
    <OutcomeNotice
      outcome={outcome}
      reads={reads}
      copyOf={(refusal) => geographyCopy(refusal.id)}
    />
  );
}

function Region({
  context,
  region,
  editable,
}: {
  readonly context: FormContext | undefined;
  readonly region: ServiceRegion;
  readonly editable: boolean;
}) {
  return (
    <section
      className="card record"
      aria-labelledby={`region-${region.service_region_id}`}
      data-region={region.service_region_id}
    >
      <div className="record-head">
        <div>
          <p className="kind">Service region</p>
          <h3 id={`region-${region.service_region_id}`}>{region.display_name}</h3>
        </div>
        <span
          className="chip"
          data-tone={region.status === 'OPEN' ? 'good' : undefined}
          data-testid="region-status"
        >
          {STATUS[region.status] ?? region.status}
        </span>
      </div>
      <ZipList label="ZIP codes covered" codes={region.postal_codes} />
      <h4>Communities</h4>
      {region.communities.length === 0 ? (
        <p className="help">No communities.</p>
      ) : (
        <ul className="rows" aria-label={`Communities of ${region.display_name}`}>
          {region.communities.map((community) => (
            <li key={community.community_id}>
              <div className="row-text">
                <span className="row-title">{community.display_name}</span>
                <span className="row-note">
                  ZIP codes attributed:{' '}
                  {community.postal_codes.length === 0 ? 'none' : community.postal_codes.join(', ')}
                </span>
              </div>
            </li>
          ))}
        </ul>
      )}
      <details className="more">
        <summary>Identifier and version numbers</summary>
        <p>
          Region identifier: <code>{region.service_region_id}</code>
        </p>
        <p>
          <CopyButton text={region.service_region_id} name="region identifier" />
        </p>
        <p>
          ZIP coverage: version {String(region.coverage_version)}. Name and state: version{' '}
          {String(region.version)}.
        </p>
      </details>
      {editable && context !== undefined ? (
        <Changes label={`Change ${region.display_name}`}>
          <RegionNameForm key={`n${String(region.version)}`} context={context} region={region} />
          <RegionStateForm
            key={`s${String(region.version)}${region.status}`}
            context={context}
            region={region}
          />
          <CoverageForm key={`c${String(region.version)}`} context={context} region={region} />
          {region.communities.map((community) => (
            <CommunityForm
              key={`${community.community_id}:${String(community.version)}`}
              context={context}
              community={community}
            />
          ))}
        </Changes>
      ) : null}
    </section>
  );
}

function MarketView({
  context,
  market,
  editable,
}: {
  readonly context: FormContext | undefined;
  readonly market: Market;
  readonly editable: boolean;
}) {
  return (
    <section aria-labelledby={`market-${market.market_id}`}>
      <div className="section-title">
        <h2 id={`market-${market.market_id}`}>{market.display_name}</h2>
        <span className="chip" data-tone={market.status === 'ACTIVE' ? 'good' : undefined}>
          {STATUS[market.status] ?? market.status}
        </span>
      </div>
      <dl className="pairs">
        <div>
          <dt>Country</dt>
          <dd>{market.country_code}</dd>
        </div>
        <div>
          <dt>Jurisdiction</dt>
          <dd>{market.jurisdiction_code}</dd>
        </div>
        <div>
          <dt>Time zone</dt>
          <dd>{market.time_zone}</dd>
        </div>
        <div>
          <dt>Version of these details</dt>
          <dd>{String(market.version)}</dd>
        </div>
      </dl>
      {editable && context !== undefined ? (
        <Changes label={`Change ${market.display_name}`}>
          <MarketForm key={String(market.version)} context={context} market={market} />
        </Changes>
      ) : null}
      {market.service_regions.length === 0 ? (
        <Empty icon="pin" title="No service regions." />
      ) : null}
      {market.service_regions.map((region) => (
        <Region
          key={region.service_region_id}
          context={context}
          region={region}
          editable={editable}
        />
      ))}
    </section>
  );
}

export function MarketsScreen() {
  const deps = useCommandDeps();
  const shell = useShell();
  const { reporter } = useServices();
  const { state, refresh, reading } = useMarkets();
  const [outcome, setOutcome] = useState<Outcome | undefined>(undefined);
  const [blocked, setBlocked] = useState<GeographyRefusal | undefined>(undefined);

  useEffect(() => {
    reporter.report({ kind: 'funnel', name: 'markets_opened', route: '/manage/markets' });
  }, [reporter]);

  useReadWhenActionsReturn(shell.actionsAllowed, refresh);

  const listRefusal =
    state.phase === 'failed' ? state.refusal : state.phase === 'ready' ? state.stale : undefined;
  const secondFactor =
    blocked ?? (listRefusal?.effect === 'second_factor' ? listRefusal : undefined);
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

  const context: FormContext | undefined =
    deps === undefined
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
  // mutation controls are not rendered at all while actions are not allowed (specification section 11)
  // and only for a holder of the commands' key: the client hides what the server would refuse
  const editable =
    shell.actionsAllowed &&
    holds(shell.permissions, GEOGRAPHY_MANAGE_PERMISSION) &&
    context !== undefined;

  return (
    <>
      <ScreenHead
        title="Markets"
        lead="Where the service runs: each market, its service regions and the ZIP codes they cover."
        again={{
          what: 'the markets',
          onClick: refresh,
          reading,
          failed: listRefusal !== undefined,
        }}
        aboutTitle="What is not here"
        about={
          <>
            <p data-testid="no-create">
              Markets and regions cannot be created or activated here: that is not built yet, and
              which markets open is the founder&apos;s decision.
            </p>
            {WAITLIST_DEMAND.available ? null : (
              <p data-testid="no-demand">
                Waitlist demand is not shown until a minimum count is decided, because a small count
                can point at a person.
              </p>
            )}
          </>
        }
      />
      {outcome === undefined ? null : (
        <OutcomeView
          outcome={outcome}
          reads={{ failed: listRefusal !== undefined, running: reading }}
        />
      )}
      {state.phase === 'ready' && state.stale !== undefined ? (
        <RefusalNotice
          id={state.stale.id}
          copy={{
            title: 'The markets could not be read again',
            body: 'What is shown may be out of date, so changes are switched off until a read succeeds.',
          }}
          reference={state.stale.reference}
        />
      ) : null}
      {state.phase === 'loading' ? <Reading>Reading the markets.</Reading> : null}
      {state.phase === 'failed' ? (
        <RefusalNotice
          id={state.refusal.id}
          copy={geographyCopy(state.refusal.id)}
          reference={state.refusal.reference}
        />
      ) : null}
      {state.phase === 'ready' && state.data.markets.length === 0 ? (
        <Empty icon="map" title="No market yet.">
          A market cannot be created on this page.
        </Empty>
      ) : null}
      {state.phase === 'ready'
        ? state.data.markets.map((market) => (
            <MarketView
              key={market.market_id}
              context={context}
              market={market}
              editable={editable}
            />
          ))
        : null}
    </>
  );
}
