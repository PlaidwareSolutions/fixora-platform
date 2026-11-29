import type { QueryRow, Transaction } from '@fixora/platform-database';

import type { ReferenceRepository, Skill, Trade } from '../../domain/aggregates/model.js';
import { assertThat, isCode, isDate, isRecord, isUuid } from '../../domain/value-objects/checks.js';
import { assertTransaction, write } from './sql.js';

/**
 * Trades and skills (FIX-SUP-001 decision D-12): opaque codes as data; no list is seeded. FIX-SUP-007
 * (OD-W8-23 A, migration 0090): a row is retired by setting `retired_at` once; nothing is renamed,
 * deleted or un-retired (the guard trigger refuses each).
 */

interface TradeRow extends QueryRow {
  readonly id: string;
  readonly trade_code: string;
  readonly retired_at: Date | null;
}

interface SkillRow extends QueryRow {
  readonly id: string;
  readonly trade_id: string;
  readonly skill_code: string;
  readonly retired_at: Date | null;
}

const TRADE_COLUMNS = 'id, trade_code, retired_at';
const SKILL_COLUMNS = 'id, trade_id, skill_code, retired_at';

const toTrade = (row: TradeRow): Trade =>
  Object.freeze({ id: row.id, tradeCode: row.trade_code, retiredAt: row.retired_at });
const toSkill = (row: SkillRow): Skill =>
  Object.freeze({
    id: row.id,
    tradeId: row.trade_id,
    skillCode: row.skill_code,
    retiredAt: row.retired_at,
  });

async function findTradeRow(tx: Transaction, id: string): Promise<Trade | undefined> {
  assertTransaction(tx, 'findTrade');
  if (!isUuid(id)) return undefined;
  const { rows } = await tx.query<TradeRow>(
    `SELECT ${TRADE_COLUMNS} FROM supply.trades WHERE id = $1`,
    [id],
  );
  const row = rows[0];
  return row === undefined ? undefined : toTrade(row);
}

async function findSkillRow(tx: Transaction, id: string): Promise<Skill | undefined> {
  assertTransaction(tx, 'findSkill');
  if (!isUuid(id)) return undefined;
  const { rows } = await tx.query<SkillRow>(
    `SELECT ${SKILL_COLUMNS} FROM supply.skills WHERE id = $1`,
    [id],
  );
  const row = rows[0];
  return row === undefined ? undefined : toSkill(row);
}

export function createReferenceRepository(): ReferenceRepository {
  return Object.freeze<ReferenceRepository>({
    async createTrade(tx: Transaction, input) {
      const operation = 'createTrade';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isCode(input.tradeCode), operation, 'tradeCode', 'an upper-case code');
      const { rows } = await write<TradeRow>(
        tx,
        `INSERT INTO supply.trades (trade_code) VALUES ($1) RETURNING ${TRADE_COLUMNS}`,
        [input.tradeCode],
      );
      const row = rows[0];
      if (row === undefined) throw new Error(`${operation}: the inserted trade cannot be read`);
      return toTrade(row);
    },

    async createSkill(tx: Transaction, input) {
      const operation = 'createSkill';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isUuid(input.tradeId), operation, 'tradeId', 'a lowercase uuid');
      assertThat(isCode(input.skillCode), operation, 'skillCode', 'an upper-case code');
      const { rows } = await write<SkillRow>(
        tx,
        `INSERT INTO supply.skills (trade_id, skill_code) VALUES ($1, $2)
         RETURNING ${SKILL_COLUMNS}`,
        [input.tradeId, input.skillCode],
      );
      const row = rows[0];
      if (row === undefined) throw new Error(`${operation}: the inserted skill cannot be read`);
      return toSkill(row);
    },

    async listTrades(tx: Transaction) {
      assertTransaction(tx, 'listTrades');
      const { rows } = await tx.query<TradeRow>(
        `SELECT ${TRADE_COLUMNS} FROM supply.trades ORDER BY trade_code`,
      );
      return Object.freeze(rows.map(toTrade));
    },

    async listSkills(tx: Transaction, tradeId: string) {
      assertTransaction(tx, 'listSkills');
      assertThat(isUuid(tradeId), 'listSkills', 'tradeId', 'a lowercase uuid');
      const { rows } = await tx.query<SkillRow>(
        `SELECT ${SKILL_COLUMNS} FROM supply.skills WHERE trade_id = $1 ORDER BY skill_code`,
        [tradeId],
      );
      return Object.freeze(rows.map(toSkill));
    },

    async listActiveTrades(tx: Transaction) {
      assertTransaction(tx, 'listActiveTrades');
      const { rows } = await tx.query<TradeRow>(
        `SELECT ${TRADE_COLUMNS} FROM supply.trades WHERE retired_at IS NULL ORDER BY trade_code`,
      );
      return Object.freeze(rows.map(toTrade));
    },

    async listRetiredTradesInZones(tx: Transaction, contractorId: string) {
      assertTransaction(tx, 'listRetiredTradesInZones');
      if (!isUuid(contractorId)) return Object.freeze([]);
      const { rows } = await tx.query<TradeRow>(
        `SELECT DISTINCT t.id, t.trade_code, t.retired_at
           FROM supply.service_zones z JOIN supply.trades t ON t.id = z.trade_id
          WHERE z.contractor_id = $1 AND t.retired_at IS NOT NULL
          ORDER BY t.trade_code`,
        [contractorId],
      );
      return Object.freeze(rows.map(toTrade));
    },

    findTrade: findTradeRow,
    findSkill: findSkillRow,

    async retireTrade(tx: Transaction, id: string, at: Date) {
      const operation = 'retireTrade';
      assertTransaction(tx, operation);
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isDate(at), operation, 'at', 'a Date');
      // only an active row is written, so a concurrent retire writes once and the first instant stays
      const { rows } = await write<TradeRow>(
        tx,
        `UPDATE supply.trades SET retired_at = $2 WHERE id = $1 AND retired_at IS NULL
         RETURNING ${TRADE_COLUMNS}`,
        [id, at],
      );
      const updated = rows[0];
      if (updated !== undefined) return Object.freeze({ trade: toTrade(updated), retired: true });
      const current = await findTradeRow(tx, id);
      return current === undefined ? undefined : Object.freeze({ trade: current, retired: false });
    },

    async retireSkill(tx: Transaction, id: string, at: Date) {
      const operation = 'retireSkill';
      assertTransaction(tx, operation);
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isDate(at), operation, 'at', 'a Date');
      const { rows } = await write<SkillRow>(
        tx,
        `UPDATE supply.skills SET retired_at = $2 WHERE id = $1 AND retired_at IS NULL
         RETURNING ${SKILL_COLUMNS}`,
        [id, at],
      );
      const updated = rows[0];
      if (updated !== undefined) return Object.freeze({ skill: toSkill(updated), retired: true });
      const current = await findSkillRow(tx, id);
      return current === undefined ? undefined : Object.freeze({ skill: current, retired: false });
    },
  });
}

export const referenceRepository: ReferenceRepository = createReferenceRepository();
