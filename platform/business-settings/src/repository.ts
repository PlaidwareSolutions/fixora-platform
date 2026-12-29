import {
  type QueryRow,
  type Transaction,
  VERSION_CONFLICT,
  jsonParam,
} from '@fixora/platform-database';
import { AppError, isAppError } from '@fixora/platform-errors';

import { BUSINESS_SETTING_CHANGE_ALREADY_OPEN } from './errors.js';
import { type SettingKey, type SettingValue, settingOf } from './settings.js';
import { isSupportContactShape } from './support-contact.js';

/**
 * The SQL of the business settings, private to this package: every statement takes the caller's
 * transaction and binds every value. Writers of one setting wait for each other on an advisory lock,
 * so what a command checks first cannot change before it writes; the unique index, the keys and the
 * guard triggers repeat the checks.
 */

export type ChangeKind = 'CHANGE' | 'ROLLBACK';
const STATUSES = ['DRAFT', 'VALIDATED', 'APPROVED', 'ACTIVATED', 'DECLINED'] as const;
export type ChangeStatus = (typeof STATUSES)[number];

export interface SettingChange {
  readonly id: string;
  readonly setting: SettingKey;
  readonly kind: ChangeKind;
  readonly baseVersion: number;
  readonly value: SettingValue;
  readonly restoresVersion: number | null;
  readonly status: ChangeStatus;
  readonly draftedBy: string;
  readonly draftedAt: Date;
  readonly approvedBy: string | null;
  readonly approvedAt: Date | null;
  readonly appliedVersion: number | null;
  readonly version: number;
}

export interface SettingVersion {
  readonly setting: SettingKey;
  readonly version: number;
  readonly value: SettingValue;
  readonly createdAt: Date;
}

interface ChangeRow extends QueryRow {
  readonly id: string;
  readonly setting: string;
  readonly kind: string;
  readonly base_version: number;
  readonly value: unknown;
  readonly restores_version: number | null;
  readonly status: string;
  readonly drafted_by: string;
  readonly drafted_at: Date;
  readonly approved_by: string | null;
  readonly approved_at: Date | null;
  readonly applied_version: number | null;
  readonly version: number;
}

interface VersionRow extends QueryRow {
  readonly setting: string;
  readonly version: number;
  readonly value: unknown;
  readonly created_at: Date;
}

const CHANGE_COLUMNS =
  'id, setting, kind, base_version, value, restores_version, status, drafted_by, drafted_at, approved_by, approved_at, applied_version, version';
const VERSION_COLUMNS = 'setting, version, value, created_at';

/** A stored row this package would not have written. */
function stored(what: string): never {
  throw new Error(`the business setting store returned an invalid ${what}`);
}

function keyAndValue(
  setting: string,
  value: unknown,
): { setting: SettingKey; value: SettingValue } {
  const declaration = settingOf(setting) ?? stored('key');
  // the parts only: whether the rules still accept the value is the caller's question, so a value they
  // no longer accept can be shown and declined
  return {
    setting: declaration.key,
    value: isSupportContactShape(value) ? value : stored('value'),
  };
}

function toChange(row: ChangeRow): SettingChange {
  if (row.kind !== 'CHANGE' && row.kind !== 'ROLLBACK') stored('kind');
  return Object.freeze({
    id: row.id,
    ...keyAndValue(row.setting, row.value),
    kind: row.kind,
    baseVersion: row.base_version,
    restoresVersion: row.restores_version,
    status: STATUSES.find((status) => status === row.status) ?? stored('status'),
    draftedBy: row.drafted_by,
    draftedAt: row.drafted_at,
    approvedBy: row.approved_by,
    approvedAt: row.approved_at,
    appliedVersion: row.applied_version,
    version: row.version,
  });
}

function toVersion(row: VersionRow): SettingVersion {
  return Object.freeze({
    ...keyAndValue(row.setting, row.value),
    version: row.version,
    createdAt: row.created_at,
  });
}

function violatedConstraint(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current instanceof Error; depth += 1) {
    const constraint: unknown = (current as { constraint?: unknown }).constraint;
    if (typeof constraint === 'string') return constraint;
    current = current.cause;
  }
  return undefined;
}

/** A write the database refused for a rule the command also checks first; any other as it came. */
export function translateWriteFailure(error: unknown): unknown {
  if (!isAppError(error)) return error;
  switch (violatedConstraint(error)) {
    case 'business_setting_changes_open_key':
      return new AppError(BUSINESS_SETTING_CHANGE_ALREADY_OPEN, { cause: error });
    case 'business_settings_pkey':
    case 'business_settings_version_sequence':
      return new AppError(VERSION_CONFLICT, { cause: error });
    default:
      return error;
  }
}

