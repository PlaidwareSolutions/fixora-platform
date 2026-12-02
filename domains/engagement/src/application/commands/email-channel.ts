import type { Transaction } from '@fixora/platform-database';
import { AppError, isAppError } from '@fixora/platform-errors';

import type { DeliveryAttempt, Notification } from '../../domain/aggregates/model.js';
import { ENGAGEMENT_DELIVERY_FACT_UNMATCHED } from '../../domain/errors/engagement-application-errors.js';
import { isProviderReference } from '../../domain/value-objects/checks.js';
import {
  type EmailChannelReason,
  SPEND_GUARD_REASONS,
} from '../../domain/value-objects/email-channel-reasons.js';
import { engagementLogContext } from '../../domain/value-objects/log-context.js';
import { derivedOperationId } from '../../domain/value-objects/operation-ids.js';
import { unsubscribeFooterFor } from '../../domain/value-objects/promotional-switch.js';
import { unsubscribeLinkOf } from './unsubscribe.js';
import {
  type NotificationCommandData,
  recordDeliveryStatusCommand,
} from './notification-commands.js';
import {
  type CommandResult,
  type EngagementRuntime,
  auditChange,
  creationRecord,
  handOver,
  systemActor,
} from './runtime.js';

/**
 * The email channel of Engagement (FIX-ENG-006 plan D-5, D-6, D-8, D-9, D-10, D-11).
 *
 * **The hand-off** runs after `SendMessage` committed an `EMAIL` attempt (while OD-W7-10 is open no
 * command ever does: every `EMAIL` send is withheld `QUIET_HOURS_UNCONFIGURED` first). In order:
 * the channel must be composed; the address is read through the `DeliveryAddress` port at that
 * moment (VERIFIED only, never kept); the spend guard claims the send under the owner's limits; the
 * provider is called once with the idempotency key derived from the attempt. What the answer
 * records is plan section 3; a timeout or an unreadable answer records NO outcome (the attempt stays
 * open; section 17: ambiguity is never success). Nothing of the address, subject or body is put in
 * a log line, an audit row, an event, an error or a metric.
 *
 * **The delivery fact** (`ProcessProviderDeliveryWebhook`) runs in the webhook receipt's
 * transaction: the attempt is found by its provider reference; an outcome is written only while the
 * attempt is open, under an operation id derived from the attempt and the outcome (ADR-0020: idempotent
 * on the message id, the event type and the attempt record); a bounce or complaint suppresses the
 * recipient on `EMAIL` once.
 */

export const EMAIL_IDEMPOTENCY_PREFIX = 'fixora-attempt-';
const HAND_OFF = 'EmailHandOff';

/** The provider's `Idempotency-Key` of an attempt (ADR-0020 "Send idempotency"). */
export const emailIdempotencyKey = (deliveryAttemptId: string): string =>
  `${EMAIL_IDEMPOTENCY_PREFIX}${deliveryAttemptId}`;

export type HandOffResult =
  'ACCEPTED' | 'NOT_HANDED_OFF' | 'REJECTED' | 'UNAVAILABLE' | 'UNKNOWN' | 'SKIPPED';

interface Database {
  transaction<T>(work: (tx: Transaction) => Promise<T>): Promise<T>;
}

function note(
  runtime: EngagementRuntime,
  level: 'warn' | 'error',
  message: string,
  notificationId: string,
  fields: Readonly<Record<string, string>>,
): void {
  try {
    runtime.logger[level](message, {
      operation: HAND_OFF,
      ...fields,
      ...engagementLogContext('Notification', notificationId),
    });
    runtime.counter.add(1, {
      operation: HAND_OFF,
      result: fields.result ?? 'refused',
      error_code: fields.reason ?? fields.error_code ?? 'NONE',
    });
  } catch {
    // telemetry never changes the outcome
  }
}

/** Records the channel's own outcome on the attempt (no outcome is ever `DELIVERED` here). */
function recordOutcome(
  runtime: EngagementRuntime,
  database: Database,
  actor: unknown,
  notification: Notification,
  attempt: DeliveryAttempt,
  outcome: 'FAILED_PERMANENT' | 'FAILED_TRANSIENT',
  reason: EmailChannelReason,
): Promise<CommandResult<NotificationCommandData>> {
  return database.transaction((tx) =>
    recordDeliveryStatusCommand(runtime, tx, {
      actor,
      operationId: derivedOperationId(HAND_OFF, attempt.id, outcome),
      notificationId: notification.id,
      deliveryAttemptId: attempt.id,
      outcome,
      channelReason: reason,
    }),
  );
}

