'use client';

import type { TradesWithSkillsResponse } from '@fixora/api-client';

import { type ScreenRead, useScreenRead } from '../commands/use-screen-read';
import type { TradeRefusal } from './refusals';
import { readTrades } from './trades-api';

/** The trades read (FIX-MGMT-003 D-3), through the shared screen read. */

export type Trade = TradesWithSkillsResponse['trades'][number];
export type Skill = Trade['skills'][number];

const REPORT = Object.freeze({ name: 'trades_load_failed', route: '/manage/trades' });

export function useTrades(): ScreenRead<TradesWithSkillsResponse, TradeRefusal> {
  return useScreenRead(readTrades, REPORT);
}
