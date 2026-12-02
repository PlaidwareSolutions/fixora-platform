import { randomUUID } from 'node:crypto';

import type { QueryRow, Transaction } from '@fixora/platform-database';

import type {
  MessageTemplate,
  TemplateRepository,
  TemplateVersion,
} from '../../domain/aggregates/model.js';
import { ENGAGEMENT_MESSAGE_TEMPLATE_NOT_FOUND } from '../../domain/errors/engagement-errors.js';
import {
  assertThat,
  isCode,
  isLine,
  isRecord,
  isText,
  isUuid,
  isVersionNumber,
} from '../../domain/value-objects/checks.js';
import {
  type DeliveryChannel,
  type MessageClass,
  isDeliveryChannel,
  isMessageClass,
} from '../../domain/value-objects/vocabulary.js';
import { assertTransaction, bumpRoot, insertOne } from './sql.js';

/**
 * The MessageTemplate repository (FIX-ENG-001 decisions D-1, D-5, D-16; invariant 4). A template is
 * one key on one channel; its versions are append only and numbered in the insert as the next
 * number, under the template's compare-and-set: a stale version is `VERSION_CONFLICT` and writes
 * nothing, and an unknown template is `ENGAGEMENT_MESSAGE_TEMPLATE_NOT_FOUND`. A version copies the
 * template's channel, which the database holds equal, so a notification can name only a version of
 * its own channel. Which wording may reach real people is counsel's (OD-W7-13), not this layer's.
 */

const TEMPLATE_COLUMNS =
  'id, template_key, channel, message_class, version, created_at, updated_at';
const VERSION_COLUMNS =
  'id, message_template_id, channel, version_number, subject_text, body_text, created_at';

interface TemplateRow extends QueryRow {
  readonly id: string;
  readonly template_key: string;
  readonly channel: DeliveryChannel;
  readonly message_class: MessageClass;
  readonly version: number;
  readonly created_at: Date;
  readonly updated_at: Date;
}

interface TemplateVersionRow extends QueryRow {
  readonly id: string;
  readonly message_template_id: string;
  readonly channel: DeliveryChannel;
  readonly version_number: number;
  readonly subject_text: string | null;
  readonly body_text: string;
  readonly created_at: Date;
}

const toTemplate = (row: TemplateRow): MessageTemplate =>
  Object.freeze({
    id: row.id,
    templateKey: row.template_key,
    channel: row.channel,
    messageClass: row.message_class,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });

const toTemplateVersion = (row: TemplateVersionRow): TemplateVersion =>
  Object.freeze({
    id: row.id,
    messageTemplateId: row.message_template_id,
    channel: row.channel,
    versionNumber: row.version_number,
    subjectText: row.subject_text,
    bodyText: row.body_text,
    createdAt: row.created_at,
  });

// the next number and the template's channel, read in the insert itself after the bump
const APPEND_VERSION_SQL = `INSERT INTO engagement.template_versions
    (id, message_template_id, channel, version_number, subject_text, body_text)
  SELECT $1, t.id, t.channel,
    (SELECT coalesce(max(v.version_number), 0) + 1 FROM engagement.template_versions v
     WHERE v.message_template_id = t.id),
    $3, $4
  FROM engagement.message_templates t WHERE t.id = $2
  RETURNING ${VERSION_COLUMNS}`;

