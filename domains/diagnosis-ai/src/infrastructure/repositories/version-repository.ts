import type { QueryRow, Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import {
  assertThat,
  isChecksum,
  isPositiveInt,
  isRecord,
  isToken,
  isUuid,
} from '../../domain/value-objects/checks.js';
import { DIAGNOSIS_VERSION_RECORD_CONFLICT } from '../../domain/errors/diagnosis-errors.js';
import type {
  ModelVersion,
  PromptVersion,
  RuleVersion,
  VersionRecordRepository,
} from '../../domain/aggregates/model.js';
import { assertTransaction, write } from './sql.js';

/**
 * The version-record repository (FIX-DIAG-001 decisions D-5, D-6): model, prompt and rule versions
 * are registered once and never updated or deleted (migration `0021` refuses both). Registering an
 * identical record again returns the stored one; the same identity with different content is
 * `DIAGNOSIS_VERSION_RECORD_CONFLICT`. Provider and model keys are opaque tokens: no vendor is chosen
 * (OD-W2-01).
 */

interface ModelRow extends QueryRow {
  readonly id: string;
  readonly provider_key: string;
  readonly model_key: string;
  readonly version_label: string;
  readonly created_at: Date;
}
interface ContentRow extends QueryRow {
  readonly id: string;
  readonly key: string;
  readonly version_number: number;
  readonly content_checksum: string;
  readonly created_at: Date;
}

const toModel = (row: ModelRow): ModelVersion =>
  Object.freeze({
    id: row.id,
    providerKey: row.provider_key,
    modelKey: row.model_key,
    versionLabel: row.version_label,
    createdAt: row.created_at,
  });
const toPrompt = (row: ContentRow): PromptVersion =>
  Object.freeze({
    id: row.id,
    promptKey: row.key,
    versionNumber: row.version_number,
    contentChecksum: row.content_checksum,
    createdAt: row.created_at,
  });
const toRule = (row: ContentRow): RuleVersion =>
  Object.freeze({
    id: row.id,
    ruleKey: row.key,
    versionNumber: row.version_number,
    contentChecksum: row.content_checksum,
    createdAt: row.created_at,
  });

const MODEL_COLUMNS = 'id, provider_key, model_key, version_label, created_at';
const PROMPT_COLUMNS = 'id, prompt_key AS key, version_number, content_checksum, created_at';
const RULE_COLUMNS = 'id, rule_key AS key, version_number, content_checksum, created_at';

export function createVersionRecordRepository(): VersionRecordRepository {
  return Object.freeze<VersionRecordRepository>({
    async registerModelVersion(tx: Transaction, input) {
      const operation = 'registerModelVersion';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isToken(input.providerKey), operation, 'providerKey', 'a lower-case token');
      assertThat(
        typeof input.modelKey === 'string' && /^[a-z0-9][a-z0-9._-]{0,127}$/.test(input.modelKey),
        operation,
        'modelKey',
        'a lower-case token',
      );
      assertThat(
        typeof input.versionLabel === 'string' &&
          /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(input.versionLabel),
        operation,
        'versionLabel',
        'a version label',
      );
      await write(
        tx,
        `INSERT INTO diagnosis.model_versions (provider_key, model_key, version_label) VALUES ($1, $2, $3)
         ON CONFLICT (provider_key, model_key, version_label) DO NOTHING`,
        [input.providerKey, input.modelKey, input.versionLabel],
      );
      const row = (
        await tx.query<ModelRow>(
          `SELECT ${MODEL_COLUMNS} FROM diagnosis.model_versions
           WHERE provider_key = $1 AND model_key = $2 AND version_label = $3`,
          [input.providerKey, input.modelKey, input.versionLabel],
        )
      ).rows[0];
      if (row === undefined) throw new Error(`${operation}: the registered version cannot be read`);
      return toModel(row);
    },

    async registerPromptVersion(tx: Transaction, input) {
      const operation = 'registerPromptVersion';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isToken(input.promptKey), operation, 'promptKey', 'a lower-case token');
      assertThat(
        isPositiveInt(input.versionNumber),
        operation,
        'versionNumber',
        'a positive integer',
      );
      assertThat(
        isChecksum(input.contentChecksum),
        operation,
        'contentChecksum',
        'a lower-case SHA-256 hex',
      );
      await write(
        tx,
        `INSERT INTO diagnosis.prompt_versions (prompt_key, version_number, content_checksum) VALUES ($1, $2, $3)
         ON CONFLICT (prompt_key, version_number) DO NOTHING`,
        [input.promptKey, input.versionNumber, input.contentChecksum],
      );
      const row = (
        await tx.query<ContentRow>(
          `SELECT ${PROMPT_COLUMNS} FROM diagnosis.prompt_versions WHERE prompt_key = $1 AND version_number = $2`,
          [input.promptKey, input.versionNumber],
        )
      ).rows[0];
      if (row === undefined) throw new Error(`${operation}: the registered version cannot be read`);
      if (row.content_checksum !== input.contentChecksum)
        throw new AppError(DIAGNOSIS_VERSION_RECORD_CONFLICT);
      return toPrompt(row);
    },

    async registerRuleVersion(tx: Transaction, input) {
      const operation = 'registerRuleVersion';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isToken(input.ruleKey), operation, 'ruleKey', 'a lower-case token');
      assertThat(
        isPositiveInt(input.versionNumber),
        operation,
        'versionNumber',
        'a positive integer',
      );
      assertThat(
        isChecksum(input.contentChecksum),
        operation,
        'contentChecksum',
        'a lower-case SHA-256 hex',
      );
      await write(
        tx,
        `INSERT INTO diagnosis.rule_versions (rule_key, version_number, content_checksum) VALUES ($1, $2, $3)
         ON CONFLICT (rule_key, version_number) DO NOTHING`,
        [input.ruleKey, input.versionNumber, input.contentChecksum],
      );
      const row = (
        await tx.query<ContentRow>(
          `SELECT ${RULE_COLUMNS} FROM diagnosis.rule_versions WHERE rule_key = $1 AND version_number = $2`,
          [input.ruleKey, input.versionNumber],
        )
      ).rows[0];
      if (row === undefined) throw new Error(`${operation}: the registered version cannot be read`);
      if (row.content_checksum !== input.contentChecksum)
        throw new AppError(DIAGNOSIS_VERSION_RECORD_CONFLICT);
      return toRule(row);
    },

    async getModelVersion(tx: Transaction, id: string) {
      assertTransaction(tx, 'getModelVersion');
      assertThat(isUuid(id), 'getModelVersion', 'id', 'a lowercase uuid');
      const row = (
        await tx.query<ModelRow>(
          `SELECT ${MODEL_COLUMNS} FROM diagnosis.model_versions WHERE id = $1`,
          [id],
        )
      ).rows[0];
      return row === undefined ? undefined : toModel(row);
    },
    async getPromptVersion(tx: Transaction, id: string) {
      assertTransaction(tx, 'getPromptVersion');
      assertThat(isUuid(id), 'getPromptVersion', 'id', 'a lowercase uuid');
      const row = (
        await tx.query<ContentRow>(
          `SELECT ${PROMPT_COLUMNS} FROM diagnosis.prompt_versions WHERE id = $1`,
          [id],
        )
      ).rows[0];
      return row === undefined ? undefined : toPrompt(row);
    },
    async getRuleVersion(tx: Transaction, id: string) {
      assertTransaction(tx, 'getRuleVersion');
      assertThat(isUuid(id), 'getRuleVersion', 'id', 'a lowercase uuid');
      const row = (
        await tx.query<ContentRow>(
          `SELECT ${RULE_COLUMNS} FROM diagnosis.rule_versions WHERE id = $1`,
          [id],
        )
      ).rows[0];
      return row === undefined ? undefined : toRule(row);
    },
  });
}

export const versionRecordRepository: VersionRecordRepository = createVersionRecordRepository();