export async function handOffEmail(
  runtime: EngagementRuntime,
  database: Database,
  input: {
    readonly actor: unknown;
    readonly notificationId: string;
    readonly deliveryAttemptId: string;
  },
): Promise<HandOffResult> {
  const actor = systemActor(runtime, input.actor, HAND_OFF);
  const loaded = await database.transaction(async (tx) => {
    const notification = await runtime.notifications.loadNotification(tx, input.notificationId);
    if (notification === undefined) return undefined;
    const attempts = await runtime.notifications.listDeliveryAttempts(tx, notification.id);
    const attempt = attempts.at(-1);
    const version = await runtime.templates.loadTemplateVersion(tx, notification.templateVersionId);
    return { notification, attempt, version };
  });
  // only the open, latest, not yet handed-off attempt of a SENT email notice: a replay sends nothing
  if (
    loaded?.notification.channel !== 'EMAIL' ||
    loaded.notification.state !== 'SENT' ||
    loaded.attempt?.id !== input.deliveryAttemptId ||
    loaded.attempt.outcomeCode !== null ||
    loaded.attempt.providerReference !== null ||
    loaded.version === undefined
  ) {
    return 'SKIPPED';
  }
  const { notification, attempt, version } = loaded;
  const refuse = async (
    reason: EmailChannelReason,
    outcome: 'FAILED_PERMANENT' | 'FAILED_TRANSIENT' = 'FAILED_PERMANENT',
  ) => {
    const spend = SPEND_GUARD_REASONS.includes(reason);
    // ADR-0020 Spend: sending stops and a person is told (an error line, the escalated final failure)
    note(
      runtime,
      spend ? 'error' : 'warn',
      spend ? 'engagement email send limit' : 'engagement email not handed off',
      notification.id,
      {
        result: 'refused',
        reason,
      },
    );
    await recordOutcome(runtime, database, actor, notification, attempt, outcome, reason);
    return 'NOT_HANDED_OFF' as const;
  };

  const channel = runtime.emailChannel;
  if (channel === undefined) return refuse('EMAIL_CHANNEL_OFF');
  // FIX-ENG-007 D-10, D-12 (B22): a promotional email leaves only on the marketing stream and with
  // its unsubscribe link and footer; each is settled here, before the address read and the spend claim
  let marketing: { readonly text: string; readonly postUrl: string } | undefined;
  if (notification.messageClass === 'PROMOTIONAL') {
    if (channel.marketingStream !== true) return refuse('PROMOTIONAL_EMAIL_STREAM_UNCONFIGURED');
    const footer = unsubscribeFooterFor(runtime.promotionalDelivery);
    const link = footer === null ? null : unsubscribeLinkOf(runtime, notification.id);
    if (footer === null || link === null) return refuse('UNSUBSCRIBE_LINK_UNCONFIGURED');
    marketing = Object.freeze({
      text: `${version.bodyText}\n\n${footer}\n${link.pageUrl}\n`,
      postUrl: link.postUrl,
    });
  }

  // D-10: the address at this moment, VERIFIED only; anything but a non-empty string is none
  let address: unknown;
  try {
    address =
      runtime.deliveryAddress === undefined
        ? null
        : await runtime.deliveryAddress.deliveryAddress({
            actor,
            userId: notification.recipientUserId,
            channel: 'EMAIL',
          });
  } catch {
    return refuse('ADDRESS_UNAVAILABLE', 'FAILED_TRANSIENT');
  }
  if (typeof address !== 'string' || address.trim() === '') return refuse('NO_DELIVERY_ADDRESS');

  // review m-1: a message no provider can take is refused before it burns a spend claim
  const subject = version.subjectText ?? '';
  if (subject.trim() === '' || /[\r\n]/.test(subject) || version.bodyText.trim() === '') {
    return refuse('MESSAGE_MALFORMED');
  }

  // D-9: the spend guard, before any call; no configured limit sends nothing
  const key = emailIdempotencyKey(attempt.id);
  const limits = channel.limits;
  if (limits === null) return refuse('SEND_LIMIT_UNCONFIGURED');
  const claim = await database.transaction((tx) =>
    runtime.emailSendClaims.claim(tx, { idempotencyKey: key, at: runtime.clock(), limits }),
  );
  if (claim === 'DAILY_LIMIT_REACHED') return refuse('DAILY_SEND_LIMIT_REACHED');
  if (claim === 'MONTHLY_LIMIT_REACHED') return refuse('MONTHLY_SEND_LIMIT_REACHED');

  let answer: unknown;
  try {
    answer = await channel.sender.send(
      {
        to: address,
        subject,
        text: marketing?.text ?? version.bodyText,
        idempotencyKey: key,
        ...(marketing === undefined
          ? {}
          : { stream: 'MARKETING' as const, listUnsubscribe: { url: marketing.postUrl } }),
      },
      { correlationId: attempt.id, cancellation: { aborted: false } },
    );
  } catch (error) {
    // review m-1: an adapter's TypeError is its refusal of a malformed message, before any call
    if (error instanceof TypeError) {
      return refusedBy('MESSAGE_MALFORMED', 'FAILED_PERMANENT', 'REJECTED');
    }
    const code = isAppError(error) ? error.code : 'UNEXPECTED';
    if (code === 'PROVIDER_REJECTED')
      return refusedBy('PROVIDER_REJECTED', 'FAILED_PERMANENT', 'REJECTED');
    if (code === 'PROVIDER_UNAVAILABLE')
      return refusedBy('PROVIDER_UNAVAILABLE', 'FAILED_TRANSIENT', 'UNAVAILABLE');
    // a timeout, a lost or unreadable answer: the provider may have sent it; NO outcome (D-6)
    note(runtime, 'warn', 'engagement email outcome unknown', notification.id, {
      result: 'unknown',
      error_code: code,
    });
    return 'UNKNOWN';
  }
  const reference = (answer as { readonly providerMessageId?: unknown } | null)?.providerMessageId;
  if (!isProviderReference(reference)) {
    note(runtime, 'warn', 'engagement email outcome unknown', notification.id, {
      result: 'unknown',
      error_code: 'PROVIDER_INVALID_RESPONSE',
    });
    return 'UNKNOWN';
  }
  await database.transaction(async (tx) => {
    const current = await runtime.notifications.loadNotification(tx, notification.id);
    if (current === undefined) return;
    await runtime.notifications.recordProviderReference(tx, notification.id, current.version, {
      deliveryAttemptId: attempt.id,
      providerReference: reference,
    });
  });
  return 'ACCEPTED';

  async function refusedBy(
    reason: EmailChannelReason,
    outcome: 'FAILED_PERMANENT' | 'FAILED_TRANSIENT',
    result: HandOffResult,
  ): Promise<HandOffResult> {
    note(runtime, 'warn', 'engagement email refused by the provider', notification.id, {
      result: 'refused',
      reason,
    });
    await recordOutcome(runtime, database, actor, notification, attempt, outcome, reason);
    return result;
  }
}

