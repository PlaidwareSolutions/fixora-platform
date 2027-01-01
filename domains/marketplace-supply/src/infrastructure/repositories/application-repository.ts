import type { QueryRow, Transaction } from '@fixora/platform-database';

import { assertThat, isCode, isDate, isUuid } from '../../domain/value-objects/checks.js';
import { assertTransaction, write } from './sql.js';

/**
 * The reads and the two small writes the command layer needs beside the aggregates' repositories
 * (FIX-SUP-002 decisions D6, D12, D14). Domain-private. A foreign key is never the only check: the
 * command validates ids first so a refusal is a 4xx, not `SUPPLY_WRITE_REJECTED`.
 */

export interface ManualConfirmation {
  readonly technicianId: string;
  readonly step: 'PAYMENT_READINESS';
  readonly confirmedByUserId: string;
  readonly reasonCode: string;
  readonly confirmedAt: Date;
}

export interface ApplicationRepository {
  /** The contractor of a technician, or `undefined`: the organization a route resolves (H-3). */
  contractorIdOfTechnician(tx: Transaction, technicianId: string): Promise<string | undefined>;
  contractorIdOfCredential(tx: Transaction, credentialId: string): Promise<string | undefined>;
  /** The technician of a contractor who is this user, if any (the unique key makes it one). */
  findTechnicianIdByUser(
    tx: Transaction,
    contractorId: string,
    userId: string,
  ): Promise<string | undefined>;
  /**
   * The oldest open slot of a contractor a technician-role member could claim (decision D8):
   * `INVITED` with no person. Only its id and version; how many others are open is not read.
   */
  oldestClaimableTechnician(
    tx: Transaction,
    contractorId: string,
  ): Promise<ClaimableTechnician | undefined>;
  /** The subset of the ids that exist. */
  existingSkillIds(tx: Transaction, ids: readonly string[]): Promise<ReadonlySet<string>>;
  existingTradeIds(tx: Transaction, ids: readonly string[]): Promise<ReadonlySet<string>>;
  /**
   * FIX-SUP-007 (OD-W8-23 A): the subset of the ids that are retired. A skill is retired when its
   * own row or its trade's row is; an id that does not exist is not in the answer (the caller's
   * `existing*` check refuses it first).
   */
  retiredSkillIds(tx: Transaction, ids: readonly string[]): Promise<ReadonlySet<string>>;
  retiredTradeIds(tx: Transaction, ids: readonly string[]): Promise<ReadonlySet<string>>;
  /** Sets `approved_at` and `approved_by_user_id` once; a profile already approved is left as it is. */
  approveServiceProfile(
    tx: Transaction,
    input: { readonly technicianId: string; readonly userId: string; readonly at: Date },
  ): Promise<void>;
  recordManualConfirmation(tx: Transaction, input: ManualConfirmation): Promise<void>;
  findManualConfirmation(
    tx: Transaction,
    technicianId: string,
    step: 'PAYMENT_READINESS',
  ): Promise<ManualConfirmation | undefined>;
}

interface FlagRow extends QueryRow {
  readonly id: string;
  readonly retired: boolean;
}

export interface ClaimableTechnician {
  readonly id: string;
  readonly version: number;
}

interface ClaimableRow extends QueryRow {
  readonly id: string;
  readonly version: number;
}

interface IdRow extends QueryRow {
  readonly id: string;
}

interface ConfirmationRow extends QueryRow {
  readonly technician_id: string;
  readonly step: 'PAYMENT_READINESS';
  readonly confirmed_by_user_id: string;
  readonly reason_code: string;
  readonly confirmed_at: Date;
}

const idList = (ids: readonly string[], operation: string): readonly string[] => {
  assertThat(Array.isArray(ids) && ids.every(isUuid), operation, 'ids', 'lowercase uuids');
  return [...new Set(ids)];
};

