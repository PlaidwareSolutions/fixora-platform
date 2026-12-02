import { randomUUID } from 'node:crypto';

import type { QueryRow, Transaction } from '@fixora/platform-database';

import type {
  Notification,
  PromotionalSend,
  PromotionalSendRepository,
} from '../../domain/aggregates/model.js';
import { assertThat, isCode, isDate, isRecord, isUuid } from '../../domain/value-objects/checks.js';
import {
  CAMPAIGN_SEND_OUTCOMES,
  type CampaignSendOutcome,
} from '../../domain/value-objects/vocabulary.js';
import { CAMPAIGN_RECIPIENT_RECORD } from '../../domain/value-objects/catalogue.js';
import { notificationRepository } from './notification-repository.js';
import { assertTransaction, write } from './sql.js';

/**
 * The promotional sends (FIX-ENG-007 plan D-3, D-5, D-6): one row per Growth send request, keyed by
 * the campaign recipient, a record of the `Notification` aggregate. The insert is idempotent on the
 * recipient (and on the event): a replay or a second event for the same recipient inserts nothing
 * and never aborts the transaction. The settlement is written once (the migration's guard). The
 * campaign, run and recipient ids are bare Growth identifiers: nothing here reads another schema.
 */

const COLUMNS = `id, campaign_recipient_id, source_event_id, campaign_id, campaign_run_id,
  recipient_user_id, campaign_type, created_at, settled_at, settled_outcome`;

interface SendRow extends QueryRow {
  readonly id: string;
  readonly campaign_recipient_id: string;
  readonly source_event_id: string;
  readonly campaign_id: string;
  readonly campaign_run_id: string;
  readonly recipient_user_id: string;
  readonly campaign_type: string;
  readonly created_at: Date;
  readonly settled_at: Date | null;
  readonly settled_outcome: CampaignSendOutcome | null;
}

const toSend = (row: SendRow): PromotionalSend =>
  Object.freeze({
    id: row.id,
    campaignRecipientId: row.campaign_recipient_id,
    sourceEventId: row.source_event_id,
    campaignId: row.campaign_id,
    campaignRunId: row.campaign_run_id,
    recipientUserId: row.recipient_user_id,
    campaignType: row.campaign_type,
    createdAt: row.created_at,
    settledAt: row.settled_at,
    settledOutcome: row.settled_outcome,
  });

// a send for the recipient (or the event) already there: nothing is inserted, nothing aborts
const INSERT_SQL = `INSERT INTO engagement.promotional_sends
    (id, campaign_recipient_id, source_event_id, campaign_id, campaign_run_id, recipient_user_id,
     campaign_type)
  VALUES ($1, $2, $3, $4, $5, $6, $7)
  ON CONFLICT DO NOTHING
  RETURNING ${COLUMNS}`;
const BY_RECIPIENT_SQL = `SELECT ${COLUMNS} FROM engagement.promotional_sends
  WHERE campaign_recipient_id = $1`;
const BY_EVENT_SQL = `SELECT ${COLUMNS} FROM engagement.promotional_sends
  WHERE source_event_id = $1`;
const LOCK_SQL = `SELECT ${COLUMNS} FROM engagement.promotional_sends
  WHERE campaign_recipient_id = $1 FOR UPDATE`;
const NOTICES_SQL = `SELECT id FROM engagement.notifications
  WHERE related_record_type = $1 AND related_record_id = $2 ORDER BY channel, id`;
// D-4: one promotional decision per recipient at a time, released with the transaction
const LOCK_RECIPIENT_SQL = `SELECT pg_advisory_xact_lock(hashtextextended('engagement.promotional:' || $1, 0))`;
const SETTLE_SQL = `UPDATE engagement.promotional_sends SET settled_at = $2, settled_outcome = $3
  WHERE id = $1 AND settled_at IS NULL RETURNING ${COLUMNS}`;

