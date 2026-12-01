import type { SkillResponse, TradeResponse, TradesWithSkillsResponse } from '@fixora/api-client';

import {
  type CommandDeps,
  type CommandResult,
  keyed,
  readWith,
  submit,
} from '../commands/command-api';
import { type TradeRefusal, tradeRefusalOf } from './refusals';

/**
 * Every call the trades screen makes (FIX-MGMT-003 D-2): the Marketplace Supply staff routes of
 * FIX-SUP-006 and FIX-SUP-007 under `/api/v1/manage/`, through the shared command layer. The four
 * commands are staff power actions (a sign-in within the last 15 minutes; `POWER_ACTIONS` in
 * `apps/api/src/staff-routes.test.ts`): the server refuses without it, and the screen answers with
 * the step-up, then the same request with the same key.
 */

export type TradesResult<T> = CommandResult<T, TradeRefusal>;

export const readTrades = (deps: CommandDeps): Promise<TradesResult<TradesWithSkillsResponse>> =>
  readWith(deps, tradeRefusalOf, (correlationId) =>
    deps.api.call('listTradesWithSkills', { correlationId }),
  );

/** The draft scope of the trades screen: every key and field of it starts with this. */
export const TRADES_SCOPE = 'trades';

export function createTrade(
  deps: CommandDeps,
  tradeCode: string,
): Promise<TradesResult<TradeResponse>> {
  const body = { trade_code: tradeCode };
  return submit(deps, tradeRefusalOf, `${TRADES_SCOPE}:create-trade`, body, (intent) =>
    deps.api.call('createTrade', { body, ...keyed(intent) }),
  );
}

export function createSkill(
  deps: CommandDeps,
  tradeId: string,
  skillCode: string,
): Promise<TradesResult<SkillResponse>> {
  const body = { skill_code: skillCode };
  return submit(deps, tradeRefusalOf, `${TRADES_SCOPE}:create-skill:${tradeId}`, body, (intent) =>
    deps.api.call('createSkill', { params: { tradeId }, body, ...keyed(intent) }),
  );
}

export function retireTrade(
  deps: CommandDeps,
  tradeId: string,
  reasonCode: string,
): Promise<TradesResult<TradeResponse>> {
  const body = { reason_code: reasonCode };
  return submit(deps, tradeRefusalOf, `${TRADES_SCOPE}:retire-trade:${tradeId}`, body, (intent) =>
    deps.api.call('retireTrade', { params: { tradeId }, body, ...keyed(intent) }),
  );
}

export function retireSkill(
  deps: CommandDeps,
  skillId: string,
  reasonCode: string,
): Promise<TradesResult<SkillResponse>> {
  const body = { reason_code: reasonCode };
  return submit(deps, tradeRefusalOf, `${TRADES_SCOPE}:retire-skill:${skillId}`, body, (intent) =>
    deps.api.call('retireSkill', { params: { skillId }, body, ...keyed(intent) }),
  );
}