// ProcessProviderDeliveryWebhook (plan D-8, D-11) --------------------------------------------------

export interface EmailDeliveryFactInput {
  readonly actor: unknown;
  /** The provider's message id the verifier normalised (`null` only for `OTHER`). */
  readonly providerMessageId: string | null;
  readonly kind: 'DELIVERED' | 'BOUNCED' | 'COMPLAINED' | 'FAILED' | 'OTHER';
}

export type DeliveryFactResult = 'APPLIED' | 'UNCHANGED' | 'IGNORED';

const SUPPRESSION_REASON = Object.freeze({
  BOUNCED: 'EMAIL_BOUNCED',
  COMPLAINED: 'EMAIL_COMPLAINED',
} as const);

export async function processEmailDeliveryFact(
  runtime: EngagementRuntime,
  tx: Transaction,
  input: EmailDeliveryFactInput,
): Promise<DeliveryFactResult> {
  const name = 'ProcessProviderDeliveryWebhook';
  const actor = systemActor(runtime, input.actor, name);
  if (input.kind === 'OTHER') return 'IGNORED';
  const reference = input.providerMessageId;
  if (!isProviderReference(reference)) throw new TypeError(`${name}: a message id is required`);
  const found = await runtime.notifications.findEmailAttemptsByProviderReference(tx, reference);
  // the hand-off's record may not have committed yet: refused retryable, so the provider redelivers
  if (found.length !== 1 || found[0] === undefined) {
    throw new AppError(ENGAGEMENT_DELIVERY_FACT_UNMATCHED);
  }
  const { notification, attempt } = found[0];
  let applied = false;
  const outcome =
    input.kind === 'DELIVERED'
      ? 'DELIVERED'
      : input.kind === 'BOUNCED' || input.kind === 'FAILED'
        ? 'FAILED_PERMANENT'
        : null;
  // an attempt's outcome is written once: a second copy of the fact changes nothing
  if (outcome !== null && attempt.outcomeCode === null && notification.state === 'SENT') {
    await recordDeliveryStatusCommand(runtime, tx, {
      actor,
      operationId: derivedOperationId(name, attempt.id, outcome),
      notificationId: notification.id,
      deliveryAttemptId: attempt.id,
      outcome,
      ...(outcome === 'DELIVERED'
        ? {}
        : { channelReason: input.kind === 'BOUNCED' ? 'PROVIDER_BOUNCED' : 'PROVIDER_FAILED' }),
    });
    applied = true;
  }
  if (input.kind === 'BOUNCED' || input.kind === 'COMPLAINED') {
    // D-11: one suppression per message and kind, whatever the number of copies
    const id = derivedOperationId(name, 'suppression', reference, input.kind);
    const existing = (
      await runtime.suppressions.listSuppressions(tx, notification.recipientUserId)
    ).some((s) => s.id === id);
    if (!existing) {
      const suppression = await runtime.suppressions.createSuppression(tx, {
        id,
        userId: notification.recipientUserId,
        channel: 'EMAIL',
        reasonCode: SUPPRESSION_REASON[input.kind],
        effectiveAt: runtime.clock(),
      });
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
      applied = true;
    }
  }
  return applied ? 'APPLIED' : 'UNCHANGED';
}
