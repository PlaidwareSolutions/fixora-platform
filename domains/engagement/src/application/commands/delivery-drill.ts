import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import {
  ENGAGEMENT_DELIVERY_DRILL_NOT_READY,
  ENGAGEMENT_DELIVERY_DRILL_OFF,
  ENGAGEMENT_DELIVERY_DRILL_REFUSED,
} from '../../domain/errors/engagement-application-errors.js';
import { NOTIFICATION_MACHINE, sourceOf } from '../../domain/state-machines/transitions.js';
import { catalogueEntry } from '../../domain/value-objects/catalogue.js';
import { isCode, isUuid } from '../../domain/value-objects/checks.js';
import { deliveryDrillAllowedIn } from '../../domain/value-objects/delivery-drill.js';
import { derivedOperationId } from '../../domain/value-objects/operation-ids.js';
import { actorIdOf } from './consumers.js';
import { recordDeliveryStatusCommand, sendMessageCommand } from './notification-commands.js';
import {
  type CommandResult,
  type EngagementRuntime,
  auditChange,
  observed,
  requestInvalid,
  userActor,
} from './runtime.js';

/**
 * `FailNotificationForDrill` (FIX-VS-010 plan section 12): a named administrator makes ONE waiting
 * in-app notice of ONE made-up customer fail, so a test environment can show what happens after a
 * delivery failure. Off unless the deployable was given its setting, and it asks the environment
 * again on every call.
 *
 * It adds no state and edits no table: in the caller's one transaction it runs `SendMessage`, as the
 * worker would, and then `RecordDeliveryStatus` with a permanent failure as the channel's answer. No
 * provider is called; an in-app notice has none, and an email is never touched. Everything after
 * that is the product as deployed.
 */
export const DELIVERY_DRILL_ACTOR = 'engagement.delivery-drill';
export const DELIVERY_DRILL_ACTION = 'engagement.notification.delivery-drill';

/** Why a drill was refused (`details.reason`): closed codes, never a person or a notice. */
export const DELIVERY_DRILL_REFUSALS = Object.freeze([
  'RECIPIENT_NOT_NAMED',
  'ACTOR_IS_RECIPIENT',
  'PROMOTIONAL',
  'MORE_THAN_ONE',
  'WITHHELD',
] as const);
type DrillRefusal = (typeof DELIVERY_DRILL_REFUSALS)[number];

const refused = (reason: DrillRefusal): AppError =>
  new AppError(ENGAGEMENT_DELIVERY_DRILL_REFUSED, { details: { reason } });

export interface DeliveryDrillInput {
  /** The authenticated staff user (`request.actor`). */
  readonly actor: unknown;
  readonly recipientUserId: unknown;
  readonly notificationType: unknown;
  readonly relatedRecordId: unknown;
  /** Which run this is, as a code: never free text, so no personal detail reaches the audit row. */
  readonly reasonCode: unknown;
}

export interface DeliveryDrillData {
  readonly notification_id: string;
  readonly notification_type: string;
  readonly state: string;
  readonly version: number;
}

export function failNotificationForDrillCommand(
  runtime: EngagementRuntime,
  tx: Transaction,
  input: DeliveryDrillInput,
): Promise<CommandResult<DeliveryDrillData>> {
  const name = 'FailNotificationForDrill';
  const actor = userActor(input.actor, name);
  return observed(runtime, name, { type: 'Notification', id: undefined }, async () => {
    const drill = runtime.deliveryDrill;
    // the environment again, whatever the composition handed over
    if (drill === undefined || !deliveryDrillAllowedIn(drill.environment)) {
      throw new AppError(ENGAGEMENT_DELIVERY_DRILL_OFF);
    }
    const entry = catalogueEntry(input.notificationType);
    const invalid: string[] = [];
    if (!isUuid(input.recipientUserId)) invalid.push('recipient_user_id');
    if (entry === undefined) invalid.push('notification_type');
    if (!isUuid(input.relatedRecordId)) invalid.push('related_record_id');
    if (!isCode(input.reasonCode)) invalid.push('reason_code');
    if (invalid.length > 0 || entry === undefined) throw requestInvalid(invalid);
    if (input.recipientUserId !== drill.recipientUserId) throw refused('RECIPIENT_NOT_NAMED');
    // nobody makes a notice of their own fail: the customer of a drill is somebody else
    if (actor.userId === drill.recipientUserId) throw refused('ACTOR_IS_RECIPIENT');
    if (entry.messageClass === 'PROMOTIONAL') throw refused('PROMOTIONAL');

    const waiting = await runtime.notifications.findWaitingNotices(tx, {
      state: sourceOf(NOTIFICATION_MACHINE, 'dispatchNotification'),
      channel: 'IN_APP',
      recipientUserId: drill.recipientUserId,
      notificationType: entry.notificationType,
      relatedRecordId: input.relatedRecordId as string,
    });
    const notice = waiting[0];
    if (notice === undefined) throw new AppError(ENGAGEMENT_DELIVERY_DRILL_NOT_READY);
    if (waiting.length > 1) throw refused('MORE_THAN_ONE');

    const channel = { type: 'system' as const, id: actorIdOf(runtime, DELIVERY_DRILL_ACTOR) };
    // the version read above: if the worker sent the notice in between, nothing is changed
    const sent = await sendMessageCommand(runtime, tx, {
      actor: channel,
      operationId: derivedOperationId(`${DELIVERY_DRILL_ACTOR}:send`, notice.id),
      notificationId: notice.id,
      expectedVersion: notice.version,
    });
    // a notice the recheck withholds was never sent: the caller's transaction rolls the mark back
    if (sent.outcome !== 'changed' || sent.data.delivery_attempt_id === undefined) {
      throw refused('WITHHELD');
    }
    const failed = await recordDeliveryStatusCommand(runtime, tx, {
      actor: channel,
      operationId: derivedOperationId(`${DELIVERY_DRILL_ACTOR}:fail`, notice.id),
      notificationId: notice.id,
      deliveryAttemptId: sent.data.delivery_attempt_id,
      outcome: 'FAILED_PERMANENT',
    });
    const after = failed.data.notification;
    // the third row of this transaction names the person who did it and why
    await auditChange(runtime, tx, {
      actor,
      action: DELIVERY_DRILL_ACTION,
      resource: { type: 'notification', id: notice.id },
      before: { state: notice.state, version: notice.version },
      after: {
        state: after.state,
        version: after.version,
        notification_type: notice.notificationType,
        reason_code: input.reasonCode as string,
      },
    });
    return Object.freeze({
      outcome: 'changed' as const,
      aggregateId: notice.id,
      data: Object.freeze({
        notification_id: notice.id,
        notification_type: notice.notificationType,
        state: after.state,
        version: after.version,
      }),
    });
  });
}