async function writeOne<Row extends QueryRow>(
  tx: Transaction,
  sql: string,
  params: Parameters<Transaction['query']>[1],
): Promise<Row> {
  let rows: readonly Row[];
  try {
    rows = (await tx.query<Row>(sql, params)).rows;
  } catch (error) {
    throw translateWriteFailure(error);
  }
  const [row] = rows;
  if (row === undefined || rows.length !== 1) return stored('number of rows');
  return row;
}

/** What each step writes beside the status. */
const STEP_COLUMNS = Object.freeze({
  VALIDATED: 'validated_by = $3, validated_at = now()',
  APPROVED: 'approved_by = $3, approved_at = now()',
  ACTIVATED: 'closed_by = $3, closed_at = now(), applied_version = base_version + 1',
  DECLINED: 'closed_by = $3, closed_at = now()',
});
export type NextStatus = keyof typeof STEP_COLUMNS;

export const settingStore = Object.freeze({
  async lock(tx: Transaction, setting: SettingKey): Promise<void> {
    await tx.query(
      "SELECT pg_advisory_xact_lock(hashtext('platform.business_settings'), hashtext($1)) IS NULL AS locked",
      [setting],
    );
  },

  /** The highest versions, the one in use first: at most two (it and the one before it). */
  async latest(tx: Transaction, setting: SettingKey): Promise<readonly SettingVersion[]> {
    const { rows } = await tx.query<VersionRow>(
      `SELECT ${VERSION_COLUMNS} FROM platform.business_settings WHERE setting = $1 ORDER BY version DESC LIMIT 2`,
      [setting],
    );
    return rows.map(toVersion);
  },

  async open(tx: Transaction, setting: SettingKey): Promise<SettingChange | undefined> {
    const { rows } = await tx.query<ChangeRow>(
      `SELECT ${CHANGE_COLUMNS} FROM platform.business_setting_changes WHERE setting = $1 AND status IN ('DRAFT', 'VALIDATED', 'APPROVED')`,
      [setting],
    );
    return rows[0] === undefined ? undefined : toChange(rows[0]);
  },

  async lockChange(tx: Transaction, id: string): Promise<SettingChange | undefined> {
    const { rows } = await tx.query<ChangeRow>(
      `SELECT ${CHANGE_COLUMNS} FROM platform.business_setting_changes WHERE id = $1 FOR UPDATE`,
      [id],
    );
    return rows[0] === undefined ? undefined : toChange(rows[0]);
  },

  async insertChange(
    tx: Transaction,
    input: {
      readonly setting: SettingKey;
      readonly kind: ChangeKind;
      readonly baseVersion: number;
      readonly value: SettingValue;
      readonly restoresVersion: number | null;
      readonly draftedBy: string;
    },
  ): Promise<SettingChange> {
    return toChange(
      await writeOne<ChangeRow>(
        tx,
        `INSERT INTO platform.business_setting_changes (setting, kind, base_version, value, restores_version, drafted_by) VALUES ($1, $2, $3, $4::jsonb, $5, $6) RETURNING ${CHANGE_COLUMNS}`,
        [
          input.setting,
          input.kind,
          input.baseVersion,
          jsonParam({ ...input.value }),
          input.restoresVersion,
          input.draftedBy,
        ],
      ),
    );
  },

  async step(
    tx: Transaction,
    change: SettingChange,
    next: NextStatus,
    by: string,
  ): Promise<SettingChange> {
    return toChange(
      await writeOne<ChangeRow>(
        tx,
        `UPDATE platform.business_setting_changes SET status = $2, ${STEP_COLUMNS[next]}, version = version + 1, updated_at = now() WHERE id = $1 AND version = $4 RETURNING ${CHANGE_COLUMNS}`,
        [change.id, next, by, change.version],
      ),
    );
  },

  async insertVersion(tx: Transaction, change: SettingChange): Promise<SettingVersion> {
    return toVersion(
      await writeOne<VersionRow>(
        tx,
        `INSERT INTO platform.business_settings (setting, version, value, change_id) VALUES ($1, $2, $3::jsonb, $4) RETURNING ${VERSION_COLUMNS}`,
        [change.setting, change.baseVersion + 1, jsonParam({ ...change.value }), change.id],
      ),
    );
  },
});
