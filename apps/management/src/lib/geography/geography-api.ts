import type {
  CommunityResponse,
  MarketListResponse,
  MarketResponse,
  ServiceRegionResponse,
} from '@fixora/api-client';

import {
  type CommandDeps,
  type CommandResult,
  keyed,
  readWith,
  submit,
} from '../commands/command-api';
import { coverageBody, marketBody, renameBody, versionBody } from './bodies';
import { type GeographyRefusal, geographyRefusalOf } from './refusals';

/**
 * Every call the markets screen makes (FIX-MGMT-002 D-2): the governed geography routes of
 * FIX-HOME-006 under `/api/v1/manage/`, through the shared mechanics of `command-api.ts`. None is a
 * staff power action (the API's `POWER_ACTIONS` list names none of them), so no recent sign-in is
 * asked; the staff second factor and 8-hour session apply to every route. `getWaitlistDemand` is not
 * called while OD-W8-11 holds its placeholder (`demand.ts`).
 */

export type GeographyResult<T> = CommandResult<T, GeographyRefusal>;

export const readMarkets = (deps: CommandDeps): Promise<GeographyResult<MarketListResponse>> =>
  readWith(deps, geographyRefusalOf, (correlationId) =>
    deps.api.call('listMarkets', { correlationId }),
  );

/** The draft scope of the markets screen: every key and field of it starts with this. */
export const MARKETS_SCOPE = 'markets';

export function updateMarket(
  deps: CommandDeps,
  marketId: string,
  expectedVersion: number,
  change: { readonly displayName?: string | undefined; readonly timeZone?: string | undefined },
): Promise<GeographyResult<MarketResponse>> {
  const body = marketBody(expectedVersion, change);
  return submit(deps, geographyRefusalOf, `${MARKETS_SCOPE}:market:${marketId}`, body, (intent) =>
    deps.api.call('updateMarket', { params: { marketId }, body, ...keyed(intent) }),
  );
}

export function renameServiceRegion(
  deps: CommandDeps,
  serviceRegionId: string,
  expectedVersion: number,
  displayName: string,
): Promise<GeographyResult<ServiceRegionResponse>> {
  const body = renameBody(expectedVersion, displayName);
  return submit(
    deps,
    geographyRefusalOf,
    `${MARKETS_SCOPE}:region-name:${serviceRegionId}`,
    body,
    (intent) =>
      deps.api.call('renameServiceRegion', { params: { serviceRegionId }, body, ...keyed(intent) }),
  );
}

export function replaceCoverage(
  deps: CommandDeps,
  serviceRegionId: string,
  expectedVersion: number,
  postalCodes: readonly string[],
  /** Re-applying the current list (plan M5) keeps its own key, apart from a typed replacement. */
  purpose: 'replace' | 'reapply' = 'replace',
): Promise<GeographyResult<ServiceRegionResponse>> {
  const body = coverageBody(expectedVersion, postalCodes);
  return submit(
    deps,
    geographyRefusalOf,
    `${MARKETS_SCOPE}:${purpose === 'reapply' ? 'reapply' : 'coverage'}:${serviceRegionId}`,
    body,
    (intent) =>
      deps.api.call('updateServiceRegionCoverage', {
        params: { serviceRegionId },
        body,
        ...keyed(intent),
      }),
  );
}

export function openServiceRegion(
  deps: CommandDeps,
  serviceRegionId: string,
  expectedVersion: number,
): Promise<GeographyResult<ServiceRegionResponse>> {
  const body = versionBody(expectedVersion);
  return submit(
    deps,
    geographyRefusalOf,
    `${MARKETS_SCOPE}:open:${serviceRegionId}`,
    body,
    (intent) =>
      deps.api.call('openServiceRegion', { params: { serviceRegionId }, body, ...keyed(intent) }),
  );
}

export function closeServiceRegion(
  deps: CommandDeps,
  serviceRegionId: string,
  expectedVersion: number,
): Promise<GeographyResult<ServiceRegionResponse>> {
  const body = versionBody(expectedVersion);
  return submit(
    deps,
    geographyRefusalOf,
    `${MARKETS_SCOPE}:close:${serviceRegionId}`,
    body,
    (intent) =>
      deps.api.call('closeServiceRegion', { params: { serviceRegionId }, body, ...keyed(intent) }),
  );
}

export function renameCommunity(
  deps: CommandDeps,
  communityId: string,
  expectedVersion: number,
  displayName: string,
): Promise<GeographyResult<CommunityResponse>> {
  const body = renameBody(expectedVersion, displayName);
  return submit(
    deps,
    geographyRefusalOf,
    `${MARKETS_SCOPE}:community:${communityId}`,
    body,
    (intent) =>
      deps.api.call('renameCommunity', { params: { communityId }, body, ...keyed(intent) }),
  );
}
