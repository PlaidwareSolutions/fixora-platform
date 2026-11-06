import type { QueryRow, Transaction } from '@fixora/platform-database';

import type { ReferenceRepository, Skill, Trade } from '../../domain/aggregates/model.js';
import { assertThat, isCode, isRecord, isUuid } from '../../domain/value-objects/checks.js';
import { assertTransaction, write } from './sql.js';

/** Trades and skills (FIX-SUP-001 decision D-12): opaque codes as data; no list is seeded. */

interface TradeRow extends QueryRow {
  readonly id: string;
  readonly trade_code: string;
}

interface SkillRow extends QueryRow {
  readonly id: string;
  readonly trade_id: string;
  readonly skill_code: string;
}

const toTrade = (row: TradeRow): Trade => Object.freeze({ id: row.id, tradeCode: row.trade_code });
const toSkill = (row: SkillRow): Skill =>
  Object.freeze({ id: row.id, tradeId: row.trade_id, skillCode: row.skill_code });

export function createReferenceRepository(): ReferenceRepository {
  return Object.freeze<ReferenceRepository>({
    async createTrade(tx: Transaction, input) {
      const operation = 'createTrade';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isCode(input.tradeCode), operation, 'tradeCode', 'an upper-case code');
      const { rows } = await write<TradeRow>(
        tx,
        'INSERT INTO supply.trades (trade_code) VALUES ($1) RETURNING id, trade_code',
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
         RETURNING id, trade_id, skill_code`,
        [input.tradeId, input.skillCode],
      );
      const row = rows[0];
      if (row === undefined) throw new Error(`${operation}: the inserted skill cannot be read`);
      return toSkill(row);
    },

    async listTrades(tx: Transaction) {
      assertTransaction(tx, 'listTrades');
      const { rows } = await tx.query<TradeRow>(
        'SELECT id, trade_code FROM supply.trades ORDER BY trade_code',
      );
      return Object.freeze(rows.map(toTrade));
    },

    async listSkills(tx: Transaction, tradeId: string) {
      assertTransaction(tx, 'listSkills');
      assertThat(isUuid(tradeId), 'listSkills', 'tradeId', 'a lowercase uuid');
      const { rows } = await tx.query<SkillRow>(
        'SELECT id, trade_id, skill_code FROM supply.skills WHERE trade_id = $1 ORDER BY skill_code',
        [tradeId],
      );
      return Object.freeze(rows.map(toSkill));
    },
  });
}

export const referenceRepository: ReferenceRepository = createReferenceRepository();
