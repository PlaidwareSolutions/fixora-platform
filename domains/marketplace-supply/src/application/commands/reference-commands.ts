import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import {
  SUPPLY_REFERENCE_RETIRED,
  SUPPLY_REFERENCE_UNKNOWN,
  SUPPLY_WRITE_CONFLICT,
} from '../../domain/errors/supply-errors.js';
import { isCode } from '../../domain/value-objects/checks.js';
import type { Trade } from '../../domain/aggregates/model.js';
import { type SkillView, type TradeView, toSkillView, toTradeView } from '../queries/dto.js';
import {
  type CommandResult,
  type SupplyRuntime,
  type UserActor,
  assertUserActor,
  auditActor,
  observed,
  readBody,
  readId,
  readReasonCode,
  requestInvalid,
} from './runtime.js';

/**
 * The reference-data commands of FIX-SUP-006 (exit-readiness plan D-5, founder round 20): platform
 * staff create the trades and skills the pilot uses through the audited staff script, as data. The
 * codes are opaque (`^[A-Z][A-Z0-9_]{0,63}$`, the code pattern of every Supply code), never renamed
 * and never deleted: a renamed trade is a new code. There is no update and no delete command.
 *
 * Idempotency: the code is the natural key. A retry of the same HTTP request (same `Idempotency-Key`)
 * is replayed by the API pipeline and never reaches the command (FIX-API-003); a second create of a
 * code that already exists is a conflict, `SUPPLY_WRITE_CONFLICT`, never a second row (the unique
 * constraints `trades_trade_code_key` and `skills_trade_skill_key` back the read below against a
 * concurrent create). No event: specification section 9 names none for reference data, and none is
 * invented. Each create writes one audit row (actor, action, the new id and code).
 */

export interface CreateTradeInput {
  readonly actor: UserActor;
  readonly operationId: string;
  readonly body: unknown;
}

export interface CreateSkillInput {
  readonly actor: UserActor;
  readonly operationId: string;
  readonly tradeId: string;
  readonly body: unknown;
}

function readCode(body: Readonly<Record<string, unknown>>, field: string): string {
  const value = body[field];
  if (!isCode(value)) throw requestInvalid([field]);
  return value;
}

/** `CreateTrade`: one trade code, refused as a conflict when the code exists. */
export async function createTrade(
  runtime: SupplyRuntime,
  tx: Transaction,
  input: CreateTradeInput,
): Promise<CommandResult<TradeView>> {
  const name = 'CreateTrade';
  const actor = assertUserActor(input.actor, name);
  return observed(runtime, name, undefined, async () => {
    const body = readBody(input.body, ['trade_code']);
    const tradeCode = readCode(body, 'trade_code');
    const existing = await runtime.reference.listTrades(tx);
    if (existing.some((trade) => trade.tradeCode === tradeCode)) {
      throw new AppError(SUPPLY_WRITE_CONFLICT, { details: { fields: ['trade_code'] } });
    }
    const created = await runtime.reference.createTrade(tx, { tradeCode });
    await runtime.audit(tx, {
      actor: auditActor(actor),
      action: 'trade.create',
      resource: { type: 'trade', id: created.id },
      after: { trade_code: created.tradeCode },
    });
    return { outcome: 'created', aggregateId: created.id, data: toTradeView(created, []) };
  });
}

/** `CreateSkill`: one skill code under an existing trade, refused as a conflict when it exists there. */
export async function createSkill(
  runtime: SupplyRuntime,
  tx: Transaction,
  input: CreateSkillInput,
): Promise<CommandResult<SkillView>> {
  const name = 'CreateSkill';
  const actor = assertUserActor(input.actor, name);
  return observed(runtime, name, undefined, async () => {
    const tradeId = readId(input.tradeId, 'trade_id');
    const body = readBody(input.body, ['skill_code']);
    const skillCode = readCode(body, 'skill_code');
    const trade = (await runtime.reference.listTrades(tx)).find(
      (candidate) => candidate.id === tradeId,
    );
    if (trade === undefined) {
      throw new AppError(SUPPLY_REFERENCE_UNKNOWN, { details: { fields: ['trade_id'] } });
    }
    // FIX-SUP-007 (D-7 c): a retired trade is no new choice, so it gains no skill; read FOR SHARE so
    // the check serialises against a retire of the trade (review of 2026-11-28)
    if ((await runtime.app.retiredTradeIds(tx, [trade.id])).has(trade.id)) {
      throw new AppError(SUPPLY_REFERENCE_RETIRED, { details: { fields: ['trade_id'] } });
    }
    const siblings = await runtime.reference.listSkills(tx, trade.id);
    if (siblings.some((skill) => skill.skillCode === skillCode)) {
      throw new AppError(SUPPLY_WRITE_CONFLICT, { details: { fields: ['skill_code'] } });
    }
    const created = await runtime.reference.createSkill(tx, { tradeId: trade.id, skillCode });
    await runtime.audit(tx, {
      actor: auditActor(actor),
      action: 'skill.create',
      resource: { type: 'skill', id: created.id },
      after: { trade_id: trade.id, trade_code: trade.tradeCode, skill_code: created.skillCode },
    });
    return { outcome: 'created', aggregateId: created.id, data: toSkillView(created, trade) };
  });
}

