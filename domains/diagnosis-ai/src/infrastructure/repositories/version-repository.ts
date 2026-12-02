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
import type { Registered, VersionRegistrations } from '../../domain/aggregates/ai-rollout.js';
import { assertLimit, assertTransaction, write } from './sql.js';

/**
 * The version-record repository (FIX-DIAG-001 decisions D-5, D-6): model, prompt and rule versions
 * are registered once and never updated or deleted (migration `0021` refuses both). Registering an
 * identical record again returns the stored one; the same identity with different content is
 * `DIAGNOSIS_VERSION_RECORD_CONFLICT`. Provider and model keys are opaque tokens: no vendor is chosen
 * (OD-W2-01). FIX-DIAG-011 (plan D-2) adds `versionRegistrations`: the same statements, reporting
 * whether the record was written now, so the staff command audits a registration once.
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

const MODEL_KEY = /^[a-z0-9][a-z0-9._-]{0,127}$/;
const VERSION_LABEL = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

async function registerModel(
  tx: Transaction,
  input: Pick<ModelVersion, 'providerKey' | 'modelKey' | 'versionLabel'>,
): Promise<Registered<ModelVersion>> {
  const operation = 'registerModelVersion';
  assertTransaction(tx, operation);
  assertThat(isRecord(input), operation, 'input', 'an object');
  assertThat(isToken(input.providerKey), operation, 'providerKey', 'a lower-case token');
  assertThat(
    typeof input.modelKey === 'string' && MODEL_KEY.test(input.modelKey),
    operation,
    'modelKey',
    'a lower-case token',
  );
  assertThat(
    typeof input.versionLabel === 'string' && VERSION_LABEL.test(input.versionLabel),
    operation,
    'versionLabel',
    'a version label',
  );
  const inserted = await write(
    tx,
    `INSERT INTO diagnosis.model_versions (provider_key, model_key, version_label) VALUES ($1, $2, $3)
     ON CONFLICT (provider_key, model_key, version_label) DO NOTHING RETURNING id`,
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
  return Object.freeze({ record: toModel(row), created: inserted.rows.length === 1 });
}

async function registerContent(
  tx: Transaction,
  kind: 'prompt' | 'rule',
  input: { readonly key: unknown; readonly versionNumber: unknown; readonly checksum: unknown },
): Promise<{ readonly row: ContentRow; readonly created: boolean }> {
  const operation = kind === 'prompt' ? 'registerPromptVersion' : 'registerRuleVersion';
  const keyField = kind === 'prompt' ? 'promptKey' : 'ruleKey';
  assertTransaction(tx, operation);
  assertThat(isToken(input.key), operation, keyField, 'a lower-case token');
  assertThat(isPositiveInt(input.versionNumber), operation, 'versionNumber', 'a positive integer');
  assertThat(isChecksum(input.checksum), operation, 'contentChecksum', 'a lower-case SHA-256 hex');
  const table = kind === 'prompt' ? 'diagnosis.prompt_versions' : 'diagnosis.rule_versions';
  const keyColumn = kind === 'prompt' ? 'prompt_key' : 'rule_key';
  const columns = kind === 'prompt' ? PROMPT_COLUMNS : RULE_COLUMNS;
  const params = [input.key, input.versionNumber, input.checksum] as [string, number, string];
  const inserted = await write(
    tx,
    `INSERT INTO ${table} (${keyColumn}, version_number, content_checksum) VALUES ($1, $2, $3)
     ON CONFLICT (${keyColumn}, version_number) DO NOTHING RETURNING id`,
    params,
  );
  const row = (
    await tx.query<ContentRow>(
      `SELECT ${columns} FROM ${table} WHERE ${keyColumn} = $1 AND version_number = $2`,
      [params[0], params[1]],
    )
  ).rows[0];
  if (row === undefined) throw new Error(`${operation}: the registered version cannot be read`);
  if (row.content_checksum !== params[2]) throw new AppError(DIAGNOSIS_VERSION_RECORD_CONFLICT);
  return { row, created: inserted.rows.length === 1 };
}

async function registerPrompt(
  tx: Transaction,
  input: Pick<PromptVersion, 'promptKey' | 'versionNumber' | 'contentChecksum'>,
): Promise<Registered<PromptVersion>> {
  assertThat(isRecord(input), 'registerPromptVersion', 'input', 'an object');
  const { row, created } = await registerContent(tx, 'prompt', {
    key: input.promptKey,
    versionNumber: input.versionNumber,
    checksum: input.contentChecksum,
  });
  return Object.freeze({ record: toPrompt(row), created });
}

async function registerRule(
  tx: Transaction,
  input: Pick<RuleVersion, 'ruleKey' | 'versionNumber' | 'contentChecksum'>,
): Promise<Registered<RuleVersion>> {
  assertThat(isRecord(input), 'registerRuleVersion', 'input', 'an object');
  const { row, created } = await registerContent(tx, 'rule', {
    key: input.ruleKey,
    versionNumber: input.versionNumber,
    checksum: input.contentChecksum,
  });
  return Object.freeze({ record: toRule(row), created });
}

export function createVersionRecordRepository(): VersionRecordRepository {
  return Object.freeze<VersionRecordRepository>({
    async registerModelVersion(tx: Transaction, input) {
      return (await registerModel(tx, input)).record;
    },
    async registerPromptVersion(tx: Transaction, input) {
      return (await registerPrompt(tx, input)).record;
    },
    async registerRuleVersion(tx: Transaction, input) {
      return (await registerRule(tx, input)).record;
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

export const versionRegistrations: VersionRegistrations = Object.freeze<VersionRegistrations>({
  registerModelVersion: registerModel,
  registerPromptVersion: registerPrompt,
  registerRuleVersion: registerRule,
  async listVersions(tx: Transaction, limit: number) {
    assertTransaction(tx, 'listVersions');
    const bound = assertLimit(limit, 'listVersions');
    const [models, prompts, rules] = [
      await tx.query<ModelRow>(
        `SELECT ${MODEL_COLUMNS} FROM diagnosis.model_versions ORDER BY created_at DESC, id LIMIT $1`,
        [bound],
      ),
      await tx.query<ContentRow>(
        `SELECT ${PROMPT_COLUMNS} FROM diagnosis.prompt_versions ORDER BY created_at DESC, id LIMIT $1`,
        [bound],
      ),
      await tx.query<ContentRow>(
        `SELECT ${RULE_COLUMNS} FROM diagnosis.rule_versions ORDER BY created_at DESC, id LIMIT $1`,
        [bound],
      ),
    ];
    return Object.freeze({
      models: Object.freeze(models.rows.map(toModel)),
      prompts: Object.freeze(prompts.rows.map(toPrompt)),
      rules: Object.freeze(rules.rows.map(toRule)),
    });
  },
});
