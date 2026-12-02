import { createHash } from 'node:crypto';

import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import { type NotificationDto, toNotificationDto } from '../../domain/aggregates/dto.js';
import type { Notification } from '../../domain/aggregates/model.js';
import {
  ENGAGEMENT_PORT_UNAVAILABLE,
  ENGAGEMENT_TEMPLATE_NOT_CONFIGURED,
} from '../../domain/errors/engagement-application-errors.js';
import { ENGAGEMENT_NOTIFICATION_NOT_FOUND } from '../../domain/errors/engagement-errors.js';
import { moveTarget } from '../../domain/state-machines/common.js';
import {
  type DeliveryFacts,
  type PromotionalFacts,
  eligibilityOf,
  readRetryPolicy,
} from '../../domain/state-machines/delivery-rules.js';
import {
  abandonRetry,
  deliveryOutcomeStep,
  dispatchNotification,
  failNotification,
  failureStep,
  queueNotification,
  recordDelivered,
  recordDeliveryFailed,
  refusePromotional,
  resendNotification,
  retryStep,
  scheduleRetry,
} from '../../domain/state-machines/notification-operations.js';
import { NOTIFICATION_MACHINE } from '../../domain/state-machines/transitions.js';
import { catalogueEntry } from '../../domain/value-objects/catalogue.js';
import { isEmailChannelReason } from '../../domain/value-objects/email-channel-reasons.js';
import { isProviderReference, isUuid } from '../../domain/value-objects/checks.js';
import {
  INBOX_STATE,
  isDeliveryChannel,
  isDeliveryOutcome,
} from '../../domain/value-objects/vocabulary.js';
import { readContactFacts } from './delivery-facts.js';
import { honouredPreference } from './switch-on-basis.js';
import {
  type CommandActor,
  type CommandResult,
  type EngagementRuntime,
  auditChange,
  claimOperation,
  creationRecord,
  handOver,
  handOverFlag,
  notParticipant,
  observed,
  readId,
  requestInvalid,
  requireExpectedVersion,
  systemActor,
  userActor,
} from './runtime.js';

/**
 * The Notification commands of FIX-ENG-002 (plan section 3): `CreateNotification`,
 * `QueueNotification`, `SendMessage` (the first send), `RecordDeliveryStatus` and the inbox's
 * `MarkNotificationRead`. Every state move is one FIX-ENG-003 operation whose minted change is saved
 * under the version it read; nothing here picks a state.
 */

export interface NotificationCommandData {
  readonly notification: NotificationDto;
  /** `SendMessage`: the attempt handed to the channel. */
  readonly delivery_attempt_id?: string;
  /** `SendMessage` withheld: why the recheck refused (FIX-ENG-003 D-8). */
  readonly withheld_reason?: string;
  /** `RecordDeliveryStatus`: the attempt's answer can never be mapped; a person is needed. */
  readonly needs_person?: boolean;
}

type Result = CommandResult<NotificationCommandData>;

const resultOf = (
  outcome: Result['outcome'],
  notification: Notification,
  extra: Omit<NotificationCommandData, 'notification'> = {},
): Result =>
  Object.freeze({
    outcome,
    aggregateId: notification.id,
    data: Object.freeze({ notification: toNotificationDto(notification), ...extra }),
  });

async function loadForSystem(
  runtime: EngagementRuntime,
  tx: Transaction,
  id: string,
): Promise<Notification> {
  const found = await runtime.notifications.loadNotification(tx, id);
  if (found === undefined) throw new AppError(ENGAGEMENT_NOTIFICATION_NOT_FOUND);
  return found;
}

async function reload(runtime: EngagementRuntime, tx: Transaction, id: string) {
  const found = await runtime.notifications.loadNotification(tx, id);
  if (found === undefined) throw new Error('a notification vanished inside its own transaction');
  return found;
}

// CreateNotification ------------------------------------------------------------------------------

export interface CreateNotificationInput {
  /** A registered system actor (FIX-ENG-004's consumers). */
  readonly actor: unknown;
  readonly recipientUserId: unknown;
  readonly notificationType: unknown;
  readonly channel: unknown;
  /** The record the notice is about; its type is the catalogue's (D-3). */
  readonly relatedRecordId?: unknown;
  /** Required: one event, one notice per recipient, type and channel (D-12). */
  readonly sourceEventId: unknown;
}

