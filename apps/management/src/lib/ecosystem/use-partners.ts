'use client';

import { type ScreenRead, useScreenRead } from '../commands/use-screen-read';
import {
  type Overview,
  type OverviewScope,
  type PartnerDetail,
  readOverview,
  readPartnerDetail,
} from './ecosystem-api';
import type { EcosystemRefusal } from './refusals';

/** The partners screen's reads (FIX-MGMT-009 D-3), through the shared screen read. */

const OVERVIEW_REPORT = Object.freeze({ name: 'partners_load_failed', route: '/manage/partners' });
const DETAIL_REPORT = Object.freeze({ name: 'partner_load_failed', route: '/manage/partners' });

/** The partners, and (by key) the integrations and the open items needing a person. */
export function useOverview(scope: OverviewScope): ScreenRead<Overview, EcosystemRefusal> {
  return useScreenRead((deps) => readOverview(deps, scope), OVERVIEW_REPORT);
}

/**
 * One partner's entitlements and the status of each of its integrations. The read is fixed when the
 * component mounts, so its parent keys it by the partner and the integration ids.
 */
export function usePartnerDetail(
  partnerId: string,
  integrationIds: readonly string[],
): ScreenRead<PartnerDetail, EcosystemRefusal> {
  return useScreenRead((deps) => readPartnerDetail(deps, partnerId, integrationIds), DETAIL_REPORT);
}
