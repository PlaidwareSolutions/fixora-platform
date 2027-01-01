import { randomUUID } from 'node:crypto';

import type { QueryParam, QueryRow, Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import type {
  DeliveryAttempt,
  NewNotification,
  Notification,
  NotificationHealthRow,
  NotificationRepository,
} from '../../domain/aggregates/model.js';
import {
  ENGAGEMENT_DELIVERY_ATTEMPT_NOT_FOUND,
  ENGAGEMENT_NOTIFICATION_NOT_FOUND,
  ENGAGEMENT_WRITE_CONFLICT,
} from '../../domain/errors/engagement-errors.js';
import { isMintedChange } from '../../domain/state-machines/changes.js';
import { FINAL_REASONS, type FinalReason } from '../../domain/state-machines/common.js';
import { classifyOutcome } from '../../domain/state-machines/delivery-rules.js';
import {
  assertThat,
  isCode,
  isDate,
  isProviderReference,
  isRecord,
  isUuid,
  isVersionNumber,
} from '../../domain/value-objects/checks.js';
import {
  DELIVERY_OUTCOMES,
  type DeliveryChannel,
  INBOX_STATE,
  type MessageClass,
  type NotificationState,
  isDeliveryChannel,
  isMessageClass,
  isNotificationState,
} from '../../domain/value-objects/vocabulary.js';
import { assertTransaction, bumpRoot, insertOne, saveVersioned, write } from './sql.js';

/**
 * The Notification repository (FIX-ENG-001 decisions D-1, D-6, D-7, D-16; invariants 4 and 5). The
 * notification is saved by compare-and-set; its delivery attempts and their results are written
 * only under the notification's expected version, compared and bumped in the same transaction, so
 * an attempt cannot land after a concurrent state move the command did not read. Attempts are
 * numbered in the insert; each result column is written once. The provider reference is opaque
 * adapter metadata (invariant 5), never a key. The recipient is a user reference: no address exists
 * here (outline G-5). Which state moves are legal is FIX-ENG-003's: a save takes only a change one of
 * its operations returned (decision D-2).
 */

const NOTIFICATION_COLUMNS = `id, recipient_user_id, notification_type, channel, template_version_id,
  related_record_type, related_record_id, source_event_id, state, state_changed_at, read_at,
  withheld_at, withheld_reason, stale_flagged_at, message_class, final_reason, version, created_at,
  updated_at`;
const ATTEMPT_COLUMNS = `id, notification_id, attempt_number, attempted_at, provider_reference,
  outcome_code, outcome_recorded_at, created_at`;

interface NotificationRow extends QueryRow {
  readonly id: string;
  readonly recipient_user_id: string;
  readonly notification_type: string;
  readonly channel: DeliveryChannel;
  readonly template_version_id: string;
  readonly related_record_type: string | null;
  readonly related_record_id: string | null;
  readonly source_event_id: string | null;
  readonly state: NotificationState;
  readonly state_changed_at: Date;
  readonly read_at: Date | null;
  readonly withheld_at: Date | null;
  readonly withheld_reason: string | null;
  readonly stale_flagged_at: Date | null;
  readonly message_class: MessageClass;
  readonly final_reason: FinalReason | null;
  readonly version: number;
  readonly created_at: Date;
  readonly updated_at: Date;
}

interface InboxRow extends NotificationRow {
  readonly subject_text: string | null;
  readonly body_text: string;
}

interface AttemptRow extends QueryRow {
  readonly id: string;
  readonly notification_id: string;
  readonly attempt_number: number;
  readonly attempted_at: Date;
  readonly provider_reference: string | null;
  readonly outcome_code: string | null;
  readonly outcome_recorded_at: Date | null;
  readonly created_at: Date;
}

const toNotification = (row: NotificationRow): Notification =>
  Object.freeze({
    id: row.id,
    recipientUserId: row.recipient_user_id,
    notificationType: row.notification_type,
    channel: row.channel,
    templateVersionId: row.template_version_id,
    relatedRecordType: row.related_record_type,
    relatedRecordId: row.related_record_id,
    sourceEventId: row.source_event_id,
    state: row.state,
    stateChangedAt: row.state_changed_at,
    readAt: row.read_at,
    withheldAt: row.withheld_at,
    withheldReason: row.withheld_reason,
    staleFlaggedAt: row.stale_flagged_at,
    messageClass: row.message_class,
    finalReason: row.final_reason,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });

const toAttempt = (row: AttemptRow): DeliveryAttempt =>
  Object.freeze({
    id: row.id,
    notificationId: row.notification_id,
    attemptNumber: row.attempt_number,
    attemptedAt: row.attempted_at,
    providerReference: row.provider_reference,
    outcomeCode: row.outcome_code,
    outcomeRecordedAt: row.outcome_recorded_at,
    createdAt: row.created_at,
  });

const SELECT_SQL = `SELECT ${NOTIFICATION_COLUMNS} FROM engagement.notifications WHERE id = $1`;
// FIX-ENG-007 D-6: a null final reason keeps what is stored (the guard writes it once)
const SAVE_SQL = `UPDATE engagement.notifications SET
  state_changed_at = CASE WHEN state IS DISTINCT FROM $2 THEN now() ELSE state_changed_at END,
  state = $2, final_reason = coalesce($4, final_reason), updated_at = now(), version = version + 1
  WHERE id = $1 AND version = $3 RETURNING version`;
const SELECT_VERSION_SQL = 'SELECT version FROM engagement.notifications WHERE id = $1';
const APPEND_ATTEMPT_SQL = `INSERT INTO engagement.delivery_attempts
    (id, notification_id, attempt_number, attempted_at)
  VALUES ($1, $2,
    (SELECT coalesce(max(a.attempt_number), 0) + 1 FROM engagement.delivery_attempts a
     WHERE a.notification_id = $2),
    $3)
  RETURNING ${ATTEMPT_COLUMNS}`;
// a null provider reference keeps what is stored; the guard refuses to overwrite a written result
const OUTCOME_SQL = `UPDATE engagement.delivery_attempts SET
  outcome_code = $3, outcome_recorded_at = $4,
  provider_reference = coalesce($5, provider_reference)
  WHERE id = $1 AND notification_id = $2 RETURNING ${ATTEMPT_COLUMNS}`;

// FIX-ENG-006 D-6: the provider reference only, written once on an attempt with no outcome yet
const REFERENCE_SQL = `UPDATE engagement.delivery_attempts SET provider_reference = $3
  WHERE id = $1 AND notification_id = $2 AND provider_reference IS NULL AND outcome_code IS NULL
  RETURNING ${ATTEMPT_COLUMNS}`;
const INSERT_COLUMNS = `(id, recipient_user_id, notification_type, channel, template_version_id,
    related_record_type, related_record_id, source_event_id, message_class)`;
const INSERT_SQL = `INSERT INTO engagement.notifications ${INSERT_COLUMNS}
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING ${NOTIFICATION_COLUMNS}`;
const INSERT_FOR_EVENT_SQL = `INSERT INTO engagement.notifications ${INSERT_COLUMNS}
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
  ON CONFLICT (source_event_id, recipient_user_id, notification_type, channel)
    WHERE source_event_id IS NOT NULL DO NOTHING
  RETURNING ${NOTIFICATION_COLUMNS}`;
const SELECT_BY_EVENT_SQL = `SELECT ${NOTIFICATION_COLUMNS} FROM engagement.notifications
  WHERE source_event_id = $1 AND recipient_user_id = $2 AND notification_type = $3 AND channel = $4`;
// FIX-ENG-002 (A-3): the inbox is the recipient's delivered in-app notices, newest first; the keyset
// cursor must be one of them (an unknown and another person's id answer alike)
const INBOX_FILTER = `n.recipient_user_id = $1 AND n.channel = 'IN_APP' AND n.state = $2`;
const INBOX_COLUMNS = NOTIFICATION_COLUMNS.split(',')
  .map((column) => `n.${column.trim()}`)
  .join(', ');
const INBOX_SQL = `SELECT ${INBOX_COLUMNS}, v.subject_text, v.body_text
  FROM engagement.notifications n
  JOIN engagement.template_versions v ON v.id = n.template_version_id
  WHERE ${INBOX_FILTER}
  ORDER BY n.created_at DESC, n.id DESC LIMIT $3`;
const INBOX_AFTER_SQL = `SELECT ${INBOX_COLUMNS}, v.subject_text, v.body_text
  FROM engagement.notifications n
  JOIN engagement.template_versions v ON v.id = n.template_version_id
  JOIN engagement.notifications c ON c.id = $4 AND c.recipient_user_id = $1
    AND c.channel = 'IN_APP' AND c.state = $2
  WHERE ${INBOX_FILTER} AND (n.created_at, n.id) < (c.created_at, c.id)
  ORDER BY n.created_at DESC, n.id DESC LIMIT $3`;
const INBOX_CURSOR_SQL = `SELECT 1 AS found FROM engagement.notifications n
  WHERE n.id = $3 AND ${INBOX_FILTER}`;
const UNREAD_SQL = `SELECT count(*)::integer AS unread FROM engagement.notifications n
  WHERE ${INBOX_FILTER} AND n.read_at IS NULL`;
const MARK_READ_SQL = `UPDATE engagement.notifications SET read_at = $3, updated_at = now(),
  version = version + 1 WHERE id = $1 AND version = $2 RETURNING version`;

// FIX-ENG-004 D-8: the withheld mark is written once, under the version (the guard holds it)
const MARK_WITHHELD_SQL = `UPDATE engagement.notifications SET withheld_at = $3,
  withheld_reason = $4, updated_at = now(), version = version + 1
  WHERE id = $1 AND version = $2 RETURNING version`;
// FIX-ENG-004 D-9, D-10: what the jobs read; a withheld notice is never listed (D-8)
const IN_STATE_SQL = `SELECT ${NOTIFICATION_COLUMNS} FROM engagement.notifications
  WHERE state = $1 AND withheld_at IS NULL ORDER BY state_changed_at, id LIMIT $2`;
// FIX-VS-010 plan section 12: the notice the drill names; two rows are enough to refuse "more than one"
const WAITING_SQL = `SELECT ${NOTIFICATION_COLUMNS} FROM engagement.notifications
  WHERE recipient_user_id = $1 AND notification_type = $2 AND related_record_id = $3
    AND channel = $4 AND state = $5 AND withheld_at IS NULL
  ORDER BY created_at, id LIMIT 2`;
// G-ENG-005-3 D-3: the notices waiting for a person, by channel, in one statement. A notice needs a
// person when it is SENT ($2) and its latest attempt holds an answer outside the resolved outcomes
// ($3, derived from the domain's classifyOutcome); an open attempt (no answer yet) is not counted.
// The states are bound, never written as literals here (FIX-ENG-003 AC-3, `sources.test.ts`).
// FIX-ENG-007 D-8: a promotional notice refused at the recheck ($4, $5) ended as designed and
// waits for nobody, so it is not counted.
const HEALTH_SQL = `SELECT 'FAILED_FINAL' AS backlog, n.channel, count(*)::integer AS count,
    min(n.state_changed_at) AS oldest_at
  FROM engagement.notifications n
  WHERE n.state = $1 AND NOT (n.message_class = $4 AND n.final_reason = $5)
  GROUP BY n.channel
  UNION ALL
  SELECT 'NEEDS_PERSON' AS backlog, n.channel, count(*)::integer AS count,
    min(a.outcome_recorded_at) AS oldest_at
  FROM engagement.notifications n
  JOIN engagement.delivery_attempts a ON a.notification_id = n.id
   AND a.attempt_number = (SELECT max(b.attempt_number) FROM engagement.delivery_attempts b
                            WHERE b.notification_id = n.id)
  WHERE n.state = $2 AND a.outcome_code IS NOT NULL AND NOT (a.outcome_code = ANY ($3::text[]))
  GROUP BY n.channel`;
/** The terminal failure, and the state in which an unmapped answer leaves a notice (FIX-ENG-003 D-5). */
const HEALTH_FINAL: NotificationState = 'FAILED_FINAL';
const HEALTH_AWAITING: NotificationState = 'SENT';
const HEALTH_PROMOTIONAL: MessageClass = 'PROMOTIONAL';
const HEALTH_REFUSED: FinalReason = 'NOT_ELIGIBLE';
/** The outcomes that resolve an attempt (a delivery or a failure); any other answer needs a person. */
const RESOLVED_OUTCOMES: readonly string[] = Object.freeze(
  DELIVERY_OUTCOMES.filter((outcome) => classifyOutcome(outcome) !== 'UNRESOLVED'),
);

interface HealthRow extends QueryRow {
  readonly backlog: string;
  readonly channel: string;
  readonly count: number;
  readonly oldest_at: Date;
}

function toHealthRow(row: HealthRow): NotificationHealthRow {
  const operation = 'readNotificationHealth';
  const { backlog, channel, count } = row;
  const isBacklog = backlog === 'FAILED_FINAL' || backlog === 'NEEDS_PERSON';
  assertThat(isBacklog, operation, 'backlog', 'FAILED_FINAL or NEEDS_PERSON');
  assertThat(isDeliveryChannel(channel), operation, 'channel', 'a delivery channel');
  assertThat(Number.isSafeInteger(count) && count >= 1, operation, 'count', 'a positive count');
  assertThat(isDate(row.oldest_at), operation, 'oldest_at', 'a valid Date');
  return Object.freeze({
    backlog: backlog as NotificationHealthRow['backlog'],
    channel: channel as DeliveryChannel,
    count,
    oldestAt: row.oldest_at,
  });
}

const ATTEMPT_COLUMNS_OF_A = ATTEMPT_COLUMNS.split(',')
  .map((column) => `a.${column.trim()}`)
  .join(', ');
const NOTIFICATION_COLUMNS_OF_N = NOTIFICATION_COLUMNS.split(',')
  .map((column) => `n.${column.trim()}`)
  .join(', ');
const STALE_SQL = `SELECT ${NOTIFICATION_COLUMNS_OF_N}, ${ATTEMPT_COLUMNS_OF_A.replace(/a\.(\w+)/g, 'a.$1 AS attempt_$1')}
  FROM engagement.notifications n
  JOIN engagement.delivery_attempts a ON a.notification_id = n.id
   AND a.attempt_number = (SELECT max(b.attempt_number) FROM engagement.delivery_attempts b
                            WHERE b.notification_id = n.id)
  WHERE n.state = $1 AND n.stale_flagged_at IS NULL AND a.outcome_code IS NULL
    AND a.attempted_at <= $2
  ORDER BY a.attempted_at, n.id LIMIT $3`;

// review m-1: the stale mark, once, on a notice still in the state it was listed in (a read of
// the state, never a write of it); the version moves with it
const MARK_STALE_SQL = `UPDATE engagement.notifications SET stale_flagged_at = $3,
  updated_at = now(), version = version + 1
  WHERE id = $1 AND stale_flagged_at IS NULL AND state IS NOT DISTINCT FROM $2 RETURNING id`;

const ATTEMPT_OF_SQL = `SELECT 1 AS found FROM engagement.delivery_attempts
  WHERE id = $1 AND notification_id = $2`;

/** The checked insert parameters of a new notification, in INSERT_COLUMNS order. */
function notificationParams(input: NewNotification, operation: string): QueryParam[] {
  assertThat(isRecord(input), operation, 'input', 'an object');
  const id = input.id ?? randomUUID();
  assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
  assertThat(isUuid(input.recipientUserId), operation, 'recipientUserId', 'a lowercase uuid');
  assertThat(isCode(input.notificationType), operation, 'notificationType', 'a code');
  assertThat(isDeliveryChannel(input.channel), operation, 'channel', 'IN_APP or EMAIL');
  assertThat(isUuid(input.templateVersionId), operation, 'templateVersionId', 'a uuid');
  const relatedRecordType = input.relatedRecordType ?? null;
  const relatedRecordId = input.relatedRecordId ?? null;
  assertThat(
    (relatedRecordType === null && relatedRecordId === null) ||
      (isCode(relatedRecordType) && isUuid(relatedRecordId)),
    operation,
    'relatedRecordType and relatedRecordId',
    'both given (a code and a uuid) or both absent',
  );
  const sourceEventId = input.sourceEventId ?? null;
  assertThat(
    sourceEventId === null || isUuid(sourceEventId),
    operation,
    'sourceEventId',
    'a lowercase uuid or null',
  );
  const messageClass = input.messageClass ?? 'TRANSACTIONAL';
  assertThat(isMessageClass(messageClass), operation, 'messageClass', 'a message class');
  return [
    id,
    input.recipientUserId,
    input.notificationType,
    input.channel,
    input.templateVersionId,
    relatedRecordType,
    relatedRecordId,
    sourceEventId,
    messageClass,
  ];
}

export function createNotificationRepository(): NotificationRepository {
  return Object.freeze<NotificationRepository>({
    async createNotification(tx: Transaction, input) {
      const operation = 'createNotification';
      assertTransaction(tx, operation);
      const row = await insertOne<NotificationRow>(
        tx,
        operation,
        INSERT_SQL,
        notificationParams(input, operation),
      );
      return toNotification(row);
    },

    async createNotificationForEvent(tx: Transaction, input) {
      const operation = 'createNotificationForEvent';
      assertTransaction(tx, operation);
      const params = notificationParams(input, operation);
      assertThat(isUuid(input.sourceEventId), operation, 'sourceEventId', 'a lowercase uuid');
      // a replayed event meets the source-event key: nothing is inserted and the transaction stays
      // usable (no unique violation aborts it), and the notice already created is returned
      const inserted = (await write<NotificationRow>(tx, INSERT_FOR_EVENT_SQL, params)).rows[0];
      if (inserted !== undefined) {
        return Object.freeze({ created: true, notification: toNotification(inserted) });
      }
      const existing = (
        await tx.query<NotificationRow>(SELECT_BY_EVENT_SQL, [
          input.sourceEventId,
          input.recipientUserId,
          input.notificationType,
          input.channel,
        ])
      ).rows[0];
      if (existing === undefined) throw new Error(`${operation}: the existing row cannot be read`);
      return Object.freeze({ created: false, notification: toNotification(existing) });
    },

    async loadNotification(tx: Transaction, id) {
      assertTransaction(tx, 'loadNotification');
      assertThat(isUuid(id), 'loadNotification', 'id', 'a lowercase uuid');
      const row = (await tx.query<NotificationRow>(SELECT_SQL, [id])).rows[0];
      return row === undefined ? undefined : toNotification(row);
    },

    async saveNotification(tx: Transaction, change) {
      const operation = 'saveNotification';
      assertTransaction(tx, operation);
      assertThat(isRecord(change), operation, 'change', 'an object');
      // FIX-ENG-003 D-2 (AC-3): only a change a state-machine operation returned is saved
      assertThat(
        isMintedChange(change),
        operation,
        'change',
        'a change a state-machine operation returned',
      );
      assertThat(isUuid(change.id), operation, 'id', 'a lowercase uuid');
      assertThat(isNotificationState(change.state), operation, 'state', 'a notification state');
      assertThat(isVersionNumber(change.version), operation, 'version', 'a positive integer');
      const finalReason = (change as { readonly finalReason?: unknown }).finalReason ?? null;
      assertThat(
        finalReason === null || (FINAL_REASONS as readonly unknown[]).includes(finalReason),
        operation,
        'finalReason',
        'a final reason or absent',
      );
      await saveVersioned(tx, {
        id: change.id,
        updateSql: SAVE_SQL,
        updateParams: [change.id, change.state, change.version, finalReason as string | null],
        currentVersionSql: SELECT_VERSION_SQL,
        notFound: ENGAGEMENT_NOTIFICATION_NOT_FOUND,
      });
      const row = (await tx.query<NotificationRow>(SELECT_SQL, [change.id])).rows[0];
      if (row === undefined) throw new Error(`${operation}: the saved row cannot be read`);
      return toNotification(row);
    },

    async appendDeliveryAttempt(tx: Transaction, notificationId, expectedVersion, input) {
      const operation = 'appendDeliveryAttempt';
      assertTransaction(tx, operation);
      assertThat(isUuid(notificationId), operation, 'notificationId', 'a lowercase uuid');
      assertThat(isVersionNumber(expectedVersion), operation, 'expectedVersion', 'a version');
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isDate(input.attemptedAt), operation, 'attemptedAt', 'a valid Date');
      const notificationVersion = await bumpRoot(
        tx,
        'notifications',
        notificationId,
        expectedVersion,
        ENGAGEMENT_NOTIFICATION_NOT_FOUND,
      );
      const row = await insertOne<AttemptRow>(tx, operation, APPEND_ATTEMPT_SQL, [
        id,
        notificationId,
        input.attemptedAt,
      ]);
      return Object.freeze({ deliveryAttempt: toAttempt(row), notificationVersion });
    },

    async recordDeliveryOutcome(tx: Transaction, notificationId, expectedVersion, input) {
      const operation = 'recordDeliveryOutcome';
      assertTransaction(tx, operation);
      assertThat(isUuid(notificationId), operation, 'notificationId', 'a lowercase uuid');
      assertThat(isVersionNumber(expectedVersion), operation, 'expectedVersion', 'a version');
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isUuid(input.deliveryAttemptId), operation, 'deliveryAttemptId', 'a uuid');
      assertThat(isCode(input.outcomeCode), operation, 'outcomeCode', 'an upper-case code');
      assertThat(isDate(input.outcomeRecordedAt), operation, 'outcomeRecordedAt', 'a valid Date');
      const providerReference = input.providerReference ?? null;
      assertThat(
        providerReference === null || isProviderReference(providerReference),
        operation,
        'providerReference',
        'an opaque token of 1 to 256 characters or null',
      );
      // the attempt must be one of this notification's before the version is touched (review m7)
      const owned = (await tx.query(ATTEMPT_OF_SQL, [input.deliveryAttemptId, notificationId]))
        .rows[0];
      if (owned === undefined) throw new AppError(ENGAGEMENT_DELIVERY_ATTEMPT_NOT_FOUND);
      const notificationVersion = await bumpRoot(
        tx,
        'notifications',
        notificationId,
        expectedVersion,
        ENGAGEMENT_NOTIFICATION_NOT_FOUND,
      );
      const row = (
        await write<AttemptRow>(tx, OUTCOME_SQL, [
          input.deliveryAttemptId,
          notificationId,
          input.outcomeCode,
          input.outcomeRecordedAt,
          providerReference,
        ])
      ).rows[0];
      if (row === undefined) throw new Error(`${operation}: the checked attempt cannot be updated`);
      return Object.freeze({ deliveryAttempt: toAttempt(row), notificationVersion });
    },

    async recordProviderReference(tx: Transaction, notificationId, expectedVersion, input) {
      const operation = 'recordProviderReference';
      assertTransaction(tx, operation);
      assertThat(isUuid(notificationId), operation, 'notificationId', 'a lowercase uuid');
      assertThat(isVersionNumber(expectedVersion), operation, 'expectedVersion', 'a version');
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isUuid(input.deliveryAttemptId), operation, 'deliveryAttemptId', 'a uuid');
      assertThat(
        isProviderReference(input.providerReference),
        operation,
        'providerReference',
        'an opaque token of 1 to 256 characters',
      );
      const owned = (await tx.query(ATTEMPT_OF_SQL, [input.deliveryAttemptId, notificationId]))
        .rows[0];
      if (owned === undefined) throw new AppError(ENGAGEMENT_DELIVERY_ATTEMPT_NOT_FOUND);
      const notificationVersion = await bumpRoot(
        tx,
        'notifications',
        notificationId,
        expectedVersion,
        ENGAGEMENT_NOTIFICATION_NOT_FOUND,
      );
      const row = (
        await write<AttemptRow>(tx, REFERENCE_SQL, [
          input.deliveryAttemptId,
          notificationId,
          input.providerReference,
        ])
      ).rows[0];
      if (row === undefined) {
        // a reference or an outcome is already written: results are written once
        throw new AppError(ENGAGEMENT_WRITE_CONFLICT);
      }
      return Object.freeze({ deliveryAttempt: toAttempt(row), notificationVersion });
    },

    async findEmailAttemptsByProviderReference(tx: Transaction, providerReference) {
      const operation = 'findEmailAttemptsByProviderReference';
      assertTransaction(tx, operation);
      assertThat(
        isProviderReference(providerReference),
        operation,
        'providerReference',
        'an opaque token of 1 to 256 characters',
      );
      const { rows } = await tx.query<NotificationRow & Record<string, unknown>>(
        `SELECT ${NOTIFICATION_COLUMNS_OF_N}, ${ATTEMPT_COLUMNS_OF_A.replace(/a\.(\w+)/g, 'a.$1 AS attempt_$1')}
         FROM engagement.delivery_attempts a JOIN engagement.notifications n ON n.id = a.notification_id
         WHERE a.provider_reference = $1 AND n.channel = 'EMAIL'
         ORDER BY a.created_at, a.id`,
        [providerReference],
      );
      return Object.freeze(rows.map(splitJoinedRow));
    },

    async listDeliveryAttempts(tx: Transaction, notificationId) {
      assertTransaction(tx, 'listDeliveryAttempts');
      assertThat(
        isUuid(notificationId),
        'listDeliveryAttempts',
        'notificationId',
        'a lowercase uuid',
      );
      const { rows } = await tx.query<AttemptRow>(
        `SELECT ${ATTEMPT_COLUMNS} FROM engagement.delivery_attempts
         WHERE notification_id = $1 ORDER BY attempt_number`,
        [notificationId],
      );
      return Object.freeze(rows.map(toAttempt));
    },

    async listInbox(tx: Transaction, page) {
      const operation = 'listInbox';
      assertTransaction(tx, operation);
      assertThat(isRecord(page), operation, 'page', 'an object');
      assertThat(isUuid(page.recipientUserId), operation, 'recipientUserId', 'a lowercase uuid');
      assertThat(
        Number.isSafeInteger(page.limit) && page.limit >= 1 && page.limit <= 100,
        operation,
        'limit',
        'an integer from 1 to 100',
      );
      assertThat(
        page.after === undefined || isUuid(page.after),
        operation,
        'after',
        'a lowercase uuid or absent',
      );
      if (page.after !== undefined) {
        const cursor = (
          await tx.query(INBOX_CURSOR_SQL, [page.recipientUserId, INBOX_STATE, page.after])
        ).rows[0];
        if (cursor === undefined) return undefined;
      }
      const { rows } =
        page.after === undefined
          ? await tx.query<InboxRow>(INBOX_SQL, [page.recipientUserId, INBOX_STATE, page.limit])
          : await tx.query<InboxRow>(INBOX_AFTER_SQL, [
              page.recipientUserId,
              INBOX_STATE,
              page.limit,
              page.after,
            ]);
      return Object.freeze(
        rows.map((row) =>
          Object.freeze({
            notification: toNotification(row),
            subjectText: row.subject_text,
            bodyText: row.body_text,
          }),
        ),
      );
    },

    async countUnread(tx: Transaction, recipientUserId) {
      assertTransaction(tx, 'countUnread');
      assertThat(isUuid(recipientUserId), 'countUnread', 'recipientUserId', 'a lowercase uuid');
      const row = (await tx.query<{ unread: number }>(UNREAD_SQL, [recipientUserId, INBOX_STATE]))
        .rows[0];
      return row?.unread ?? 0;
    },

    async markNotificationRead(tx: Transaction, id, expectedVersion, readAt) {
      const operation = 'markNotificationRead';
      assertTransaction(tx, operation);
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isVersionNumber(expectedVersion), operation, 'expectedVersion', 'a version');
      assertThat(isDate(readAt), operation, 'readAt', 'a valid Date');
      await saveVersioned(tx, {
        id,
        updateSql: MARK_READ_SQL,
        updateParams: [id, expectedVersion, readAt],
        currentVersionSql: SELECT_VERSION_SQL,
        notFound: ENGAGEMENT_NOTIFICATION_NOT_FOUND,
      });
      const row = (await tx.query<NotificationRow>(SELECT_SQL, [id])).rows[0];
      if (row === undefined) throw new Error(`${operation}: the saved row cannot be read`);
      return toNotification(row);
    },

    async markNotificationWithheld(tx: Transaction, id, expectedVersion, input) {
      const operation = 'markNotificationWithheld';
      assertTransaction(tx, operation);
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isVersionNumber(expectedVersion), operation, 'expectedVersion', 'a version');
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isCode(input.reason), operation, 'reason', 'an upper-case code');
      assertThat(isDate(input.withheldAt), operation, 'withheldAt', 'a valid Date');
      await saveVersioned(tx, {
        id,
        updateSql: MARK_WITHHELD_SQL,
        updateParams: [id, expectedVersion, input.withheldAt, input.reason],
        currentVersionSql: SELECT_VERSION_SQL,
        notFound: ENGAGEMENT_NOTIFICATION_NOT_FOUND,
      });
      const row = (await tx.query<NotificationRow>(SELECT_SQL, [id])).rows[0];
      if (row === undefined) throw new Error(`${operation}: the saved row cannot be read`);
      return toNotification(row);
    },

    async listNotificationsInState(tx: Transaction, state, limit) {
      const operation = 'listNotificationsInState';
      assertTransaction(tx, operation);
      assertThat(isNotificationState(state), operation, 'state', 'a notification state');
      assertThat(
        Number.isSafeInteger(limit) && limit >= 1 && limit <= 500,
        operation,
        'limit',
        'an integer from 1 to 500',
      );
      const { rows } = await tx.query<NotificationRow>(IN_STATE_SQL, [state, limit]);
      return Object.freeze(rows.map(toNotification));
    },

    async findWaitingNotices(tx: Transaction, match) {
      const operation = 'findWaitingNotices';
      assertTransaction(tx, operation);
      assertThat(isNotificationState(match.state), operation, 'state', 'a notification state');
      assertThat(isDeliveryChannel(match.channel), operation, 'channel', 'a delivery channel');
      assertThat(isUuid(match.recipientUserId), operation, 'recipientUserId', 'a lowercase uuid');
      assertThat(isCode(match.notificationType), operation, 'notificationType', 'a type code');
      assertThat(isUuid(match.relatedRecordId), operation, 'relatedRecordId', 'a lowercase uuid');
      const { rows } = await tx.query<NotificationRow>(WAITING_SQL, [
        match.recipientUserId,
        match.notificationType,
        match.relatedRecordId,
        match.channel,
        match.state,
      ]);
      return Object.freeze(rows.map(toNotification));
    },

    async markStaleFlagged(tx: Transaction, id, state, flaggedAt) {
      const operation = 'markStaleFlagged';
      assertTransaction(tx, operation);
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isNotificationState(state), operation, 'state', 'a notification state');
      assertThat(isDate(flaggedAt), operation, 'flaggedAt', 'a valid Date');
      const { rows } = await write(tx, MARK_STALE_SQL, [id, state, flaggedAt]);
      return rows.length === 1;
    },

    async listStaleOpenAttempts(tx: Transaction, state, before, limit) {
      const operation = 'listStaleOpenAttempts';
      assertTransaction(tx, operation);
      assertThat(isNotificationState(state), operation, 'state', 'a notification state');
      assertThat(isDate(before), operation, 'before', 'a valid Date');
      assertThat(
        Number.isSafeInteger(limit) && limit >= 1 && limit <= 500,
        operation,
        'limit',
        'an integer from 1 to 500',
      );
      const { rows } = await tx.query<NotificationRow & Record<string, unknown>>(STALE_SQL, [
        state,
        before,
        limit,
      ]);
      return Object.freeze(rows.map(splitJoinedRow));
    },

    async readNotificationHealth(tx: Transaction) {
      assertTransaction(tx, 'readNotificationHealth');
      const { rows } = await tx.query<HealthRow>(HEALTH_SQL, [
        HEALTH_FINAL,
        HEALTH_AWAITING,
        RESOLVED_OUTCOMES,
        HEALTH_PROMOTIONAL,
        HEALTH_REFUSED,
      ]);
      return Object.freeze(rows.map(toHealthRow));
    },
  });
}

/** A notification row joined with one attempt's `attempt_*` columns. */
function splitJoinedRow(row: NotificationRow & Record<string, unknown>) {
  return Object.freeze({
    notification: toNotification(row),
    attempt: toAttempt({
      id: row.attempt_id,
      notification_id: row.attempt_notification_id,
      attempt_number: row.attempt_attempt_number,
      attempted_at: row.attempt_attempted_at,
      provider_reference: row.attempt_provider_reference,
      outcome_code: row.attempt_outcome_code,
      outcome_recorded_at: row.attempt_outcome_recorded_at,
      created_at: row.attempt_created_at,
    } as AttemptRow),
  });
}

export const notificationRepository: NotificationRepository = createNotificationRepository();
