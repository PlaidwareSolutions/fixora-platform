'use client';

import { StateView } from '@fixora/staff-shell';
import { useEffect, useRef, useState } from 'react';

import { GEOGRAPHY_MANAGE_PERMISSION, holds } from '../../lib/access';
import { useServices } from '../../lib/app-context';
import { useCommandDeps } from '../../lib/commands/use-command-deps';
import { WAITLIST_DEMAND } from '../../lib/geography/demand';
import { type GeographyRefusal, geographyCopy } from '../../lib/geography/refusals';
import { type Market, type ServiceRegion, useMarkets } from '../../lib/geography/use-markets';
import { useShell } from '../../lib/shell-context';
import { NotForRealData } from '../common/not-for-real-data';
import { RefusalNotice } from '../common/refusal-notice';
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

function OutcomeView({ outcome }: { readonly outcome: Outcome }) {
  if (outcome.kind === 'refused') {
    return (
      <RefusalNotice
        id={outcome.refusal.id}
        copy={geographyCopy(outcome.refusal.id)}
        reference={outcome.refusal.reference}
      />
    );
  }
  return (
    <section className="notice-box" role="status" data-testid="outcome">
      <h2>{outcome.title}</h2>
      {typeof outcome.detail === 'string' ? <p>{outcome.detail}</p> : outcome.detail}
    </section>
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
      className="region"
      aria-labelledby={`region-${region.service_region_id}`}
      data-region={region.service_region_id}
    >
      <h3 id={`region-${region.service_region_id}`}>Region: {region.display_name}</h3>
      <dl>
        <dt>State</dt>
        <dd data-testid="region-status">{STATUS[region.status] ?? region.status}</dd>
        <dt>Coverage version</dt>
        <dd>{String(region.coverage_version)}</dd>
        <dt>Record version</dt>
        <dd>{String(region.version)}</dd>
      </dl>
      <ZipList label="ZIP codes covered" codes={region.postal_codes} />
      {region.communities.length === 0 ? (
        <p>No communities.</p>
      ) : (
        <table>
          <caption>Communities of {region.display_name}</caption>
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">ZIP codes attributed</th>
            </tr>
          </thead>
          <tbody>
            {region.communities.map((community) => (
              <tr key={community.community_id}>
                <td>{community.display_name}</td>
                <td>
                  {community.postal_codes.length === 0 ? 'none' : community.postal_codes.join(', ')}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {editable && context !== undefined ? (
        <>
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
        </>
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
    <section className="market" aria-labelledby={`market-${market.market_id}`}>
      <h2 id={`market-${market.market_id}`}>{market.display_name}</h2>
      <dl>
        <dt>Country</dt>
        <dd>{market.country_code}</dd>
        <dt>Jurisdiction</dt>
        <dd>{market.jurisdiction_code}</dd>
        <dt>Time zone</dt>
        <dd>{market.time_zone}</dd>
        <dt>State</dt>
        <dd>{STATUS[market.status] ?? market.status}</dd>
        <dt>Record version</dt>
        <dd>{String(market.version)}</dd>
      </dl>
      {editable && context !== undefined ? (
        <MarketForm key={String(market.version)} context={context} market={market} />
      ) : null}
      {market.service_regions.length === 0 ? <p>No service regions.</p> : null}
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

  // specification section 11: when actions come back (online again, or the access re-check answers
  // after a failure), the current versions are read before any edit is offered
  const allowedBefore = useRef(shell.actionsAllowed);
  useEffect(() => {
    if (shell.actionsAllowed && !allowedBefore.current) refresh();
    allowedBefore.current = shell.actionsAllowed;
  }, [shell.actionsAllowed, refresh]);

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
      <h1>Markets</h1>
      <NotForRealData />
      <p className="notice" data-testid="no-create">
        Markets and regions cannot be created or activated here: no such command exists yet, and
        which markets open is the founder&apos;s decision (OD-W8-09).
      </p>
      {WAITLIST_DEMAND.available ? null : (
        <p className="notice" data-testid="no-demand">
          Waitlist demand is not shown until a minimum count is decided, because a small count can
          point at a person (OD-W8-11).
        </p>
      )}
      <p>
        <button type="button" onClick={refresh} disabled={reading}>
          Read the markets again
        </button>
      </p>
      {outcome === undefined ? null : <OutcomeView outcome={outcome} />}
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
      {state.phase === 'loading' ? <p role="status">Reading the markets.</p> : null}
      {state.phase === 'failed' ? (
        <RefusalNotice
          id={state.refusal.id}
          copy={geographyCopy(state.refusal.id)}
          reference={state.refusal.reference}
        />
      ) : null}
      {state.phase === 'ready' && state.markets.length === 0 ? <p>No markets.</p> : null}
      {state.phase === 'ready'
        ? state.markets.map((market) => (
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
