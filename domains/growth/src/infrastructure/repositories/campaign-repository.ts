import { randomUUID } from 'node:crypto';

import type { QueryRow, Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import type {
  Campaign,
  CampaignDecisions,
  CampaignRepository,
  CampaignRule,
  CampaignTrigger,
  CampaignVersion,
} from '../../domain/aggregates/model.js';
import {
  GROWTH_CAMPAIGN_NOT_FOUND,
  GROWTH_CAMPAIGN_VERSION_NOT_FOUND,
  GROWTH_WRITE_CONFLICT,
} from '../../domain/errors/growth-errors.js';
import { isMintedChange } from '../../domain/state-machines/changes.js';
import {
  assertThat,
  isCode,
  isDisplayName,
  isRecord,
  isUuid,
  isVersionNumber,
} from '../../domain/value-objects/checks.js';
import {
  type CampaignState,
  type CampaignType,
  type TriggerType,
  isCampaignState,
  isCampaignType,
  isTriggerType,
} from '../../domain/value-objects/vocabulary.js';
import {
  STATE_KEYSET_ORDER,
  assertTransaction,
  bumpCampaign,
  insertOne,
  saveVersioned,
  stateKeysetCondition,
  stateKeysetParams,
  write,
} from './sql.js';

/**
 * The Campaign repository (FIX-GROW-001 decisions D-1, D-5 to D-9). The campaign is saved by
 * compare-and-set, and every child write (a version, its audience, its trigger, its rules)
 * compares and bumps the campaign version in the same transaction, so it is written only under
 * the version the command read. Invariant 4 is the schema's: a version a run references refuses
 * every change (`GROWTH_CAMPAIGN_VERSION_IMMUTABLE`). A state is saved only from a change a
 * FIX-GROW-003 operation minted (its decision D-2): which moves are legal is the machine's.
 */

const CAMPAIGN_COLUMNS =
  'id, campaign_type, display_name, state, state_changed_at, version, created_at, updated_at';
const VERSION_COLUMNS =
  'id, campaign_id, version_number, audience_definition_id, created_at, updated_at';
const TRIGGER_COLUMNS = 'id, campaign_version_id, trigger_type, created_at';
const RULE_COLUMNS = 'id, campaign_version_id, rule_code, created_at';

interface CampaignRow extends QueryRow {
  readonly id: string;
  readonly campaign_type: CampaignType;
  readonly display_name: string;
  readonly state: CampaignState;
  readonly state_changed_at: Date;
  readonly version: number;
  readonly created_at: Date;
  readonly updated_at: Date;
}

interface VersionRow extends QueryRow {
  readonly id: string;
  readonly campaign_id: string;
  readonly version_number: number;
  readonly audience_definition_id: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
}

interface TriggerRow extends QueryRow {
  readonly id: string;
  readonly campaign_version_id: string;
  readonly trigger_type: TriggerType;
  readonly created_at: Date;
}

interface RuleRow extends QueryRow {
  readonly id: string;
  readonly campaign_version_id: string;
  readonly rule_code: string;
  readonly created_at: Date;
}

const toCampaign = (row: CampaignRow): Campaign =>
  Object.freeze({
    id: row.id,
    campaignType: row.campaign_type,
    displayName: row.display_name,
    state: row.state,
    stateChangedAt: row.state_changed_at,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });

const toVersion = (row: VersionRow): CampaignVersion =>
  Object.freeze({
    id: row.id,
    campaignId: row.campaign_id,
    versionNumber: row.version_number,
    audienceDefinitionId: row.audience_definition_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });

const toTrigger = (row: TriggerRow): CampaignTrigger =>
  Object.freeze({
    id: row.id,
    campaignVersionId: row.campaign_version_id,
    triggerType: row.trigger_type,
    createdAt: row.created_at,
  });

const toRule = (row: RuleRow): CampaignRule =>
  Object.freeze({
    id: row.id,
    campaignVersionId: row.campaign_version_id,
    ruleCode: row.rule_code,
    createdAt: row.created_at,
  });

const SELECT_SQL = `SELECT ${CAMPAIGN_COLUMNS} FROM growth.campaigns WHERE id = $1`;
const SAVE_SQL = `UPDATE growth.campaigns SET
  state_changed_at = CASE WHEN state IS DISTINCT FROM $2 THEN now() ELSE state_changed_at END,
  state = $2, updated_at = now(), version = version + 1
  WHERE id = $1 AND version = $3 AND state = $4 RETURNING version`;
const SELECT_VERSION_SQL = 'SELECT version FROM growth.campaigns WHERE id = $1';
const SELECT_CAMPAIGN_VERSION_SQL = `SELECT ${VERSION_COLUMNS} FROM growth.campaign_versions WHERE id = $1`;

function assertChildWrite(operation: string, campaignId: unknown, expectedVersion: unknown) {
  assertThat(isUuid(campaignId), operation, 'campaignId', 'a lowercase uuid');
  assertThat(isVersionNumber(expectedVersion), operation, 'expectedVersion', 'a positive integer');
}

/** Ownership first, so a version of another campaign never touches this campaign's version. */
async function assertOwnedVersion(
  tx: Transaction,
  campaignId: string,
  campaignVersionId: string,
): Promise<void> {
  const owned = await tx.query(
    'SELECT id FROM growth.campaign_versions WHERE id = $1 AND campaign_id = $2',
    [campaignVersionId, campaignId],
  );
  if (owned.rows.length === 0) throw new AppError(GROWTH_CAMPAIGN_VERSION_NOT_FOUND);
}

type RuleTable = 'eligibility_rules' | 'suppression_rules';

async function addRule(
  tx: Transaction,
  operation: string,
  table: RuleTable,
  campaignId: string,
  expectedVersion: number,
  campaignVersionId: string,
  input: { readonly id?: string; readonly ruleCode: string },
) {
  assertTransaction(tx, operation);
  assertChildWrite(operation, campaignId, expectedVersion);
  assertThat(isUuid(campaignVersionId), operation, 'campaignVersionId', 'a lowercase uuid');
  assertThat(isRecord(input), operation, 'input', 'an object');
  const id = input.id ?? randomUUID();
  assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
  assertThat(isCode(input.ruleCode), operation, 'ruleCode', 'an upper-case code');
  await assertOwnedVersion(tx, campaignId, campaignVersionId);
  const campaignVersion = await bumpCampaign(tx, campaignId, expectedVersion);
  const row = await insertOne<RuleRow>(
    tx,
    operation,
    `INSERT INTO growth.${table} (id, campaign_version_id, rule_code) VALUES ($1, $2, $3)
     RETURNING ${RULE_COLUMNS}`,
    [id, campaignVersionId, input.ruleCode],
  );
  return Object.freeze({ value: toRule(row), campaignVersion });
}

async function listRules(
  tx: Transaction,
  table: RuleTable,
  campaignVersionId: string,
): Promise<readonly CampaignRule[]> {
  const { rows } = await tx.query<RuleRow>(
    `SELECT ${RULE_COLUMNS} FROM growth.${table}
     WHERE campaign_version_id = $1 ORDER BY rule_code`,
    [campaignVersionId],
  );
  return Object.freeze(rows.map(toRule));
}

const DECISION_COLUMNS =
  'created_by_user_id, validated_version_id, validated_by_user_id, validated_at, approved_version_id, approved_by_user_id, approved_at';

interface DecisionRow extends QueryRow {
  readonly created_by_user_id: string | null;
  readonly validated_version_id: string | null;
  readonly validated_by_user_id: string | null;
  readonly validated_at: Date | null;
  readonly approved_version_id: string | null;
  readonly approved_by_user_id: string | null;
  readonly approved_at: Date | null;
}

const toDecisions = (row: DecisionRow): CampaignDecisions =>
  Object.freeze({
    createdByUserId: row.created_by_user_id,
    validatedVersionId: row.validated_version_id,
    validatedByUserId: row.validated_by_user_id,
    validatedAt: row.validated_at,
    approvedVersionId: row.approved_version_id,
    approvedByUserId: row.approved_by_user_id,
    approvedAt: row.approved_at,
  });

/**
 * FIX-GROW-002 D-5: one decision written once at the campaign's current version, never bumping it
 * (the state save of the same command did). Refused (`GROWTH_WRITE_CONFLICT`) when the version
 * moved or the decision is already recorded; an unknown campaign is not found.
 */
async function recordDecision(
  tx: Transaction,
  operation: string,
  sql: string,
  input: {
    readonly campaignId: string;
    readonly version: number;
    readonly campaignVersionId: string;
    readonly userId: string;
  },
): Promise<CampaignDecisions> {
  assertTransaction(tx, operation);
  assertThat(isUuid(input.campaignId), operation, 'campaignId', 'a lowercase uuid');
  assertThat(isVersionNumber(input.version), operation, 'version', 'a positive integer');
  assertThat(isUuid(input.campaignVersionId), operation, 'campaignVersionId', 'a lowercase uuid');
  assertThat(isUuid(input.userId), operation, 'userId', 'a lowercase uuid');
  const row = (
    await write<DecisionRow>(tx, sql, [
      input.campaignId,
      input.version,
      input.campaignVersionId,
      input.userId,
    ])
  ).rows[0];
  if (row !== undefined) return toDecisions(row);
  const exists = await tx.query('SELECT id FROM growth.campaigns WHERE id = $1', [
    input.campaignId,
  ]);
  throw new AppError(exists.rows.length === 0 ? GROWTH_CAMPAIGN_NOT_FOUND : GROWTH_WRITE_CONFLICT);
}

export function createCampaignRepository(): CampaignRepository {
  return Object.freeze<CampaignRepository>({
    async createCampaign(tx: Transaction, input) {
      const operation = 'createCampaign';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isCampaignType(input.campaignType), operation, 'campaignType', 'a campaign type');
      assertThat(isDisplayName(input.displayName), operation, 'displayName', 'a display name');
      const createdBy = input.createdByUserId ?? null;
      assertThat(createdBy === null || isUuid(createdBy), operation, 'createdByUserId', 'a uuid');
      const row = await insertOne<CampaignRow>(
        tx,
        operation,
        `INSERT INTO growth.campaigns (id, campaign_type, display_name, created_by_user_id)
         VALUES ($1, $2, $3, $4) RETURNING ${CAMPAIGN_COLUMNS}`,
        [id, input.campaignType, input.displayName, createdBy],
      );
      return toCampaign(row);
    },

    async loadCampaign(tx: Transaction, id) {
      assertTransaction(tx, 'loadCampaign');
      assertThat(isUuid(id), 'loadCampaign', 'id', 'a lowercase uuid');
      const row = (await tx.query<CampaignRow>(SELECT_SQL, [id])).rows[0];
      return row === undefined ? undefined : toCampaign(row);
    },

    async lockCampaignForShare(tx: Transaction, id) {
      assertTransaction(tx, 'lockCampaignForShare');
      assertThat(isUuid(id), 'lockCampaignForShare', 'id', 'a lowercase uuid');
      const row = (await tx.query<CampaignRow>(`${SELECT_SQL} FOR SHARE`, [id])).rows[0];
      return row === undefined ? undefined : toCampaign(row);
    },

    async saveCampaignState(tx: Transaction, change) {
      const operation = 'saveCampaignState';
      assertTransaction(tx, operation);
      assertThat(isRecord(change), operation, 'change', 'an object');
      // FIX-GROW-003 D-2: only a change a state-machine operation returned, unchanged
      assertThat(
        isMintedChange(change),
        operation,
        'change',
        'a change minted by a campaign operation',
      );
      assertThat(isUuid(change.id), operation, 'id', 'a lowercase uuid');
      assertThat(
        isCampaignState(change.expectedState),
        operation,
        'expectedState',
        'a campaign state',
      );
      assertThat(isCampaignState(change.state), operation, 'state', 'a campaign state');
      assertThat(isVersionNumber(change.version), operation, 'version', 'a positive integer');
      await saveVersioned(tx, {
        id: change.id,
        updateSql: SAVE_SQL,
        updateParams: [change.id, change.state, change.version, change.expectedState],
        currentVersionSql: SELECT_VERSION_SQL,
        notFound: GROWTH_CAMPAIGN_NOT_FOUND,
        // review m-2: at the version read but no longer in the state read
        notApplied: GROWTH_WRITE_CONFLICT,
      });
      const row = (await tx.query<CampaignRow>(SELECT_SQL, [change.id])).rows[0];
      if (row === undefined) throw new Error(`${operation}: the saved row cannot be read`);
      return toCampaign(row);
    },

    async createVersion(tx: Transaction, campaignId, expectedVersion, input) {
      const operation = 'createVersion';
      assertTransaction(tx, operation);
      assertChildWrite(operation, campaignId, expectedVersion);
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(
        input.audienceDefinitionId === null || isUuid(input.audienceDefinitionId),
        operation,
        'audienceDefinitionId',
        'a lowercase uuid or null',
      );
      const createdBy = input.createdByUserId ?? null;
      assertThat(createdBy === null || isUuid(createdBy), operation, 'createdByUserId', 'a uuid');
      const campaignVersion = await bumpCampaign(tx, campaignId, expectedVersion);
      // the next number, taken under the campaign's compare-and-set (its row is locked)
      const row = await insertOne<VersionRow>(
        tx,
        operation,
        `INSERT INTO growth.campaign_versions
           (id, campaign_id, version_number, audience_definition_id, created_by_user_id)
         SELECT $1, $2, COALESCE(max(version_number), 0) + 1, $3, $4
         FROM growth.campaign_versions WHERE campaign_id = $2
         RETURNING ${VERSION_COLUMNS}`,
        [id, campaignId, input.audienceDefinitionId, createdBy],
      );
      return Object.freeze({ value: toVersion(row), campaignVersion });
    },

    async loadVersion(tx: Transaction, id) {
      assertTransaction(tx, 'loadVersion');
      assertThat(isUuid(id), 'loadVersion', 'id', 'a lowercase uuid');
      const row = (await tx.query<VersionRow>(SELECT_CAMPAIGN_VERSION_SQL, [id])).rows[0];
      return row === undefined ? undefined : toVersion(row);
    },

    async listVersions(tx: Transaction, campaignId) {
      assertTransaction(tx, 'listVersions');
      assertThat(isUuid(campaignId), 'listVersions', 'campaignId', 'a lowercase uuid');
      const { rows } = await tx.query<VersionRow>(
        `SELECT ${VERSION_COLUMNS} FROM growth.campaign_versions
         WHERE campaign_id = $1 ORDER BY version_number`,
        [campaignId],
      );
      return Object.freeze(rows.map(toVersion));
    },

    async setVersionAudience(
      tx: Transaction,
      campaignId,
      expectedVersion,
      campaignVersionId,
      audienceDefinitionId,
    ) {
      const operation = 'setVersionAudience';
      assertTransaction(tx, operation);
      assertChildWrite(operation, campaignId, expectedVersion);
      assertThat(isUuid(campaignVersionId), operation, 'campaignVersionId', 'a lowercase uuid');
      assertThat(
        audienceDefinitionId === null || isUuid(audienceDefinitionId),
        operation,
        'audienceDefinitionId',
        'a lowercase uuid or null',
      );
      await assertOwnedVersion(tx, campaignId, campaignVersionId);
      const campaignVersion = await bumpCampaign(tx, campaignId, expectedVersion);
      const row = (
        await write<VersionRow>(
          tx,
          `UPDATE growth.campaign_versions SET audience_definition_id = $3, updated_at = now()
           WHERE id = $1 AND campaign_id = $2 RETURNING ${VERSION_COLUMNS}`,
          [campaignVersionId, campaignId, audienceDefinitionId],
        )
      ).rows[0];
      if (row === undefined) throw new Error(`${operation}: the updated row cannot be read`);
      return Object.freeze({ value: toVersion(row), campaignVersion });
    },

    async addVersionTrigger(
      tx: Transaction,
      campaignId,
      expectedVersion,
      campaignVersionId,
      input,
    ) {
      const operation = 'addVersionTrigger';
      assertTransaction(tx, operation);
      assertChildWrite(operation, campaignId, expectedVersion);
      assertThat(isUuid(campaignVersionId), operation, 'campaignVersionId', 'a lowercase uuid');
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isTriggerType(input.triggerType), operation, 'triggerType', 'a trigger type');
      await assertOwnedVersion(tx, campaignId, campaignVersionId);
      const campaignVersion = await bumpCampaign(tx, campaignId, expectedVersion);
      const row = await insertOne<TriggerRow>(
        tx,
        operation,
        `INSERT INTO growth.campaign_triggers (id, campaign_version_id, trigger_type)
         VALUES ($1, $2, $3) RETURNING ${TRIGGER_COLUMNS}`,
        [id, campaignVersionId, input.triggerType],
      );
      return Object.freeze({ value: toTrigger(row), campaignVersion });
    },

    addEligibilityRule(tx: Transaction, campaignId, expectedVersion, campaignVersionId, input) {
      return addRule(
        tx,
        'addEligibilityRule',
        'eligibility_rules',
        campaignId,
        expectedVersion,
        campaignVersionId,
        input,
      );
    },

    addSuppressionRule(tx: Transaction, campaignId, expectedVersion, campaignVersionId, input) {
      return addRule(
        tx,
        'addSuppressionRule',
        'suppression_rules',
        campaignId,
        expectedVersion,
        campaignVersionId,
        input,
      );
    },

    async loadVersionContents(tx: Transaction, campaignVersionId) {
      const operation = 'loadVersionContents';
      assertTransaction(tx, operation);
      assertThat(isUuid(campaignVersionId), operation, 'campaignVersionId', 'a lowercase uuid');
      const version = (await tx.query<VersionRow>(SELECT_CAMPAIGN_VERSION_SQL, [campaignVersionId]))
        .rows[0];
      if (version === undefined) return undefined;
      const trigger = (
        await tx.query<TriggerRow>(
          `SELECT ${TRIGGER_COLUMNS} FROM growth.campaign_triggers WHERE campaign_version_id = $1`,
          [campaignVersionId],
        )
      ).rows[0];
      return Object.freeze({
        version: toVersion(version),
        trigger: trigger === undefined ? null : toTrigger(trigger),
        eligibilityRules: await listRules(tx, 'eligibility_rules', campaignVersionId),
        suppressionRules: await listRules(tx, 'suppression_rules', campaignVersionId),
      });
    },

    async loadCampaignDecisions(tx: Transaction, campaignId) {
      assertTransaction(tx, 'loadCampaignDecisions');
      assertThat(isUuid(campaignId), 'loadCampaignDecisions', 'campaignId', 'a lowercase uuid');
      const row = (
        await tx.query<DecisionRow>(
          `SELECT ${DECISION_COLUMNS} FROM growth.campaigns WHERE id = $1`,
          [campaignId],
        )
      ).rows[0];
      return row === undefined ? undefined : toDecisions(row);
    },

    recordValidation(tx: Transaction, input) {
      return recordDecision(
        tx,
        'recordValidation',
        `UPDATE growth.campaigns SET validated_version_id = $3, validated_by_user_id = $4,
           validated_at = now(), updated_at = now()
         WHERE id = $1 AND version = $2 AND validated_version_id IS NULL
         RETURNING ${DECISION_COLUMNS}`,
        {
          campaignId: input.campaignId,
          version: input.version,
          campaignVersionId: input.campaignVersionId,
          userId: input.validatedByUserId,
        },
      );
    },

    recordApproval(tx: Transaction, input) {
      return recordDecision(
        tx,
        'recordApproval',
        `UPDATE growth.campaigns SET approved_version_id = $3, approved_by_user_id = $4,
           approved_at = now(), updated_at = now()
         WHERE id = $1 AND version = $2 AND approved_version_id IS NULL
         RETURNING ${DECISION_COLUMNS}`,
        {
          campaignId: input.campaignId,
          version: input.version,
          campaignVersionId: input.campaignVersionId,
          userId: input.approvedByUserId,
        },
      );
    },

    async listVersionDrafters(tx: Transaction, campaignVersionId) {
      const operation = 'listVersionDrafters';
      assertTransaction(tx, operation);
      assertThat(isUuid(campaignVersionId), operation, 'campaignVersionId', 'a lowercase uuid');
      const { rows } = await tx.query<QueryRow & { readonly drafter: string | null }>(
        `SELECT c.created_by_user_id AS drafter
           FROM growth.campaign_versions v JOIN growth.campaigns c ON c.id = v.campaign_id
          WHERE v.id = $1
         UNION ALL
         SELECT v.created_by_user_id FROM growth.campaign_versions v WHERE v.id = $1
         UNION ALL
         SELECT a.created_by_user_id
           FROM growth.campaign_versions v
           JOIN growth.audience_definitions a ON a.id = v.audience_definition_id
          WHERE v.id = $1
         UNION ALL
         SELECT s.created_by_user_id
           FROM growth.campaign_versions v
           JOIN growth.segments s ON s.audience_definition_id = v.audience_definition_id
          WHERE v.id = $1`,
        [campaignVersionId],
      );
      const known = rows.map((r) => r.drafter).filter((d): d is string => d !== null);
      return Object.freeze({
        userIds: Object.freeze([...new Set(known)].sort()),
        complete: rows.length > 0 && known.length === rows.length,
      });
    },

    async listCampaignsInState(tx: Transaction, state, limit, after) {
      const operation = 'listCampaignsInState';
      assertTransaction(tx, operation);
      assertThat(isCampaignState(state), operation, 'state', 'a campaign state');
      assertThat(
        Number.isSafeInteger(limit) && limit >= 1 && limit <= 500,
        operation,
        'limit',
        'an integer from 1 to 500',
      );
      const [afterAt, afterId] = stateKeysetParams(after, operation);
      const { rows } = await tx.query<CampaignRow>(
        `SELECT ${CAMPAIGN_COLUMNS} FROM growth.campaigns
         WHERE state = $1 AND ${stateKeysetCondition(3, 4)}
         ORDER BY ${STATE_KEYSET_ORDER} LIMIT $2`,
        [state, limit, afterAt, afterId],
      );
      return Object.freeze(rows.map(toCampaign));
    },

    async listCampaigns(tx: Transaction, limit, afterId) {
      const operation = 'listCampaigns';
      assertTransaction(tx, operation);
      assertThat(
        Number.isSafeInteger(limit) && limit >= 1 && limit <= 500,
        operation,
        'limit',
        'an integer from 1 to 500',
      );
      assertThat(
        afterId === undefined || isUuid(afterId),
        operation,
        'afterId',
        'a lowercase uuid',
      );
      const { rows } = await tx.query<CampaignRow>(
        `SELECT ${CAMPAIGN_COLUMNS} FROM growth.campaigns
         WHERE $2::uuid IS NULL
            OR (created_at, id) < (SELECT created_at, id FROM growth.campaigns WHERE id = $2::uuid)
         ORDER BY created_at DESC, id DESC LIMIT $1`,
        [limit, afterId ?? null],
      );
      return Object.freeze(rows.map(toCampaign));
    },
  });
}

export const campaignRepository: CampaignRepository = createCampaignRepository();