export function createTemplateRepository(): TemplateRepository {
  return Object.freeze<TemplateRepository>({
    async createTemplate(tx: Transaction, input) {
      const operation = 'createTemplate';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isCode(input.templateKey), operation, 'templateKey', 'an upper-case code');
      assertThat(isDeliveryChannel(input.channel), operation, 'channel', 'IN_APP or EMAIL');
      // FIX-ENG-007 D-2: written once with the template
      const messageClass = input.messageClass ?? 'TRANSACTIONAL';
      assertThat(isMessageClass(messageClass), operation, 'messageClass', 'a message class');
      const row = await insertOne<TemplateRow>(
        tx,
        operation,
        `INSERT INTO engagement.message_templates (id, template_key, channel, message_class)
         VALUES ($1, $2, $3, $4) RETURNING ${TEMPLATE_COLUMNS}`,
        [id, input.templateKey, input.channel, messageClass],
      );
      return toTemplate(row);
    },

    async loadTemplate(tx: Transaction, id) {
      assertTransaction(tx, 'loadTemplate');
      assertThat(isUuid(id), 'loadTemplate', 'id', 'a lowercase uuid');
      const row = (
        await tx.query<TemplateRow>(
          `SELECT ${TEMPLATE_COLUMNS} FROM engagement.message_templates WHERE id = $1`,
          [id],
        )
      ).rows[0];
      return row === undefined ? undefined : toTemplate(row);
    },

    async findTemplate(tx: Transaction, templateKey, channel) {
      assertTransaction(tx, 'findTemplate');
      assertThat(isCode(templateKey), 'findTemplate', 'templateKey', 'an upper-case code');
      assertThat(isDeliveryChannel(channel), 'findTemplate', 'channel', 'IN_APP or EMAIL');
      const row = (
        await tx.query<TemplateRow>(
          `SELECT ${TEMPLATE_COLUMNS} FROM engagement.message_templates
           WHERE template_key = $1 AND channel = $2`,
          [templateKey, channel],
        )
      ).rows[0];
      return row === undefined ? undefined : toTemplate(row);
    },

    async appendTemplateVersion(tx: Transaction, messageTemplateId, expectedVersion, input) {
      const operation = 'appendTemplateVersion';
      assertTransaction(tx, operation);
      assertThat(isUuid(messageTemplateId), operation, 'messageTemplateId', 'a lowercase uuid');
      assertThat(isVersionNumber(expectedVersion), operation, 'expectedVersion', 'a version');
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      const subjectText = input.subjectText ?? null;
      assertThat(
        subjectText === null || isLine(subjectText),
        operation,
        'subjectText',
        'one line of 1 to 200 characters',
      );
      assertThat(isText(input.bodyText), operation, 'bodyText', 'text of 1 to 4000 characters');
      const messageTemplateVersion = await bumpRoot(
        tx,
        'message_templates',
        messageTemplateId,
        expectedVersion,
        ENGAGEMENT_MESSAGE_TEMPLATE_NOT_FOUND,
      );
      const row = await insertOne<TemplateVersionRow>(tx, operation, APPEND_VERSION_SQL, [
        id,
        messageTemplateId,
        subjectText,
        input.bodyText,
      ]);
      return Object.freeze({ templateVersion: toTemplateVersion(row), messageTemplateVersion });
    },

    async loadTemplateVersion(tx: Transaction, id) {
      assertTransaction(tx, 'loadTemplateVersion');
      assertThat(isUuid(id), 'loadTemplateVersion', 'id', 'a lowercase uuid');
      const row = (
        await tx.query<TemplateVersionRow>(
          `SELECT ${VERSION_COLUMNS} FROM engagement.template_versions WHERE id = $1`,
          [id],
        )
      ).rows[0];
      return row === undefined ? undefined : toTemplateVersion(row);
    },

    async listTemplateVersions(tx: Transaction, messageTemplateId) {
      assertTransaction(tx, 'listTemplateVersions');
      assertThat(
        isUuid(messageTemplateId),
        'listTemplateVersions',
        'messageTemplateId',
        'a lowercase uuid',
      );
      const { rows } = await tx.query<TemplateVersionRow>(
        `SELECT ${VERSION_COLUMNS} FROM engagement.template_versions
         WHERE message_template_id = $1 ORDER BY version_number`,
        [messageTemplateId],
      );
      return Object.freeze(rows.map(toTemplateVersion));
    },
  });
}

export const templateRepository: TemplateRepository = createTemplateRepository();
