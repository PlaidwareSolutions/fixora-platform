import { randomUUID } from 'node:crypto';

import type { QueryRow, Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import type { CampaignRecipient, RecipientRepository } from '../../domain/aggregates/model.js';
import {
  GROWTH_CAMPAIGN_RECIPIENT_NOT_FOUND,
  GROWTH_WRITE_CONFLICT,
} from '../../domain/errors/growth-errors.js';
import { GROWTH_SEND_NOT_PERMITTED } from '../../domain/errors/growth-rule-errors.js';
import { isMintedChange } from '../../domain/state-machines/changes.js';
import { SENDING_CAMPAIGN_STATE } from '../../domain/state-machines/transitions.js';
import { assertThat, isCode, isDate, isRecord, isUuid } from '../../domain/value-objects/checks.js';
import {
  type RecipientState,
  isRecipientState,
  isRefusedRecipientState,
} from '../../domain/value-objects/vocabulary.js';
import {
  STATE_KEYSET_ORDER,
  assertTransaction,
  stateKeysetCondition,
  stateKeysetParams,
  write,
} from './sql.js';

/**
 * The CampaignRecipient repository (FIX-GROW-001 decisions D-1, D-11). A recipient is a person by
 * reference (a Customer & Identity user id and, optionally, a Home Intelligence property id),
 * never a contact address or a consent record (FD-14 statement 1). One recipient per person per
 * run, created idempotently for the audience job. A move is saved only while the recipient is in
 * the state the caller read (compare-and-set on the state, specification section 13): recipients
 * of one run never serialize on the run's version during fan-out; a move to the state already
 * held is refused (review m-3). The consent-read instant is written once: a later move passes
 * null or the same instant, and a different one is refused by `campaign_recipients_consent_fixed`
 * as `GROWTH_WRITE_CONFLICT` (review m-2). A state is saved only from a change a FIX-GROW-003
 * operation minted (its decision D-2), so which moves are legal is the machine's; the schema holds
 * the evidence shape (a reason exactly for a refusal; the consent-read instant for a send request
 * and after). A send request is saved only while the campaign is `RUNNING`, read under a share lock
 * on the campaign row (FIX-GROW-003 decision D-7): once a pause commits, no send request commits
 * after it, and a pause in flight is waited for and then refuses the send request.
 */

const COLUMNS =
  'id, campaign_run_id, recipient_user_id, property_id, state, state_changed_at, reason_code, consent_checked_at, created_at, updated_at';

interface RecipientRow extends QueryRow {
  readonly id: string;
  readonly campaign_run_id: string;
  readonly recipient_user_id: string;
  readonly property_id: string | null;
  readonly state: RecipientState;
  readonly state_changed_at: Date;
  readonly reason_code: string | null;
  readonly consent_checked_at: Date | null;
  readonly created_at: Date;
  readonly updated_at: Date;
}

const toRecipient = (row: RecipientRow): CampaignRecipient =>
  Object.freeze({
    id: row.id,
    campaignRunId: row.campaign_run_id,
    recipientUserId: row.recipient_user_id,
    propertyId: row.property_id,
    state: row.state,
    stateChangedAt: row.state_changed_at,
    reasonCode: row.reason_code,
    consentCheckedAt: row.consent_checked_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });

const SELECT_SQL = `SELECT ${COLUMNS} FROM growth.campaign_recipients WHERE id = $1`;
/** The largest page a caller may ask for: an engineering bound, not a product rule. */
const MAX_PAGE = 500;

/**
 * FIX-GROW-003 decision D-7 ("`PAUSED` stops further send requests in the same transaction that
 * pauses"): the campaign row is share-locked and its state read in this transaction. A pause that
 * committed is seen; a pause in flight holds the row and is waited for, and its committed state is
 * then read (READ COMMITTED re-reads a locked row's latest version). An unknown recipient falls
 * through to the not-found answer of the save.
 */
async function assertCampaignSending(tx: Transaction, recipientId: string): Promise<void> {
  const { rows } = await tx.query<{ readonly state: string } & QueryRow>(
    `SELECT c.state FROM growth.campaign_recipients r
       JOIN growth.campaign_runs u ON u.id = r.campaign_run_id
       JOIN growth.campaigns c ON c.id = u.campaign_id
     WHERE r.id = $1 FOR SHARE OF c`,
    [recipientId],
  );
  const campaign = rows[0];
  if (campaign !== undefined && campaign.state !== SENDING_CAMPAIGN_STATE) {
    throw new AppError(GROWTH_SEND_NOT_PERMITTED, { details: { reason: 'CAMPAIGN_NOT_RUNNING' } });
  }
}

export function createRecipientRepository(): RecipientRepository {
  return Object.freeze<RecipientRepository>({
    async createRecipient(tx: Transaction, input) {
      const operation = 'createRecipient';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isUuid(input.campaignRunId), operation, 'campaignRunId', 'a lowercase uuid');
      assertThat(isUuid(input.recipientUserId), operation, 'recipientUserId', 'a lowercase uuid');
      assertThat(
        input.propertyId === null || isUuid(input.propertyId),
        operation,
        'propertyId',
        'a lowercase uuid or null',
      );
      const inserted = (
        await write<RecipientRow>(
          tx,
          `INSERT INTO growth.campaign_recipients (id, campaign_run_id, recipient_user_id, property_id)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT ON CONSTRAINT campaign_recipients_run_user_key DO NOTHING
           RETURNING ${COLUMNS}`,
          [id, input.campaignRunId, input.recipientUserId, input.propertyId],
        )
      ).rows[0];
      if (inserted !== undefined)
        return Object.freeze({ recipient: toRecipient(inserted), created: true });
      const existing = (
        await tx.query<RecipientRow>(
          `SELECT ${COLUMNS} FROM growth.campaign_recipients
           WHERE campaign_run_id = $1 AND recipient_user_id = $2`,
          [input.campaignRunId, input.recipientUserId],
        )
      ).rows[0];
      if (existing === undefined) throw new Error(`${operation}: the existing row cannot be read`);
      return Object.freeze({ recipient: toRecipient(existing), created: false });
    },

    async loadRecipient(tx: Transaction, id) {
      assertTransaction(tx, 'loadRecipient');
      assertThat(isUuid(id), 'loadRecipient', 'id', 'a lowercase uuid');
      const row = (await tx.query<RecipientRow>(SELECT_SQL, [id])).rows[0];
      return row === undefined ? undefined : toRecipient(row);
    },

    async findRecipient(tx: Transaction, campaignRunId, recipientUserId) {
      const operation = 'findRecipient';
      assertTransaction(tx, operation);
      assertThat(isUuid(campaignRunId), operation, 'campaignRunId', 'a lowercase uuid');
      assertThat(isUuid(recipientUserId), operation, 'recipientUserId', 'a lowercase uuid');
      const row = (
        await tx.query<RecipientRow>(
          `SELECT ${COLUMNS} FROM growth.campaign_recipients
           WHERE campaign_run_id = $1 AND recipient_user_id = $2`,
          [campaignRunId, recipientUserId],
        )
      ).rows[0];
      return row === undefined ? undefined : toRecipient(row);
    },

    async listRecipientsInState(tx: Transaction, campaignRunId, state, limit, after) {
      const operation = 'listRecipientsInState';
      assertTransaction(tx, operation);
      assertThat(isUuid(campaignRunId), operation, 'campaignRunId', 'a lowercase uuid');
      assertThat(isRecipientState(state), operation, 'state', 'a recipient state');
      assertThat(
        Number.isSafeInteger(limit) && limit >= 1 && limit <= MAX_PAGE,
        operation,
        'limit',
        `an integer from 1 to ${String(MAX_PAGE)}`,
      );
      const [afterAt, afterId] = stateKeysetParams(after, operation);
      const { rows } = await tx.query<RecipientRow>(
        `SELECT ${COLUMNS} FROM growth.campaign_recipients
         WHERE campaign_run_id = $1 AND state = $2 AND ${stateKeysetCondition(4, 5)}
         ORDER BY ${STATE_KEYSET_ORDER} LIMIT $3`,
        [campaignRunId, state, limit, afterAt, afterId],
      );
      return Object.freeze(rows.map(toRecipient));
    },

    async listPendingRecipientsOfUser(tx: Transaction, recipientUserId, limit) {
      const operation = 'listPendingRecipientsOfUser';
      assertTransaction(tx, operation);
      assertThat(isUuid(recipientUserId), operation, 'recipientUserId', 'a lowercase uuid');
      assertThat(
        Number.isSafeInteger(limit) && limit >= 1 && limit <= MAX_PAGE,
        operation,
        'limit',
        `an integer from 1 to ${String(MAX_PAGE)}`,
      );
      const { rows } = await tx.query<RecipientRow>(
        `SELECT ${COLUMNS} FROM growth.campaign_recipients
         WHERE recipient_user_id = $1 AND state IN ('CANDIDATE', 'ELIGIBLE')
         ORDER BY created_at, id LIMIT $2`,
        [recipientUserId, limit],
      );
      return Object.freeze(rows.map(toRecipient));
    },

    async listSentRecipientsOfProperty(tx: Transaction, propertyId, limit, after) {
      const operation = 'listSentRecipientsOfProperty';
      assertTransaction(tx, operation);
      assertThat(isUuid(propertyId), operation, 'propertyId', 'a lowercase uuid');
      assertThat(
        Number.isSafeInteger(limit) && limit >= 1 && limit <= MAX_PAGE,
        operation,
        'limit',
        `an integer from 1 to ${String(MAX_PAGE)}`,
      );
      assertThat(after === null || isUuid(after), operation, 'after', 'a lowercase uuid or null');
      const { rows } = await tx.query<RecipientRow>(
        `SELECT ${COLUMNS} FROM growth.campaign_recipients
         WHERE property_id = $1 AND state IN ('SENT') AND ($3::uuid IS NULL OR id > $3::uuid)
         ORDER BY id LIMIT $2`,
        [propertyId, limit, after],
      );
      return Object.freeze(rows.map(toRecipient));
    },

    async saveRecipientState(tx: Transaction, change) {
      const operation = 'saveRecipientState';
      assertTransaction(tx, operation);
      assertThat(isRecord(change), operation, 'change', 'an object');
      // FIX-GROW-003 D-2: only a change a state-machine operation returned, unchanged
      assertThat(
        isMintedChange(change),
        operation,
        'change',
        'a change minted by a recipient operation',
      );
      assertThat(isUuid(change.id), operation, 'id', 'a lowercase uuid');
      assertThat(
        isRecipientState(change.expectedState),
        operation,
        'expectedState',
        'a recipient state',
      );
      assertThat(isRecipientState(change.state), operation, 'state', 'a recipient state');
      assertThat(
        change.state !== change.expectedState,
        operation,
        'state',
        'a state other than expectedState',
      );
      assertThat(
        isRefusedRecipientState(change.state)
          ? isCode(change.reasonCode)
          : change.reasonCode === null,
        operation,
        'reasonCode',
        'an upper-case code exactly for a refused state',
      );
      assertThat(
        change.consentCheckedAt === null || isDate(change.consentCheckedAt),
        operation,
        'consentCheckedAt',
        'a valid Date or null',
      );
      if (change.state === 'SEND_REQUESTED') await assertCampaignSending(tx, change.id);
      const row = (
        await write<RecipientRow>(
          tx,
          `UPDATE growth.campaign_recipients SET
             state_changed_at = now(), state = $3, reason_code = $4,
             consent_checked_at = COALESCE($5, consent_checked_at), updated_at = now()
           WHERE id = $1 AND state = $2 RETURNING ${COLUMNS}`,
          [
            change.id,
            change.expectedState,
            change.state,
            change.reasonCode,
            change.consentCheckedAt,
          ],
        )
      ).rows[0];
      if (row !== undefined) return toRecipient(row);
      const exists = await tx.query('SELECT id FROM growth.campaign_recipients WHERE id = $1', [
        change.id,
      ]);
      throw new AppError(
        exists.rows.length === 0 ? GROWTH_CAMPAIGN_RECIPIENT_NOT_FOUND : GROWTH_WRITE_CONFLICT,
      );
    },

    async countRecipientsByState(tx: Transaction, campaignRunId) {
      const operation = 'countRecipientsByState';
      assertTransaction(tx, operation);
      assertThat(isUuid(campaignRunId), operation, 'campaignRunId', 'a lowercase uuid');
      const { rows } = await tx.query<QueryRow & { readonly state: string; readonly n: number }>(
        `SELECT state, count(*)::integer AS n FROM growth.campaign_recipients
         WHERE campaign_run_id = $1 GROUP BY state`,
        [campaignRunId],
      );
      const counts: Partial<Record<RecipientState, number>> = {};
      for (const row of rows) if (isRecipientState(row.state)) counts[row.state] = row.n;
      return Object.freeze(counts);
    },
  });
}

export const recipientRepository: RecipientRepository = createRecipientRepository();