export function createPromotionalSendRepository(): PromotionalSendRepository {
  return Object.freeze<PromotionalSendRepository>({
    async recordSend(tx: Transaction, input) {
      const operation = 'recordSend';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      for (const [field, value] of [
        ['id', id],
        ['campaignRecipientId', input.campaignRecipientId],
        ['sourceEventId', input.sourceEventId],
        ['campaignId', input.campaignId],
        ['campaignRunId', input.campaignRunId],
        ['recipientUserId', input.recipientUserId],
      ] as const) {
        assertThat(isUuid(value), operation, field, 'a lowercase uuid');
      }
      assertThat(isCode(input.campaignType), operation, 'campaignType', 'an upper-case code');
      const inserted = (
        await write<SendRow>(tx, INSERT_SQL, [
          id,
          input.campaignRecipientId,
          input.sourceEventId,
          input.campaignId,
          input.campaignRunId,
          input.recipientUserId,
          input.campaignType,
        ])
      ).rows[0];
      if (inserted !== undefined) return Object.freeze({ created: true, send: toSend(inserted) });
      const existing =
        (await tx.query<SendRow>(BY_RECIPIENT_SQL, [input.campaignRecipientId])).rows[0] ??
        (await tx.query<SendRow>(BY_EVENT_SQL, [input.sourceEventId])).rows[0];
      if (existing === undefined) throw new Error(`${operation}: the existing row cannot be read`);
      return Object.freeze({ created: false, send: toSend(existing) });
    },

    async lockRecipient(tx: Transaction, userId) {
      assertTransaction(tx, 'lockRecipient');
      assertThat(isUuid(userId), 'lockRecipient', 'userId', 'a lowercase uuid');
      await tx.query(LOCK_RECIPIENT_SQL, [userId]);
    },

    async findByCampaignRecipient(tx: Transaction, campaignRecipientId) {
      assertTransaction(tx, 'findByCampaignRecipient');
      assertThat(isUuid(campaignRecipientId), 'findByCampaignRecipient', 'id', 'a lowercase uuid');
      const row = (await tx.query<SendRow>(BY_RECIPIENT_SQL, [campaignRecipientId])).rows[0];
      return row === undefined ? undefined : toSend(row);
    },

    async lockByCampaignRecipient(tx: Transaction, campaignRecipientId) {
      assertTransaction(tx, 'lockByCampaignRecipient');
      assertThat(isUuid(campaignRecipientId), 'lockByCampaignRecipient', 'id', 'a lowercase uuid');
      const row = (await tx.query<SendRow>(LOCK_SQL, [campaignRecipientId])).rows[0];
      return row === undefined ? undefined : toSend(row);
    },

    async listNotices(tx: Transaction, campaignRecipientId) {
      assertTransaction(tx, 'listNotices');
      assertThat(isUuid(campaignRecipientId), 'listNotices', 'id', 'a lowercase uuid');
      const { rows } = await tx.query<{ readonly id: string } & QueryRow>(NOTICES_SQL, [
        CAMPAIGN_RECIPIENT_RECORD,
        campaignRecipientId,
      ]);
      const notices: Notification[] = [];
      for (const row of rows) {
        const n = await notificationRepository.loadNotification(tx, row.id);
        if (n !== undefined) notices.push(n);
      }
      return Object.freeze(notices);
    },

    async settle(tx: Transaction, id, input) {
      const operation = 'settle';
      assertTransaction(tx, operation);
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(
        (CAMPAIGN_SEND_OUTCOMES as readonly unknown[]).includes(input.outcome),
        operation,
        'outcome',
        'DELIVERED, REFUSED or FAILED',
      );
      assertThat(isDate(input.settledAt), operation, 'settledAt', 'a valid Date');
      const row = (await write<SendRow>(tx, SETTLE_SQL, [id, input.settledAt, input.outcome]))
        .rows[0];
      if (row === undefined)
        throw new Error(`${operation}: the send is unknown or already settled`);
      return toSend(row);
    },
  });
}

export const promotionalSendRepository: PromotionalSendRepository =
  createPromotionalSendRepository();
