import { randomUUID } from 'node:crypto';

import type { QueryRow, Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import type { CampaignRecipient, RecipientRepository } from '../../domain/aggregates/model.js';
import {
  GROWTH_CAMPAIGN_RECIPIENT_NOT_FOUND,
  GROWTH_WRITE_CONFLICT,
} from '../../domain/errors/growth-errors.js';
import { assertThat, isCode, isDate, isRecord, isUuid } from '../../domain/value-objects/checks.js';
import {
  type RecipientState,
  isRecipientState,
  isRefusedRecipientState,
} from '../../domain/value-objects/vocabulary.js';
import { assertTransaction, write } from './sql.js';

/**
 * The CampaignRecipient repository (FIX-GROW-001 decisions D-1, D-11). A recipient is a person by
 * reference (a Customer & Identity user id and, optionally, a Home Intelligence property id),
 * never a contact address or a consent record (FD-14 statement 1). One recipient per person per
 * run, created idempotently for the audience job. A move is saved only while the recipient is in
 * the state the caller read (compare-and-set on the state, specification section 13): recipients
 * of one run never serialize on the run's version during fan-out; a move to the state already
 * held is refused (review m-3). The consent-read instant is written once: a later move passes
 * null or the same instant, and a different one is refused by `campaign_recipients_consent_fixed`
 * as `GROWTH_WRITE_CONFLICT` (review m-2). Which moves are legal is
 * FIX-GROW-003's; the schema holds the evidence shape (a reason exactly for a refusal; the
 * consent-read instant for a send request and after).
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

    async listRecipientsInState(tx: Transaction, campaignRunId, state, limit) {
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
      const { rows } = await tx.query<RecipientRow>(
        `SELECT ${COLUMNS} FROM growth.campaign_recipients
         WHERE campaign_run_id = $1 AND state = $2 ORDER BY state_changed_at, id LIMIT $3`,
        [campaignRunId, state, limit],
      );
      return Object.freeze(rows.map(toRecipient));
    },

    async saveRecipientState(tx: Transaction, change) {
      const operation = 'saveRecipientState';
      assertTransaction(tx, operation);
      assertThat(isRecord(change), operation, 'change', 'an object');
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
  });
}

export const recipientRepository: RecipientRepository = createRecipientRepository();