export function createNotificationCommand(
  runtime: EngagementRuntime,
  tx: Transaction,
  input: CreateNotificationInput,
): Promise<Result> {
  const name = 'CreateNotification';
  const actor = systemActor(runtime, input.actor, name);
  return observed(runtime, name, { type: 'Notification', id: undefined }, async () => {
    const invalid: string[] = [];
    if (!isUuid(input.recipientUserId)) invalid.push('recipient_user_id');
    const entry = catalogueEntry(input.notificationType);
    if (entry === undefined) invalid.push('notification_type');
    if (!isDeliveryChannel(input.channel)) invalid.push('channel');
    else if (entry !== undefined && !entry.channels.includes(input.channel))
      invalid.push('channel');
    const related = input.relatedRecordId ?? null;
    if (related !== null && !isUuid(related)) invalid.push('related_record_id');
    // FIX-ENG-007 D-2: a promotional notice is always about its campaign recipient
    if (entry?.messageClass === 'PROMOTIONAL' && related === null)
      invalid.push('related_record_id');
    if (!isUuid(input.sourceEventId)) invalid.push('source_event_id');
    if (invalid.length > 0 || entry === undefined || !isDeliveryChannel(input.channel)) {
      throw requestInvalid(invalid);
    }
    const channel = input.channel;
    // FIX-ENG-007 D-5 (review 2026-12-02 minor 4): a promotional notice settles through its send
    // row, so one is created only for a recorded send (the consumer records it first)
    if (entry.messageClass === 'PROMOTIONAL') {
      const send = await runtime.promotionalSends.findByCampaignRecipient(tx, related as string);
      if (send === undefined) throw requestInvalid(['related_record_id']);
    }
    // invariant 4: the notice names the latest version of its catalogue template on its channel
    const template = await runtime.templates.findTemplate(tx, entry.templateKey, channel);
    const versions =
      template === undefined ? [] : await runtime.templates.listTemplateVersions(tx, template.id);
    const latest = versions[versions.length - 1];
    if (latest === undefined) throw new AppError(ENGAGEMENT_TEMPLATE_NOT_CONFIGURED);
    const { created, notification } = await runtime.notifications.createNotificationForEvent(tx, {
      recipientUserId: input.recipientUserId as string,
      notificationType: entry.notificationType,
      channel,
      templateVersionId: latest.id,
      relatedRecordType: related === null ? null : entry.relatedRecordType,
      relatedRecordId: related as string | null,
      sourceEventId: input.sourceEventId as string,
      messageClass: entry.messageClass,
    });
    if (!created) return resultOf('unchanged', notification);
    // FIX-ENG-004 D-2: NOTIFICATION_CREATED in this transaction
    await handOver(
      runtime,
      tx,
      name,
      [creationRecord('Notification', 'createNotification', notification.id)],
      actor,
    );
    await auditChange(runtime, tx, {
      actor,
      action: 'engagement.notification.created',
      resource: { type: 'notification', id: notification.id },
      before: null,
      after: {
        state: notification.state,
        version: notification.version,
        notification_type: notification.notificationType,
        channel: notification.channel,
        message_class: notification.messageClass,
      },
    });
    return resultOf('created', notification);
  });
}

// QueueNotification -------------------------------------------------------------------------------

export interface NotificationCommandInput {
  readonly actor: unknown;
  /** A fresh id per handler run, or a deterministic one for a job's retry. */
  readonly operationId: unknown;
  readonly notificationId: unknown;
  readonly expectedVersion?: number;
}

export function queueNotificationCommand(
  runtime: EngagementRuntime,
  tx: Transaction,
  input: NotificationCommandInput,
): Promise<Result> {
  const name = 'QueueNotification';
  const actor = systemActor(runtime, input.actor, name);
  const id = readId(input.notificationId, 'notification_id');
  return observed(runtime, name, { type: 'Notification', id }, async () => {
    const n = await loadForSystem(runtime, tx, id);
    if (
      !(await claimOperation(runtime, tx, { type: 'Notification', id }, input.operationId, name))
    ) {
      return resultOf('unchanged', n);
    }
    requireExpectedVersion(n.version, input.expectedVersion);
    const { change, transition } = queueNotification(n);
    const saved = await runtime.notifications.saveNotification(tx, change);
    await handOver(runtime, tx, name, [transition], actor);
    await auditMove(runtime, tx, actor, 'engagement.notification.queued', n, saved);
    return resultOf('changed', saved);
  });
}

