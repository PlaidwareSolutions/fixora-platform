'use client';

import type { MarketListResponse } from '@fixora/api-client';

import { type ScreenRead, useScreenRead } from '../commands/use-screen-read';
import { readMarkets } from './geography-api';
import type { GeographyRefusal } from './refusals';

/** The markets read (FIX-MGMT-002 D-3), through the shared screen read. */

export type Market = MarketListResponse['markets'][number];
export type ServiceRegion = Market['service_regions'][number];
export type Community = ServiceRegion['communities'][number];

const REPORT = Object.freeze({ name: 'markets_load_failed', route: '/manage/markets' });

export function useMarkets(): ScreenRead<MarketListResponse, GeographyRefusal> {
  return useScreenRead(readMarkets, REPORT);
}