export function createApplicationRepository(): ApplicationRepository {
  return Object.freeze<ApplicationRepository>({
    async contractorIdOfTechnician(tx, technicianId) {
      assertTransaction(tx, 'contractorIdOfTechnician');
      if (!isUuid(technicianId)) return undefined;
      const { rows } = await tx.query<QueryRow & { readonly contractor_id: string }>(
        'SELECT contractor_id FROM supply.technicians WHERE id = $1',
        [technicianId],
      );
      return rows[0]?.contractor_id;
    },

    async contractorIdOfCredential(tx, credentialId) {
      assertTransaction(tx, 'contractorIdOfCredential');
      if (!isUuid(credentialId)) return undefined;
      const { rows } = await tx.query<QueryRow & { readonly contractor_id: string }>(
        'SELECT contractor_id FROM supply.credentials WHERE id = $1',
        [credentialId],
      );
      return rows[0]?.contractor_id;
    },

    async findTechnicianIdByUser(tx, contractorId, userId) {
      assertTransaction(tx, 'findTechnicianIdByUser');
      if (!isUuid(contractorId) || !isUuid(userId)) return undefined;
      const { rows } = await tx.query<IdRow>(
        'SELECT id FROM supply.technicians WHERE contractor_id = $1 AND user_id = $2',
        [contractorId, userId],
      );
      return rows[0]?.id;
    },

    async oldestClaimableTechnician(tx, contractorId) {
      assertTransaction(tx, 'oldestClaimableTechnician');
      if (!isUuid(contractorId)) return undefined;
      const { rows } = await tx.query<ClaimableRow>(
        `SELECT id, version FROM supply.technicians
         WHERE contractor_id = $1 AND status = 'INVITED' AND user_id IS NULL
         ORDER BY created_at, id LIMIT 1`,
        [contractorId],
      );
      const row = rows[0];
      return row === undefined ? undefined : Object.freeze({ id: row.id, version: row.version });
    },

    async existingSkillIds(tx, ids) {
      assertTransaction(tx, 'existingSkillIds');
      const unique = idList(ids, 'existingSkillIds');
      if (unique.length === 0) return new Set();
      const { rows } = await tx.query<IdRow>(
        'SELECT id FROM supply.skills WHERE id = ANY($1::uuid[])',
        [unique],
      );
      return new Set(rows.map((row) => row.id));
    },

    async existingTradeIds(tx, ids) {
      assertTransaction(tx, 'existingTradeIds');
      const unique = idList(ids, 'existingTradeIds');
      if (unique.length === 0) return new Set();
      const { rows } = await tx.query<IdRow>(
        'SELECT id FROM supply.trades WHERE id = ANY($1::uuid[])',
        [unique],
      );
      return new Set(rows.map((row) => row.id));
    },

    async retiredSkillIds(tx, ids) {
      assertTransaction(tx, 'retiredSkillIds');
      const unique = idList(ids, 'retiredSkillIds');
      if (unique.length === 0) return new Set();
      // FOR SHARE on the skill and its trade (review of 2026-11-28): the check serialises against a
      // retire of either row. A retire still in flight makes this wait, and the row is then read again
      // as committed; a retire that starts after this check waits for this transaction. So a code is
      // never newly assigned after its retirement committed. Every asked row is locked, not only the
      // retired ones, so the filter is applied after the lock.
      const { rows } = await tx.query<FlagRow>(
        `SELECT s.id, (s.retired_at IS NOT NULL OR t.retired_at IS NOT NULL) AS retired
           FROM supply.skills s JOIN supply.trades t ON t.id = s.trade_id
          WHERE s.id = ANY($1::uuid[])
          ORDER BY s.id
          FOR SHARE OF s, t`,
        [unique],
      );
      return new Set(rows.filter((row) => row.retired).map((row) => row.id));
    },

    async retiredTradeIds(tx, ids) {
      assertTransaction(tx, 'retiredTradeIds');
      const unique = idList(ids, 'retiredTradeIds');
      if (unique.length === 0) return new Set();
      // FOR SHARE, as above: the check serialises against a retire of the trade
      const { rows } = await tx.query<FlagRow>(
        `SELECT id, retired_at IS NOT NULL AS retired FROM supply.trades
          WHERE id = ANY($1::uuid[]) ORDER BY id FOR SHARE`,
        [unique],
      );
      return new Set(rows.filter((row) => row.retired).map((row) => row.id));
    },

    async approveServiceProfile(tx, input) {
      assertTransaction(tx, 'approveServiceProfile');
      assertThat(isUuid(input.technicianId), 'approveServiceProfile', 'technicianId', 'a uuid');
      assertThat(isUuid(input.userId), 'approveServiceProfile', 'userId', 'a uuid');
      assertThat(isDate(input.at), 'approveServiceProfile', 'at', 'a Date');
      // `startProfile` writes the row, so this insert is a safety net that no command reaches today. A row
      // made here would show the day of the approval as the day the person started (`profile_started_at`)
      await write(
        tx,
        `INSERT INTO supply.service_profiles (technician_id, approved_at, approved_by_user_id)
         VALUES ($1, $2, $3)
         ON CONFLICT ON CONSTRAINT service_profiles_technician_key DO UPDATE
           SET approved_at = EXCLUDED.approved_at,
               approved_by_user_id = EXCLUDED.approved_by_user_id,
               updated_at = now()
           WHERE supply.service_profiles.approved_at IS NULL`,
        [input.technicianId, input.at, input.userId],
      );
    },

    async recordManualConfirmation(tx, input) {
      assertTransaction(tx, 'recordManualConfirmation');
      assertThat(isUuid(input.technicianId), 'recordManualConfirmation', 'technicianId', 'a uuid');
      assertThat(isUuid(input.confirmedByUserId), 'recordManualConfirmation', 'actor', 'a uuid');
      assertThat(isCode(input.reasonCode), 'recordManualConfirmation', 'reasonCode', 'a code');
      assertThat(isDate(input.confirmedAt), 'recordManualConfirmation', 'confirmedAt', 'a Date');
      await write(
        tx,
        `INSERT INTO supply.manual_confirmations
           (technician_id, step, confirmed_by_user_id, reason_code, confirmed_at)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT ON CONSTRAINT manual_confirmations_technician_step_key DO NOTHING`,
        [
          input.technicianId,
          input.step,
          input.confirmedByUserId,
          input.reasonCode,
          input.confirmedAt,
        ],
      );
    },

    async findManualConfirmation(tx, technicianId, step) {
      assertTransaction(tx, 'findManualConfirmation');
      if (!isUuid(technicianId)) return undefined;
      const { rows } = await tx.query<ConfirmationRow>(
        `SELECT technician_id, step, confirmed_by_user_id, reason_code, confirmed_at
           FROM supply.manual_confirmations WHERE technician_id = $1 AND step = $2`,
        [technicianId, step],
      );
      const row = rows[0];
      return row === undefined
        ? undefined
        : Object.freeze({
            technicianId: row.technician_id,
            step: row.step,
            confirmedByUserId: row.confirmed_by_user_id,
            reasonCode: row.reason_code,
            confirmedAt: row.confirmed_at,
          });
    },
  });
}

export const applicationRepository: ApplicationRepository = createApplicationRepository();
