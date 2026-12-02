import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import {
  type SuppressionDto,
  type TemplateVersionDto,
  toSuppressionDto,
  toTemplateVersionDto,
} from '../../domain/aggregates/dto.js';
import { ENGAGEMENT_IDEMPOTENCY_MISMATCH } from '../../domain/errors/engagement-application-errors.js';
import { catalogueEntry, catalogueTemplate } from '../../domain/value-objects/catalogue.js';
import { isCode, isLine, isText, isUuid } from '../../domain/value-objects/checks.js';
import { isDeliveryChannel } from '../../domain/value-objects/vocabulary.js';
import {
  type CommandResult,
  type EngagementRuntime,
  auditChange,
  creationRecord,
  handOver,
  claimOperation,
  observed,
  readId,
  requestInvalid,
  requireExpectedVersion,
  userActor,
} from './runtime.js';

/**
 * The platform-administrator commands of FIX-ENG-002 (plan section 3, D-10): `CreateTemplateVersion`
 * and `CreateSuppression`. Both are staff power actions on their routes; both are audited without
 * the wording or the person (D-13).
 */

// CreateTemplateVersion ---------------------------------------------------------------------------

export interface TemplateVersionInput {
  /** The authenticated staff user (`request.actor`). */
  readonly actor: unknown;
  readonly operationId: unknown;
  readonly templateKey: unknown;
  readonly channel: unknown;
  readonly subject?: unknown;
  readonly body: unknown;
  /**
   * The template's `version` (FIX-API-004): required once the template exists (review m3), absent
   * only for the first version of a template.
   */
  readonly expectedVersion?: number;
}

export function createTemplateVersionCommand(
  runtime: EngagementRuntime,
  tx: Transaction,
  input: TemplateVersionInput,
): Promise<CommandResult<TemplateVersionDto>> {
  const name = 'CreateTemplateVersion';
  const actor = userActor(input.actor, name);
  return observed(runtime, name, { type: 'MessageTemplate', id: undefined }, async () => {
    const invalid: string[] = [];
    // D-3: only a catalogue template key on a channel its entry names (OD-W7-18 option A)
    if (catalogueEntry(input.templateKey) === undefined) invalid.push('template_key');
    else if (
      !isDeliveryChannel(input.channel) ||
      !catalogueTemplate(input.templateKey, input.channel)
    )
      invalid.push('channel');
    const subject = input.subject ?? null;
    if (subject !== null && !isLine(subject)) invalid.push('subject');
    if (!isText(input.body)) invalid.push('body');
    if (invalid.length > 0 || !isDeliveryChannel(input.channel)) throw requestInvalid(invalid);
    const templateKey = input.templateKey as string;
    const channel = input.channel;
    const existing = await runtime.templates.findTemplate(tx, templateKey, channel);
    // review m3: once the template exists, a new version names the version the author read
    if (existing !== undefined && input.expectedVersion === undefined) {
      throw requestInvalid(['expected_version']);
    }
    // FIX-ENG-007 D-2: the template's class is its catalogue entry's
    const messageClass = catalogueEntry(templateKey)?.messageClass ?? 'TRANSACTIONAL';
    const template =
      existing ??
      (await runtime.templates.createTemplate(tx, { templateKey, channel, messageClass }));
    const aggregate = { type: 'MessageTemplate' as const, id: template.id };
    if (!(await claimOperation(runtime, tx, aggregate, input.operationId, name))) {
      const versions = await runtime.templates.listTemplateVersions(tx, template.id);
      const latest = versions[versions.length - 1];
      if (latest === undefined) throw new AppError(ENGAGEMENT_IDEMPOTENCY_MISMATCH);
      return Object.freeze({
        outcome: 'unchanged' as const,
        aggregateId: template.id,
        data: toTemplateVersionDto(template, latest, template.version),
      });
    }
    requireExpectedVersion(template.version, input.expectedVersion);
    const { templateVersion, messageTemplateVersion } =
      await runtime.templates.appendTemplateVersion(tx, template.id, template.version, {
        subjectText: subject as string | null,
        bodyText: input.body as string,
      });
    await auditChange(runtime, tx, {
      actor,
      action: 'engagement.message-template.version-created',
      resource: { type: 'message_template', id: template.id },
      before: { version: template.version },
      after: {
        version: messageTemplateVersion,
        version_number: templateVersion.versionNumber,
        template_key: template.templateKey,
        channel: template.channel,
      },
    });
    return Object.freeze({
      outcome: 'created' as const,
      aggregateId: template.id,
      data: toTemplateVersionDto(template, templateVersion, messageTemplateVersion),
    });
  });
}

// CreateSuppression -------------------------------------------------------------------------------

export interface SuppressionInput {
  readonly actor: unknown;
  /** The suppression's id: a fresh one per handler run (D-12). */
  readonly operationId: unknown;
  readonly userId: unknown;
  readonly channel: unknown;
  /** An opaque upper-case code; no list is seeded (FIX-ENG-001 D-10). */
  readonly reasonCode: unknown;
}

/**
 * Appends a suppression of the person's channel, effective now. No lift exists (OD-ENG-001-03), so a
 * suppression stays in force; the person's id is a bare reference and is never audited (D-13).
 */
export function createSuppressionCommand(
  runtime: EngagementRuntime,
  tx: Transaction,
  input: SuppressionInput,
): Promise<CommandResult<SuppressionDto>> {
  const name = 'CreateSuppression';
  const actor = userActor(input.actor, name);
  const id = readId(input.operationId, 'operation_id');
  return observed(runtime, name, { type: 'Suppression', id }, async () => {
    const invalid: string[] = [];
    if (!isUuid(input.userId)) invalid.push('user_id');
    if (!isDeliveryChannel(input.channel)) invalid.push('channel');
    if (!isCode(input.reasonCode)) invalid.push('reason_code');
    if (invalid.length > 0 || !isDeliveryChannel(input.channel)) throw requestInvalid(invalid);
    const userId = input.userId as string;
    if (!(await claimOperation(runtime, tx, { type: 'Suppression', id }, id, name))) {
      const earlier = (await runtime.suppressions.listSuppressions(tx, userId)).find(
        (s) => s.id === id,
      );
      if (earlier === undefined) throw new AppError(ENGAGEMENT_IDEMPOTENCY_MISMATCH);
      return Object.freeze({
        outcome: 'unchanged' as const,
        aggregateId: id,
        data: toSuppressionDto(earlier),
      });
    }
    const suppression = await runtime.suppressions.createSuppression(tx, {
      id,
      userId,
      channel: input.channel,
      reasonCode: input.reasonCode as string,
      effectiveAt: runtime.clock(),
    });
    // FIX-ENG-004 D-2: SUPPRESSION_CREATED in this transaction
    await handOver(
      runtime,
      tx,
      name,
      [creationRecord('Suppression', 'createSuppression', id)],
      actor,
    );
    await auditChange(runtime, tx, {
      actor,
      action: 'engagement.suppression.created',
      resource: { type: 'suppression', id },
      before: null,
      after: { channel: suppression.channel, reason_code: suppression.reasonCode },
    });
    return Object.freeze({
      outcome: 'created' as const,
      aggregateId: id,
      data: toSuppressionDto(suppression),
    });
  });
}