async function auditMove(
  runtime: EngagementRuntime,
  tx: Transaction,
  actor: CommandActor,
  action: string,
  before: Notification,
  after: Notification,
  extra: Readonly<Record<string, string | number | boolean | null>> = {},
): Promise<void> {
  await auditChange(runtime, tx, {
    actor,
    action,
    resource: { type: 'notification', id: before.id },
    before: { state: before.state, version: before.version },
    after: { state: after.state, version: after.version, ...extra },
  });
}

/** A uuid-shaped id derived from the notice and the refusal reason (the withheld-row dedupe key). */
function withheldMarker(notificationId: string, reason: string): string {
  const h = createHash('sha256').update(`withheld:${notificationId}:${reason}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/**
 * FIX-ENG-005 F-1: the retry settings a decision used, for its audit row (FIX-ENG-003 review m6: "the
 * configuration the decision used, for audit"; FIX-ENG-004 D-10: `settingsVersion` is "raised when
 * the engineering values change, so a recorded retry names the values it used"). Their name and
 * version only (engineering configuration, never a governed policy); `null` when none was readable.
 */
function retrySettingsOf(
  retryPolicy: unknown,
): Readonly<Record<'retry_settings' | 'retry_settings_version', string | number | null>> {
  const read = readRetryPolicy(retryPolicy);
  return Object.freeze({
    retry_settings: read?.policyName ?? null,
    retry_settings_version: read?.policyVersion ?? null,
  });
}

// SendMessage: the first send (plan D-6; the FIX-ENG-003 hand-off) --------------------------------

/**
 * The facts the recheck reads, at decision time: consent and preference live from Customer &
 * Identity through the port (never the projection, invariant 1), every suppression of the recipient
 * (Engagement's own records), and the quiet-hours configuration (null while OD-W7-10 is open).
 */
async function deliveryFactsOf(
  runtime: EngagementRuntime,
  tx: Transaction,
  n: Notification,
  topic: string,
): Promise<DeliveryFacts> {
  const { consent, preference: stored } = await readContactFacts(runtime.contactFacts, n, topic, {
    logger: runtime.logger,
    operation: 'SendMessage',
  });
  // FIX-ENG-006 D-12 (G-HO-017-2): an EMAIL preference from before the switch-on is ignored
  const preference = await honouredPreference(runtime, tx, n, stored);
  const suppressions = await runtime.suppressions.listSuppressions(tx, n.recipientUserId);
  let quietHours;
  try {
    quietHours = await runtime.quietHours.current(n.channel);
  } catch {
    throw new AppError(ENGAGEMENT_PORT_UNAVAILABLE);
  }
  return Object.freeze({ consent, preference, suppressions, quietHours });
}

/**
 * FIX-ENG-007 D-4: the promotional recheck's facts, at decision time. The mode first: `OFF` needs no
 * other fact (nothing is read, so a port outage never delays the refusal). Otherwise a transaction
 * advisory lock on the recipient is taken before anything is read, so two promotional notices for
 * one person are decided one at a time; then the marketing consent and preference through the port
 * (topic `marketing`), the G-HO-017-2 switch-on basis on `EMAIL`, the suppressions, the quiet-hours
 * configuration and the promotional contact policy. Any port failure is the port being unavailable:
 * nothing is written and the job retries.
 */
async function promotionalFactsOf(
  runtime: EngagementRuntime,
  tx: Transaction,
  n: Notification,
  topic: string,
  operation: string,
): Promise<PromotionalFacts | { readonly mode: 'OFF' }> {
  if (runtime.promotionalDelivery === 'OFF') return Object.freeze({ mode: 'OFF' as const });
  await runtime.promotionalSends.lockRecipient(tx, n.recipientUserId);
  const { consent, preference: stored } = await readContactFacts(runtime.contactFacts, n, topic, {
    logger: runtime.logger,
    operation,
  });
  const preference = await honouredPreference(runtime, tx, n, stored);
  const suppressions = await runtime.suppressions.listSuppressions(tx, n.recipientUserId);
  let quietHours;
  let policy: unknown;
  try {
    quietHours = await runtime.quietHours.current(n.channel);
    policy = await runtime.promotionalPolicy.evaluate({
      userId: n.recipientUserId,
      channel: n.channel,
      notificationId: n.id,
    });
  } catch {
    throw new AppError(ENGAGEMENT_PORT_UNAVAILABLE);
  }
  return Object.freeze({
    mode: runtime.promotionalDelivery,
    consent,
    preference,
    suppressions,
    quietHours,
    policy,
  });
}

/** The facts of a notice's recheck: promotional or transactional (D-13: the latter unchanged). */
function factsOf(
  runtime: EngagementRuntime,
  tx: Transaction,
  n: Notification,
  topic: string,
  operation: string,
): Promise<unknown> {
  return n.messageClass === 'PROMOTIONAL'
    ? promotionalFactsOf(runtime, tx, n, topic, operation)
    : deliveryFactsOf(runtime, tx, n, topic);
}

/**
 * FIX-ENG-007 D-7: a refused promotional notice ends `FAILED_FINAL` (`NOT_ELIGIBLE`), not escalated;
 * the sink settles its send when every notice of it is final (D-6).
 */
async function refusePromotionalNotice(
  runtime: EngagementRuntime,
  tx: Transaction,
  name: string,
  actor: CommandActor,
  n: Notification,
  facts: unknown,
): Promise<Result> {
  const { change, transition } = refusePromotional(n, { facts });
  const saved = await runtime.notifications.saveNotification(tx, change);
  await handOver(runtime, tx, name, [transition], actor);
  await auditMove(runtime, tx, actor, 'engagement.notification.refused-promotional', n, saved, {
    reason: transition.finalReason ?? null,
    eligibility_reason: transition.eligibilityReason ?? null,
    escalate: false,
  });
  return resultOf('changed', saved, {
    ...(transition.eligibilityReason === undefined
      ? {}
      : { withheld_reason: transition.eligibilityReason }),
  });
}

export function sendMessageCommand(
  runtime: EngagementRuntime,
  tx: Transaction,
  input: NotificationCommandInput,
): Promise<Result> {
  const name = 'SendMessage';
  const operation = 'dispatchNotification';
  const actor = systemActor(runtime, input.actor, name);
  const id = readId(input.notificationId, 'notification_id');
  return observed(runtime, name, { type: 'Notification', id }, async () => {
    const n = await loadForSystem(runtime, tx, id);
    if (
      !(await claimOperation(runtime, tx, { type: 'Notification', id }, input.operationId, name))
    ) {
      return resultOf('unchanged', n);
    }
    requireExpectedVersion(n.version, input.expectedVersion);
    // the state first: a notice that cannot move to SENT is refused before any fact is read
    moveTarget(NOTIFICATION_MACHINE, n.state, operation);
    const entry = catalogueEntry(n.notificationType);
    if (entry === undefined) throw requestInvalid(['notification_type']);
    const facts = await factsOf(runtime, tx, n, entry.topic, name);
    // D-6: the operation's own recheck, before any write; a refusal writes no attempt, leaves the
    // notice QUEUED (OD-ENG-003-01) and records why
    const eligibility = eligibilityOf(n, facts, operation);
    // FIX-ENG-007 D-7: a refused promotional notice ends at once (no withheld mark)
    if (!eligibility.eligible && n.messageClass === 'PROMOTIONAL') {
      return refusePromotionalNotice(runtime, tx, name, actor, n, facts);
    }
    if (!eligibility.eligible) {
      // review hand-off: one withheld row per notice and reason, however often the send is retried
      // (a deterministic operation id in the idempotency table; bounded by its 30-day retention)
      const marker = withheldMarker(n.id, eligibility.reason);
      const first = await runtime.operations.recordOperation(
        tx,
        { type: 'Notification', id: n.id },
        marker,
        'SendMessageWithheld',
      );
      let current = n;
      if (first.recorded) {
        await auditMove(runtime, tx, actor, 'engagement.notification.withheld', n, n, {
          reason: eligibility.reason,
        });
      }
      // FIX-ENG-004 D-8: the withheld mark, written once, so no job ever retries this notice
      // (OD-ENG-003-01 placeholder C; retrying once consent returns is option B, the founder's)
      if (n.withheldAt === null) {
        current = await runtime.notifications.markNotificationWithheld(tx, n.id, n.version, {
          reason: eligibility.reason,
          withheldAt: runtime.clock(),
        });
      }
      return resultOf('withheld', current, { withheld_reason: eligibility.reason });
    }
    const templateVersion = await runtime.templates.loadTemplateVersion(tx, n.templateVersionId);
    const { deliveryAttempt } = await runtime.notifications.appendDeliveryAttempt(
      tx,
      n.id,
      n.version,
      { attemptedAt: runtime.clock() },
    );
    const appended = await reload(runtime, tx, n.id);
    const attempts = await runtime.notifications.listDeliveryAttempts(tx, n.id);
    // the operation rechecks with the same facts and checks the template version (invariant 4)
    const { change, transition } = dispatchNotification(appended, {
      templateVersion,
      attempts,
      facts,
    });
    const saved = await runtime.notifications.saveNotification(tx, change);
    await handOver(runtime, tx, name, [transition], actor);
    await auditMove(runtime, tx, actor, 'engagement.notification.sent', n, saved, {
      channel: saved.channel,
      // review m1: why delivery was permitted; never a claimed consent
      consent_basis: transition.consentBasis ?? null,
    });
    return resultOf('changed', saved, { delivery_attempt_id: deliveryAttempt.id });
  });
}

// RecordDeliveryStatus ----------------------------------------------------------------------------

export interface DeliveryStatusInput extends NotificationCommandInput {
  readonly deliveryAttemptId: unknown;
  /** One of `DELIVERY_OUTCOMES` (FIX-ENG-003 D-5); a channel maps its provider's answer first. */
  readonly outcome: unknown;
  /** Opaque adapter metadata (invariant 5); never returned, logged or audited. */
  readonly providerReference?: unknown;
  /**
   * FIX-ENG-006 plan D-6: why the email channel recorded this outcome itself (a closed code of
   * `EMAIL_CHANNEL_REASONS`), written to the audit row as `channel_reason`; absent otherwise.
   */
  readonly channelReason?: unknown;
}

export function recordDeliveryStatusCommand(
  runtime: EngagementRuntime,
  tx: Transaction,
  input: DeliveryStatusInput,
): Promise<Result> {
  const name = 'RecordDeliveryStatus';
  const actor = systemActor(runtime, input.actor, name);
  const id = readId(input.notificationId, 'notification_id');
  return observed(runtime, name, { type: 'Notification', id }, async () => {
    const invalid: string[] = [];
    if (!isUuid(input.deliveryAttemptId)) invalid.push('delivery_attempt_id');
    if (!isDeliveryOutcome(input.outcome)) invalid.push('outcome');
    const reference = input.providerReference ?? null;
    if (reference !== null && !isProviderReference(reference)) invalid.push('provider_reference');
    const channelReason = input.channelReason ?? null;
    if (channelReason !== null && !isEmailChannelReason(channelReason)) {
      invalid.push('channel_reason');
    }
    if (invalid.length > 0) throw requestInvalid(invalid);
    const reasonField = channelReason === null ? {} : { channel_reason: channelReason as string };
    const n = await loadForSystem(runtime, tx, id);
    if (
      !(await claimOperation(runtime, tx, { type: 'Notification', id }, input.operationId, name))
    ) {
      return resultOf('unchanged', n);
    }
    requireExpectedVersion(n.version, input.expectedVersion);
    await runtime.notifications.recordDeliveryOutcome(tx, n.id, n.version, {
      deliveryAttemptId: input.deliveryAttemptId as string,
      outcomeCode: input.outcome as string,
      outcomeRecordedAt: runtime.clock(),
      providerReference: reference as string | null,
    });
    const recorded = await reload(runtime, tx, n.id);
    const attempts = await runtime.notifications.listDeliveryAttempts(tx, n.id);
    const step = deliveryOutcomeStep(recorded, attempts);
    const outcome = input.outcome as string;
    if (step.operation === 'recordDelivered' || step.operation === 'recordDeliveryFailed') {
      const move = step.operation === 'recordDelivered' ? recordDelivered : recordDeliveryFailed;
      const { change, transition } = move(recorded, { attempts });
      const saved = await runtime.notifications.saveNotification(tx, change);
      await handOver(runtime, tx, name, [transition], actor);
      await auditMove(runtime, tx, actor, 'engagement.notification.delivery-recorded', n, saved, {
        outcome,
        ...reasonField,
      });
      return resultOf('changed', saved);
    }
    // only the NEEDS_PERSON step names an attempt here
    const needsPerson = 'deliveryAttemptId' in step;
    if ('deliveryAttemptId' in step) {
      // FIX-ENG-003 D-5: no arrow carries it; nothing moves and a person is flagged (OD-ENG-003-01)
      await handOverFlag(
        runtime,
        tx,
        name,
        Object.freeze({
          aggregate: 'Notification',
          aggregateId: recorded.id,
          deliveryAttemptId: step.deliveryAttemptId,
          reason: step.reason,
          escalate: true,
        }),
        actor,
      );
    }
    await auditMove(runtime, tx, actor, 'engagement.notification.delivery-recorded', n, recorded, {
      outcome,
      needs_person: needsPerson,
      ...reasonField,
    });
    return resultOf('changed', recorded, needsPerson ? { needs_person: true } : {});
  });
}

// MarkNotificationRead (amendment, outline A-3; plan D-9, D-11) -----------------------------------

export interface MarkReadData {
  readonly notification: {
    readonly id: string;
    readonly read_at: string;
    readonly version: number;
  };
}

export function markNotificationReadCommand(
  runtime: EngagementRuntime,
  tx: Transaction,
  input: NotificationCommandInput,
): Promise<CommandResult<MarkReadData>> {
  const name = 'MarkNotificationRead';
  const actor = userActor(input.actor, name);
  const id = readId(input.notificationId, 'notification_id');
  const answer = (outcome: 'changed' | 'unchanged', n: Notification) =>
    Object.freeze({
      outcome,
      aggregateId: n.id,
      data: Object.freeze({
        notification: Object.freeze({
          id: n.id,
          read_at: (n.readAt ?? runtime.clock()).toISOString(),
          version: n.version,
        }),
      }),
    });
  return observed(runtime, name, { type: 'Notification', id }, async () => {
    const n = await runtime.notifications.loadNotification(tx, id);
    // D-11: unknown, another person's, not in-app or not delivered: one answer, before anything else
    if (n?.recipientUserId !== actor.userId || n.channel !== 'IN_APP' || n.state !== INBOX_STATE) {
      throw notParticipant();
    }
    if (n.readAt !== null) return answer('unchanged', n);
    if (
      !(await claimOperation(runtime, tx, { type: 'Notification', id }, input.operationId, name))
    ) {
      return answer('unchanged', await reload(runtime, tx, id));
    }
    requireExpectedVersion(n.version, input.expectedVersion);
    const saved = await runtime.notifications.markNotificationRead(
      tx,
      n.id,
      n.version,
      runtime.clock(),
    );
    await auditChange(runtime, tx, {
      actor,
      action: 'engagement.notification.read',
      resource: { type: 'notification', id: n.id },
      before: { version: n.version, read: false },
      after: { version: saved.version, read: true },
    });
    return answer('changed', saved);
  });
}

// RetryDelivery's two steps (FIX-ENG-004 D-10; FIX-ENG-003 D-7, D-8 hand-off) --------------------

export interface RetryStepInput extends NotificationCommandInput {
  /** The engineering retry configuration `fixora-worker` binds (FIX-ENG-002 D-16); no number here. */
  readonly retryPolicy: unknown;
}

/**
 * A `FAILED` notice: the one step `failureStep` makes due (FIX-ENG-003 D-7): `scheduleRetry` when the
 * latest attempt failed transiently, a policy is configured and the budget allows another attempt;
 * otherwise `failNotification`, which ends it `FAILED_FINAL` with its reason, flagged for a person
 * (invariant 6; OD-W7-19 option A). The job never chooses: the rule does.
 */
export function decideFailedNotificationCommand(
  runtime: EngagementRuntime,
  tx: Transaction,
  input: RetryStepInput,
): Promise<Result> {
  const name = 'RetryDelivery';
  const actor = systemActor(runtime, input.actor, name);
  const id = readId(input.notificationId, 'notification_id');
  return observed(runtime, name, { type: 'Notification', id }, async () => {
    const n = await loadForSystem(runtime, tx, id);
    if (
      !(await claimOperation(runtime, tx, { type: 'Notification', id }, input.operationId, name))
    ) {
      return resultOf('unchanged', n);
    }
    requireExpectedVersion(n.version, input.expectedVersion);
    const attempts = await runtime.notifications.listDeliveryAttempts(tx, n.id);
    const step = failureStep(n, { attempts, retryPolicy: input.retryPolicy });
    const move = step.operation === 'scheduleRetry' ? scheduleRetry : failNotification;
    const { change, transition } = move(n, { attempts, retryPolicy: input.retryPolicy });
    const saved = await runtime.notifications.saveNotification(tx, change);
    await handOver(runtime, tx, name, [transition], actor);
    await auditMove(
      runtime,
      tx,
      actor,
      step.operation === 'scheduleRetry'
        ? 'engagement.notification.retry-scheduled'
        : 'engagement.notification.failed-final',
      n,
      saved,
      step.operation === 'scheduleRetry'
        ? { attempts: attempts.length, ...retrySettingsOf(input.retryPolicy) }
        : { reason: step.reason, escalate: true, ...retrySettingsOf(input.retryPolicy) },
    );
    return resultOf('changed', saved);
  });
}

/**
 * A `RETRYING` notice whose backoff has passed: fresh facts read live, then the recheck decides
 * (FIX-ENG-003 `retryStep`): eligible, a new attempt is appended under the version and
 * `resendNotification` moves it to `SENT` (the channel call follows the commit, as for the first
 * send); refused, `abandonRetry` ends it `FAILED_FINAL` with `NOT_ELIGIBLE`, flagged. A retry never
 * changes channel or recipient ("never broaden contact eligibility").
 */
export function retryNotificationCommand(
  runtime: EngagementRuntime,
  tx: Transaction,
  input: RetryStepInput,
): Promise<Result> {
  const name = 'RetryDelivery';
  const actor = systemActor(runtime, input.actor, name);
  const id = readId(input.notificationId, 'notification_id');
  return observed(runtime, name, { type: 'Notification', id }, async () => {
    const n = await loadForSystem(runtime, tx, id);
    if (
      !(await claimOperation(runtime, tx, { type: 'Notification', id }, input.operationId, name))
    ) {
      return resultOf('unchanged', n);
    }
    requireExpectedVersion(n.version, input.expectedVersion);
    moveTarget(NOTIFICATION_MACHINE, n.state, 'resendNotification');
    const entry = catalogueEntry(n.notificationType);
    if (entry === undefined) throw requestInvalid(['notification_type']);
    const facts = await factsOf(runtime, tx, n, entry.topic, name);
    if (retryStep(n, facts) === 'abandonRetry') {
      const { change, transition } = abandonRetry(n, { facts });
      const saved = await runtime.notifications.saveNotification(tx, change);
      await handOver(runtime, tx, name, [transition], actor);
      await auditMove(runtime, tx, actor, 'engagement.notification.failed-final', n, saved, {
        reason: transition.finalReason ?? null,
        eligibility_reason: transition.eligibilityReason ?? null,
        // FIX-ENG-007 D-8: a promotional refusal is not escalated
        escalate: transition.escalate ?? true,
      });
      return resultOf('changed', saved);
    }
    const templateVersion = await runtime.templates.loadTemplateVersion(tx, n.templateVersionId);
    const { deliveryAttempt } = await runtime.notifications.appendDeliveryAttempt(
      tx,
      n.id,
      n.version,
      { attemptedAt: runtime.clock() },
    );
    const appended = await reload(runtime, tx, n.id);
    const attempts = await runtime.notifications.listDeliveryAttempts(tx, n.id);
    const { change, transition } = resendNotification(appended, {
      templateVersion,
      attempts,
      facts,
      retryPolicy: input.retryPolicy,
    });
    const saved = await runtime.notifications.saveNotification(tx, change);
    await handOver(runtime, tx, name, [transition], actor);
    await auditMove(runtime, tx, actor, 'engagement.notification.sent', n, saved, {
      channel: saved.channel,
      consent_basis: transition.consentBasis ?? null,
      attempt_number: attempts.length,
      ...retrySettingsOf(input.retryPolicy),
    });
    return resultOf('changed', saved, { delivery_attempt_id: deliveryAttempt.id });
  });
}
