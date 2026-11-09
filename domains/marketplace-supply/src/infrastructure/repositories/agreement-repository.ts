import type { QueryRow, Transaction } from '@fixora/platform-database';

import type {
  AgreementAcceptance,
  AgreementAcceptanceRepository,
} from '../../domain/aggregates/model.js';
import { VERSION_LABEL, assertThat, isRecord, isUuid } from '../../domain/value-objects/checks.js';
import { assertTransaction, write } from './sql.js';

/** The agreement acceptance repository (FIX-CON-002 D-4): append only, no wording is stored. */

interface AcceptanceRow extends QueryRow {
  readonly contractor_id: string;
  readonly version_label: string;
  readonly accepted_at: Date;
}

const toAcceptance = (row: AcceptanceRow): AgreementAcceptance =>
  Object.freeze({
    contractorId: row.contractor_id,
    versionLabel: row.version_label,
    acceptedAt: row.accepted_at,
  });

const COLUMNS = 'contractor_id, version_label, accepted_at';

export function createAgreementAcceptanceRepository(): AgreementAcceptanceRepository {
  return Object.freeze<AgreementAcceptanceRepository>({
    async recordAcceptance(tx: Transaction, input): Promise<boolean> {
      const operation = 'recordAcceptance';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isUuid(input.contractorId), operation, 'contractorId', 'a lowercase uuid');
      assertThat(isUuid(input.acceptedByUserId), operation, 'acceptedByUserId', 'a lowercase uuid');
      assertThat(
        typeof input.versionLabel === 'string' && VERSION_LABEL.test(input.versionLabel),
        operation,
        'versionLabel',
        'a version label',
      );
      assertThat(input.acceptedAt instanceof Date, operation, 'acceptedAt', 'a Date');
      const { rows } = await write<QueryRow>(
        tx,
        `INSERT INTO supply.contractor_agreement_acceptances
           (contractor_id, version_label, accepted_by_user_id, accepted_at)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT ON CONSTRAINT contractor_agreement_acceptances_contractor_version_key
         DO NOTHING RETURNING id`,
        [input.contractorId, input.versionLabel, input.acceptedByUserId, input.acceptedAt],
      );
      return rows.length === 1;
    },

    async latestAcceptance(tx: Transaction, contractorId: string) {
      assertTransaction(tx, 'latestAcceptance');
      assertThat(isUuid(contractorId), 'latestAcceptance', 'contractorId', 'a lowercase uuid');
      const row = (
        await tx.query<AcceptanceRow>(
          `SELECT ${COLUMNS} FROM supply.contractor_agreement_acceptances
           WHERE contractor_id = $1 ORDER BY accepted_at DESC, id DESC LIMIT 1`,
          [contractorId],
        )
      ).rows[0];
      return row === undefined ? undefined : toAcceptance(row);
    },

    async acceptanceOf(tx: Transaction, contractorId: string, versionLabel: string) {
      assertTransaction(tx, 'acceptanceOf');
      assertThat(isUuid(contractorId), 'acceptanceOf', 'contractorId', 'a lowercase uuid');
      assertThat(
        typeof versionLabel === 'string' && VERSION_LABEL.test(versionLabel),
        'acceptanceOf',
        'versionLabel',
        'a version label',
      );
      const row = (
        await tx.query<AcceptanceRow>(
          `SELECT ${COLUMNS} FROM supply.contractor_agreement_acceptances
           WHERE contractor_id = $1 AND version_label = $2`,
          [contractorId, versionLabel],
        )
      ).rows[0];
      return row === undefined ? undefined : toAcceptance(row);
    },
  });
}

export const agreementAcceptanceRepository: AgreementAcceptanceRepository =
  createAgreementAcceptanceRepository();
