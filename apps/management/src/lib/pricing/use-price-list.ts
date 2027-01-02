'use client';

import type { PolicyVersionDetailResponse } from '@fixora/api-client';
import { useCallback, useRef } from 'react';

import type { CommandDeps } from '../commands/command-api';
import { BASE_REFUSAL_COPY, type BaseRefusalId, type Refusal } from '../commands/refusals';
import { type ScreenRead, useScreenRead } from '../commands/use-screen-read';
import { readMarkets } from '../geography/geography-api';
import { plainName } from '../plain';
import { type PoliciesResult, readVersion, readVersions } from '../policies/policies-api';
import type { PolicyRefusal } from '../policies/refusals';
import { readTrades } from '../trades/trades-api';
import { PRICE_POLICY, type PricedVersion, type TradeName, isLive } from './price-list';

/**
 * The price list in one read (FIX-MGMT-008): the versions, the amounts of those that still say
 * something, the trades and, for who may read them, the markets. Without the versions or the trades
 * there is no list, so either failure is the screen's; without the markets only their names and the
 * choice of one are missing, and the screen says so.
 */
export interface PriceListData {
  readonly versions: readonly PricedVersion[];
  readonly trades: readonly TradeName[];
  readonly markets: readonly { readonly id: string; readonly label: string }[] | undefined;
  /** The markets were asked for and could not be read. */
  readonly marketsUnread: boolean;
  /** Names of markets and service regions, by id. */
  readonly places: ReadonlyMap<string, string>;
}

const REPORT = Object.freeze({ name: 'price_list_load_failed', route: '/manage/pricing' });

/** The trades screen's refusal, by what both screens share; one only it has words for is "refused". */
const sharedRefusal = ({ id, effect, reference }: Refusal<string>): PolicyRefusal => ({
  id: Object.hasOwn(BASE_REFUSAL_COPY, id) ? (id as BaseRefusalId) : 'refused',
  effect,
  reference,
});

export function usePriceList(withMarkets: boolean): ScreenRead<PriceListData, PolicyRefusal> {
  // the content of a version never changes, so its amount is asked for once while the page is open
  const known = useRef(new Map<string, PolicyVersionDetailResponse['values']>());
  const read = useCallback(
    async (deps: CommandDeps): Promise<PoliciesResult<PriceListData>> => {
      const [versions, trades, markets] = await Promise.all([
        readVersions(deps, PRICE_POLICY),
        readTrades(deps),
        withMarkets ? readMarkets(deps) : undefined,
      ]);
      if (!versions.ok) return versions;
      if (!trades.ok) return { ok: false, refusal: sharedRefusal(trades.refusal) };
      const now = Date.now();
      const priced = await Promise.all(
        versions.data.versions.map(async (version): Promise<PoliciesResult<PricedVersion>> => {
          const id = version.policy_version_id;
          const kept = known.current.get(id);
          if (kept !== undefined || !isLive(version, now)) {
            return { ok: true, replayed: false, data: { ...version, values: kept } };
          }
          const detail = await readVersion(deps, id);
          if (!detail.ok) return detail;
          known.current.set(id, detail.data.values);
          return { ok: true, replayed: false, data: { ...version, values: detail.data.values } };
        }),
      );
      const list: PricedVersion[] = [];
      for (const one of priced) {
        if (!one.ok) return one;
        list.push(one.data);
      }
      const places = new Map<string, string>();
      const offered = markets?.ok === true ? markets.data.markets : undefined;
      for (const market of offered ?? []) {
        places.set(market.market_id, market.display_name);
        for (const region of market.service_regions) {
          places.set(region.service_region_id, `${region.display_name} (${market.display_name})`);
        }
      }
      return {
        ok: true,
        replayed: false,
        data: {
          versions: list,
          trades: trades.data.trades.map((trade) => ({
            id: trade.id,
            label: tradeLabel(trade.trade_code),
            active: trade.retired_at === null,
          })),
          markets: offered?.map((market) => ({ id: market.market_id, label: market.display_name })),
          marketsUnread: markets?.ok === false,
          places,
        },
      };
    },
    [withMarkets],
  );
  return useScreenRead(read, REPORT, (list) => list.marketsUnread);
}

/** The pilot trade a manager may not know by its code. */
const tradeLabel = (code: string): string =>
  code === 'HVAC' ? 'Heating and cooling' : plainName(code);
