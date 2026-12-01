import { randomUUID } from 'node:crypto';

import type { QueryRow, Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import type {
  CampaignRun,
  CampaignRunProgress,
  CampaignRunRepository,
} from '../../domain/aggregates/model.js';
import {
  GROWTH_CAMPAIGN_RUN_NOT_FOUND,
  GROWTH_CAMPAIGN_VERSION_NOT_FOUND,
} from '../../domain/errors/growth-errors.js';
import {
  assertThat,
  isDate,
  isRecord,
  isUuid,
  isVersionNumber,
} from '../../domain/value-objects/checks.js';
import { assertTransaction, bumpCampaign, insertOne, saveVersioned } from './sql.js';

/**
 * The CampaignRun repository (FIX-GROW-001 decisions D-1, D-10, D-26). A run is created under the
 * campaign's expected version, which it bumps, so a run start and a version edit read at one
 * campaign version cannot both commit; the schema locks the version row as well (invariant 4).
 * The run itself is saved by compare-and-set on its own version; its start and end are written
 * once. No run state exists: the specification has no run machine (G-GROW-001-3).
 */

const COLUMNS =
  'id, campaign_id, campaign_version_id, scheduled_for, started_at, ended_at, version, created_at, updated_at';

interface RunRow extends QueryRow {
  readonly id: string;
  readonly campaign_id: string;
  readonly campaign_version_id: string;
  readonly scheduled_for: Date;
  readonly started_at: Date | null;
  readonly ended_at: Date | null;
  readonly version: number;
  readonly created_at: Date;
  readonly updated_at: Date;
}

const toRun = (row: RunRow): CampaignRun =>
  Object.freeze({
    id: row.id,
    campaignId: row.campaign_id,
    campaignVersionId: row.campaign_version_id,
    scheduledFor: row.scheduled_for,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });

const SELECT_SQL = `SELECT ${COLUMNS} FROM growth.campaign_runs WHERE id = $1`;
const SELECT_VERSION_SQL = 'SELECT version FROM growth.campaign_runs WHERE id = $1';

function assertProgress(operation: string, progress: CampaignRunProgress): void {
  assertThat(isRecord(progress), operation, 'progress', 'an object');
  assertThat(isUuid(progress.id), operation, 'id', 'a lowercase uuid');
  assertThat(isVersionNumber(progress.version), operation, 'version', 'a positive integer');
  assertThat(isDate(progress.at), operation, 'at', 'a valid Date');
}

async function saveProgress(
  tx: Transaction,
  operation: string,
  column: 'started_at' | 'ended_at',
  progress: CampaignRunProgress,
): Promise<CampaignRun> {
  await saveVersioned(tx, {
    id: progress.id,
    updateSql: `UPDATE growth.campaign_runs SET ${column} = $2, updated_at = now(),
      version = version + 1 WHERE id = $1 AND version = $3 RETURNING version`,
    updateParams: [progress.id, progress.at, progress.version],
    currentVersionSql: SELECT_VERSION_SQL,
    notFound: GROWTH_CAMPAIGN_RUN_NOT_FOUND,
  });
  const row = (await tx.query<RunRow>(SELECT_SQL, [progress.id])).rows[0];
  if (row === undefined) throw new Error(`${operation}: the saved row cannot be read`);
  return toRun(row);
}

export function createCampaignRunRepository(): CampaignRunRepository {
  return Object.freeze<CampaignRunRepository>({
    async createRun(tx: Transaction, campaignId, expectedCampaignVersion, input) {
      const operation = 'createRun';
      assertTransaction(tx, operation);
      assertThat(isUuid(campaignId), operation, 'campaignId', 'a lowercase uuid');
      assertThat(
        isVersionNumber(expectedCampaignVersion),
        operation,
        'expectedCampaignVersion',
        'a positive integer',
      );
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(
        isUuid(input.campaignVersionId),
        operation,
        'campaignVersionId',
        'a lowercase uuid',
      );
      assertThat(isDate(input.scheduledFor), operation, 'scheduledFor', 'a valid Date');
      // ownership first, so a version of another campaign never touches this campaign's version
      const owned = await tx.query(
        'SELECT id FROM growth.campaign_versions WHERE id = $1 AND campaign_id = $2',
        [input.campaignVersionId, campaignId],
      );
      if (owned.rows.length === 0) throw new AppError(GROWTH_CAMPAIGN_VERSION_NOT_FOUND);
      const campaignVersion = await bumpCampaign(tx, campaignId, expectedCampaignVersion);
      const row = await insertOne<RunRow>(
        tx,
        operation,
        `INSERT INTO growth.campaign_runs (id, campaign_id, campaign_version_id, scheduled_for)
         VALUES ($1, $2, $3, $4) RETURNING ${COLUMNS}`,
        [id, campaignId, input.campaignVersionId, input.scheduledFor],
      );
      return Object.freeze({ value: toRun(row), campaignVersion });
    },

    async loadRun(tx: Transaction, id) {
      assertTransaction(tx, 'loadRun');
      assertThat(isUuid(id), 'loadRun', 'id', 'a lowercase uuid');
      const row = (await tx.query<RunRow>(SELECT_SQL, [id])).rows[0];
      return row === undefined ? undefined : toRun(row);
    },

    async listRuns(tx: Transaction, campaignId) {
      assertTransaction(tx, 'listRuns');
      assertThat(isUuid(campaignId), 'listRuns', 'campaignId', 'a lowercase uuid');
      const { rows } = await tx.query<RunRow>(
        `SELECT ${COLUMNS} FROM growth.campaign_runs
         WHERE campaign_id = $1 ORDER BY scheduled_for, id`,
        [campaignId],
      );
      return Object.freeze(rows.map(toRun));
    },

    async recordRunStarted(tx: Transaction, progress) {
      const operation = 'recordRunStarted';
      assertTransaction(tx, operation);
      assertProgress(operation, progress);
      return saveProgress(tx, operation, 'started_at', progress);
    },

    async recordRunEnded(tx: Transaction, progress) {
      const operation = 'recordRunEnded';
      assertTransaction(tx, operation);
      assertProgress(operation, progress);
      return saveProgress(tx, operation, 'ended_at', progress);
    },
  });
}

export const campaignRunRepository: CampaignRunRepository = createCampaignRunRepository();
