import { randomUUID } from 'node:crypto';

import { type QueryRow, type Transaction, versionedUpdate } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import type {
  Contractor,
  ContractorRepository,
  ContractorState,
  NewContractor,
} from '../../domain/aggregates/model.js';
import { SUPPLY_CONTRACTOR_NOT_FOUND } from '../../domain/errors/supply-errors.js';
import {
  assertThat,
  isRecord,
  isText,
  isUuid,
  isVersionNumber,
} from '../../domain/value-objects/checks.js';
import { assertTransaction, translateWriteFailure, write } from './sql.js';

/** The Contractor repository (FIX-SUP-001 decisions D-2, D-16), saved by compare-and-set. */

const COLUMNS = 'id, legal_name, version, created_at, updated_at';

interface ContractorRow extends QueryRow {
  readonly id: string;
  readonly legal_name: string;
  readonly version: number;
  readonly created_at: Date;
  readonly updated_at: Date;
}

const toContractor = (row: ContractorRow): Contractor =>
  Object.freeze({
    id: row.id,
    legalName: row.legal_name,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });

const SELECT_SQL = `SELECT ${COLUMNS} FROM supply.contractors WHERE id = $1`;
const UPDATE_SQL = `UPDATE supply.contractors SET legal_name = $2, updated_at = now(),
  version = version + 1 WHERE id = $1 AND version = $3 RETURNING version`;
const SELECT_VERSION_SQL = 'SELECT version FROM supply.contractors WHERE id = $1';

export function createContractorRepository(): ContractorRepository {
  return Object.freeze<ContractorRepository>({
    async createContractor(tx: Transaction, input: NewContractor): Promise<Contractor> {
      const operation = 'createContractor';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(
        isText(input.legalName, 200),
        operation,
        'legalName',
        'text of 1 to 200 characters',
      );
      const { rows } = await write<ContractorRow>(
        tx,
        `INSERT INTO supply.contractors (id, legal_name) VALUES ($1, $2) RETURNING ${COLUMNS}`,
        [id, input.legalName],
      );
      const row = rows[0];
      if (row === undefined) throw new Error(`${operation}: the inserted row cannot be read`);
      return toContractor(row);
    },

    async loadContractor(tx: Transaction, id: string): Promise<Contractor | undefined> {
      assertTransaction(tx, 'loadContractor');
      assertThat(isUuid(id), 'loadContractor', 'id', 'a lowercase uuid');
      const row = (await tx.query<ContractorRow>(SELECT_SQL, [id])).rows[0];
      return row === undefined ? undefined : toContractor(row);
    },

    async saveContractor(tx: Transaction, next: ContractorState): Promise<Contractor> {
      const operation = 'saveContractor';
      assertTransaction(tx, operation);
      assertThat(isRecord(next), operation, 'next', 'an object');
      assertThat(isUuid(next.id), operation, 'id', 'a lowercase uuid');
      assertThat(isVersionNumber(next.version), operation, 'version', 'a positive integer');
      assertThat(
        isText(next.legalName, 200),
        operation,
        'legalName',
        'text of 1 to 200 characters',
      );
      let outcome;
      try {
        outcome = await versionedUpdate(tx, {
          update: { sql: UPDATE_SQL, params: [next.id, next.legalName, next.version] },
          current: { sql: SELECT_VERSION_SQL, params: [next.id] },
        });
      } catch (error) {
        throw translateWriteFailure(error);
      }
      if (outcome.outcome === 'not-found') throw new AppError(SUPPLY_CONTRACTOR_NOT_FOUND);
      const row = (await tx.query<ContractorRow>(SELECT_SQL, [next.id])).rows[0];
      if (row === undefined) throw new Error(`${operation}: the saved row cannot be read`);
      return toContractor(row);
    },
  });
}

export const contractorRepository: ContractorRepository = createContractorRepository();
