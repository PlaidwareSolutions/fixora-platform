import type { QueryRow, Transaction } from '@fixora/platform-database';
import { isRecord } from '@fixora/shared-types';

import {
  type PolicyDefinitionAggregate,
  type NewPolicyDefinition,
  newPolicyDefinition,
} from '../../domain/aggregates/policy-definition.js';
import type {
  PolicyDefinitionRegistration,
  PolicyDefinitionRepository,
} from '../../domain/aggregates/policy-definition-repository.js';
import { isPolicyName } from '../../domain/value-objects/identifiers.js';
import { assertTransaction, onlyRow, write } from './sql.js';

/**
 * The Policy definition repository (FIX-RISK-001, decisions D2, D5 and D11) over
 * `risk.policy_definitions`. See `PolicyDefinitionRepository`. The version counter and the
 * activation guard are written by `PolicyVersionRepository` and the `risk` trigger only.
 */

interface DefinitionRow extends QueryRow {
  readonly id: string;
  readonly name: string;
  readonly owner: string;
  readonly last_version_number: number;
  readonly registered_at: Date;
  readonly created_at: Date;
  readonly updated_at: Date;
}

const DEFINITION_COLUMNS =
  'id, name, owner, last_version_number, registered_at, created_at, updated_at';

export const INSERT_DEFINITION_SQL = `INSERT INTO risk.policy_definitions (name, owner) VALUES ($1, $2) ON CONFLICT (name) DO NOTHING RETURNING ${DEFINITION_COLUMNS}`;
export const SELECT_DEFINITION_BY_NAME_SQL = `SELECT ${DEFINITION_COLUMNS} FROM risk.policy_definitions WHERE name = $1`;
export const SELECT_DEFINITIONS_SQL = `SELECT ${DEFINITION_COLUMNS} FROM risk.policy_definitions ORDER BY name COLLATE "C"`;

function toDefinition(row: DefinitionRow): PolicyDefinitionAggregate {
  return Object.freeze({
    id: row.id,
    name: row.name,
    owner: row.owner,
    lastVersionNumber: row.last_version_number,
    registeredAt: row.registered_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}

export const policyDefinitionRepository: PolicyDefinitionRepository = Object.freeze({
  async register(
    tx: Transaction,
    input: NewPolicyDefinition,
  ): Promise<PolicyDefinitionRegistration> {
    const operation = 'register';
    assertTransaction(tx, operation);
    if (!isRecord(input)) throw new TypeError(`${operation}: input must be an object`);
    const { name, owner } = newPolicyDefinition(input);
    const inserted = (await write<DefinitionRow>(tx, INSERT_DEFINITION_SQL, [name, owner])).rows[0];
    if (inserted !== undefined) {
      return Object.freeze({ outcome: 'registered', definition: toDefinition(inserted) });
    }
    // The conflicting row is committed (ON CONFLICT waited for it) and never deleted.
    const stored = onlyRow(
      await tx.query<DefinitionRow>(SELECT_DEFINITION_BY_NAME_SQL, [name]),
      operation,
    );
    return Object.freeze({ outcome: 'already-registered', definition: toDefinition(stored) });
  },

  async findByName(tx: Transaction, name: string): Promise<PolicyDefinitionAggregate | undefined> {
    assertTransaction(tx, 'findByName');
    // a text outside the grammar names no stored definition
    if (!isPolicyName(name)) return undefined;
    const row = (await tx.query<DefinitionRow>(SELECT_DEFINITION_BY_NAME_SQL, [name])).rows[0];
    return row === undefined ? undefined : toDefinition(row);
  },

  async list(tx: Transaction): Promise<readonly PolicyDefinitionAggregate[]> {
    assertTransaction(tx, 'list');
    const rows = (await tx.query<DefinitionRow>(SELECT_DEFINITIONS_SQL)).rows;
    return Object.freeze(rows.map(toDefinition));
  },
});