// retirement (FIX-SUP-007) -----------------------------------------------------------------------

/**
 * `RetireTrade` and `RetireSkill` (FIX-SUP-007 plan D-8; OD-W8-23 A, OD-W8-24 A): platform staff
 * retire a code with a reason, as a power action declared at the route. A retired code is hidden from
 * new choices and refused for new results, and kept on every record that holds it; nothing is renamed
 * or deleted, and nothing un-retires it. Retiring a trade does not stamp its skills: a skill of a
 * retired trade is retired by derivation. Retiring a retired code is idempotent: the current view,
 * no write and no audit row. No event: section 9 names none for reference data.
 */
export interface RetireTradeInput {
  readonly actor: UserActor;
  readonly operationId: string;
  readonly tradeId: string;
  readonly body: unknown;
}

export interface RetireSkillInput {
  readonly actor: UserActor;
  readonly operationId: string;
  readonly skillId: string;
  readonly body: unknown;
}

/** A trade as staff read it after a retire: its id, code, when it was retired and its skills. */
async function retiredTradeView(runtime: SupplyRuntime, tx: Transaction, trade: Trade) {
  return toTradeView(trade, await runtime.reference.listSkills(tx, trade.id));
}

export async function retireTrade(
  runtime: SupplyRuntime,
  tx: Transaction,
  input: RetireTradeInput,
): Promise<CommandResult<TradeView>> {
  const name = 'RetireTrade';
  const actor = assertUserActor(input.actor, name);
  return observed(runtime, name, undefined, async () => {
    const tradeId = readId(input.tradeId, 'trade_id');
    const body = readBody(input.body, ['reason_code']);
    const reasonCode = readReasonCode(body);
    const result = await runtime.reference.retireTrade(tx, tradeId, runtime.clock());
    if (result === undefined) {
      throw new AppError(SUPPLY_REFERENCE_UNKNOWN, { details: { fields: ['trade_id'] } });
    }
    const data = await retiredTradeView(runtime, tx, result.trade);
    if (!result.retired) return { outcome: 'unchanged', aggregateId: tradeId, data };
    await runtime.audit(tx, {
      actor: auditActor(actor),
      action: 'trade.retire',
      resource: { type: 'trade', id: tradeId },
      reason: reasonCode,
      before: { trade_code: result.trade.tradeCode, retired: false },
      after: { trade_code: result.trade.tradeCode, retired: true },
    });
    return { outcome: 'changed', aggregateId: tradeId, data };
  });
}

export async function retireSkill(
  runtime: SupplyRuntime,
  tx: Transaction,
  input: RetireSkillInput,
): Promise<CommandResult<SkillView>> {
  const name = 'RetireSkill';
  const actor = assertUserActor(input.actor, name);
  return observed(runtime, name, undefined, async () => {
    const skillId = readId(input.skillId, 'skill_id');
    const body = readBody(input.body, ['reason_code']);
    const reasonCode = readReasonCode(body);
    const result = await runtime.reference.retireSkill(tx, skillId, runtime.clock());
    if (result === undefined) {
      throw new AppError(SUPPLY_REFERENCE_UNKNOWN, { details: { fields: ['skill_id'] } });
    }
    const trade = await runtime.reference.findTrade(tx, result.skill.tradeId);
    if (trade === undefined) throw new Error(`${name}: the skill's trade cannot be read`);
    const data = toSkillView(result.skill, trade);
    if (!result.retired) return { outcome: 'unchanged', aggregateId: skillId, data };
    await runtime.audit(tx, {
      actor: auditActor(actor),
      action: 'skill.retire',
      resource: { type: 'skill', id: skillId },
      reason: reasonCode,
      before: { trade_code: trade.tradeCode, skill_code: result.skill.skillCode, retired: false },
      after: { trade_code: trade.tradeCode, skill_code: result.skill.skillCode, retired: true },
    });
    return { outcome: 'changed', aggregateId: skillId, data };
  });
}
