/**
 * @fixora/domain-engagement/application - the composition-root entry (FIX-ENG-002; the FIX-ID-002
 * D5 `./application` entry, importable only from a deployable under `apps/`,
 * `ARCH_DOMAIN_APPLICATION_IMPORT`). The commands run in the caller's transaction; the queries open
 * their own on the composition's database; `deliverInApp` runs the first send and then the in-app
 * channel's answer, each in its own transaction (plan D-7). The ports are declared by this domain and
 * implemented by the composition root (ADR-0011 S2): Customer & Identity's contact facts on the
 * decision pool, and the quiet-hours configuration (none while OD-W7-10 is open).
 */
import { randomUUID } from 'node:crypto';

import { type AuditEventInput, recordAuditEvent } from '@fixora/platform-audit';
import type { Database, Transaction } from '@fixora/platform-database';
import { SYSTEM_ACTORS, type SystemActorRegistry } from '@fixora/platform-events';
import type { EventConsumer } from '@fixora/platform-idempotency';
import { NOOP_TELEMETRY, type Logger, type Telemetry } from '@fixora/platform-observability';
import type { Outbox } from '@fixora/platform-outbox';
import type { ScheduledJob } from '@fixora/platform-scheduler';

import type {
  DeliveryStatusDto,
  ReferralDto,
  ReviewDto,
  SuppressionDto,
  TemplateVersionDto,
} from '../domain/aggregates/dto.js';
import { createEngagementConsumers } from '../application/commands/consumers.js';
import {
  type ErasurePassResult,
  createErasureConsumers,
  runErasureHardDeletePass,
} from '../application/commands/erasure.js';
import {
  type DeliveryRetrySettings,
  type EngagementJobSettings,
  createRetryDeliveryJob,
  createSendNotificationJob,
} from '../application/commands/jobs.js';
import {
  type CreateNotificationInput,
  type DeliveryStatusInput,
  type MarkReadData,
  type NotificationCommandData,
  type NotificationCommandInput,
  type RetryStepInput,
  createNotificationCommand,
  decideFailedNotificationCommand,
  markNotificationReadCommand,
  queueNotificationCommand,
  recordDeliveryStatusCommand,
  retryNotificationCommand,
  sendMessageCommand,
} from '../application/commands/notification-commands.js';
import { createOutboxTransitionSink } from '../application/commands/outbox-sink.js';
import {
  type PrivacyExportSectionDeps,
  createPrivacyExportConsumer,
} from '../application/commands/privacy-export-section.js';
import {
  type AttributeReferralInput,
  type AttributionOutcome,
  type AttributionResult,
  type CreateReferralInput,
  type MarkReferralSharedInput,
  attributeReferralCommand,
  createReferralCommand,
  markReferralSharedCommand,
} from '../application/commands/referral-commands.js';
import {
  type RequestReviewInput,
  type SubmitReviewInput,
  requestReviewCommand,
  submitReviewCommand,
} from '../application/commands/review-commands.js';
import {
  ENGAGEMENT_COMMANDS_COUNTER,
  type CommandResult,
  type EngagementRuntime,
} from '../application/commands/runtime.js';
import {
  type SuppressionInput,
  type TemplateVersionInput,
  createSuppressionCommand,
  createTemplateVersionCommand,
} from '../application/commands/staff-commands.js';
import {
  type DeliveryDrillData,
  type DeliveryDrillInput,
  failNotificationForDrillCommand,
} from '../application/commands/delivery-drill.js';
import type { DeliveryDrillSettings } from '../domain/value-objects/delivery-drill.js';
import type { ContactFactsPort } from '../application/ports/contact-facts.js';
import type { DeliveryAddressPort, EmailChannel } from '../application/ports/email-channel.js';
import {
  type DeliveryFactResult,
  type EmailDeliveryFactInput,
  type HandOffResult,
  handOffEmail,
  processEmailDeliveryFact,
} from '../application/commands/email-channel.js';
import { EMAIL_SWITCH_ON, type EmailSwitchOn } from '../domain/value-objects/email-switch.js';
import { emailSendClaimRepository } from '../infrastructure/repositories/email-send-claim-repository.js';
import type { NoticeRecipientsPort } from '../application/ports/recipients.js';
import {
  NO_QUIET_HOURS_CONFIGURATION,
  type QuietHoursConfigurationPort,
} from '../application/ports/quiet-hours.js';
import {
  PENDING_TRANSITION_SINK,
  type TransitionSink,
} from '../application/ports/transition-sink.js';
import {
  type InboxPage,
  getDeliveryStatus,
  getNotifications,
  getReferral,
  getReview,
  getReviewForWorkOrder,
  getUnreadNotificationCount,
} from '../application/queries/queries.js';
import { erasureRepository } from '../infrastructure/repositories/erasure-repository.js';
import { promotionalSendRepository } from '../infrastructure/repositories/promotional-send-repository.js';
import {
  NO_PROMOTIONAL_CONTACT_POLICY,
  type PromotionalContactPolicyPort,
} from '../application/ports/promotional-policy.js';
import type { PromotionalDeliveryMode } from '../domain/state-machines/delivery-rules.js';
import type { MarketingOptOutPort } from '../application/ports/marketing-opt-out.js';
import type { UnsubscribeLinks } from '../application/ports/unsubscribe-links.js';
import {
  UNSUBSCRIBE_LINK_ACTOR,
  type UnsubscribeResult,
  createMarketingOptOutForwardJob,
  refuseUnverifiedUnsubscribeToken,
  unsubscribeFromMarketingCommand,
} from '../application/commands/unsubscribe.js';
import { MARKETING_TOPIC } from '../domain/value-objects/catalogue.js';
import { marketingOptOutRepository } from '../infrastructure/repositories/marketing-opt-out-repository.js';
import { notificationRepository } from '../infrastructure/repositories/notification-repository.js';
import { operationRepository } from '../infrastructure/repositories/operation-repository.js';
import { preferenceProjectionRepository } from '../infrastructure/repositories/preference-projection-repository.js';
import { referralRepository } from '../infrastructure/repositories/referral-repository.js';
import { reviewRepository } from '../infrastructure/repositories/review-repository.js';
import { suppressionRepository } from '../infrastructure/repositories/suppression-repository.js';
import { templateRepository } from '../infrastructure/repositories/template-repository.js';

export {
  ENGAGEMENT_PERMISSIONS,
  MESSAGE_TEMPLATE_VERSION_CREATE,
  NOTIFICATION_DELIVERY_DRILL,
  NOTIFICATION_DELIVERY_STATUS_READ,
  NOTIFICATION_MARK_READ,
  NOTIFICATION_READ,
  REFERRAL_CREATE,
  REFERRAL_READ,
  REVIEW_READ,
  REVIEW_SUBMIT,
  SUPPRESSION_CREATE,
  type EngagementPermission,
} from '../application/commands/permissions.js';
export {
  FEEDBACK_QUESTIONS,
  FEEDBACK_QUESTION_KEYS,
  type FeedbackAnswers,
  type FeedbackQuestion,
} from '../domain/value-objects/vocabulary.js';
export { ENGAGEMENT_APPLICATION_ERRORS } from '../domain/errors/engagement-application-errors.js';
export { ENGAGEMENT_ERRORS } from '../domain/errors/engagement-errors.js';
export { ENGAGEMENT_RULE_ERRORS } from '../domain/errors/engagement-rule-errors.js';
export { ENGAGEMENT_EVENT_ERRORS } from '../domain/errors/engagement-event-errors.js';
export {
  ENGAGEMENT_AGGREGATE_OPERATION_CLASS_ID,
  ENGAGEMENT_AGGREGATE_OPERATION_RETENTION,
  createEngagementAggregateOperationRetention,
} from '../application/commands/retention.js';
export {
  ENGAGEMENT_CONSUMERS_NOT_BUILT,
  ENGAGEMENT_JOBS_BUILT,
  ENGAGEMENT_JOBS_NOT_BUILT,
} from '../application/commands/deferred.js';
export {
  CONSUMER_NEEDS_PERSON_ACTION,
  NOTICE_CONSUMERS,
  PREFERENCE_CHANGED_CONSUMER,
  REVIEW_REQUEST_CONSUMER,
} from '../application/commands/consumers.js';
export {
  ACCOUNT_SOURCE_DOMAIN,
  ERASURE_CONSUMERS,
  ERASURE_HARD_DELETE_ACTOR,
  resweepHorizonMs,
  type ErasurePassResult,
} from '../application/commands/erasure.js';
export {
  ENGINEERING_RETRY_SETTINGS_NAME,
  MAX_RETRY_ATTEMPTS,
  RETRY_DELIVERY_JOB,
  RETRY_DELIVERY_JOB_NAME,
  SEND_NOTIFICATION_JOB,
  SEND_NOTIFICATION_JOB_NAME,
  STALE_SENT_ACTION,
  backoffMs,
  validateDeliverySettings,
  type DeliveryRetryInput,
  type DeliveryRetrySettings,
  type EngagementJobSettings,
} from '../application/commands/jobs.js';
export {
  EVENT_OF_RECORD,
  NEEDS_PERSON_ACTION,
  NO_EVENT,
} from '../application/commands/outbox-sink.js';
export {
  PRIVACY_EXPORT_CONSUMER,
  PRIVACY_EXPORT_SECTION,
  PRIVACY_EXPORT_SECTION_FILE,
  type PrivacyExportSectionDeps,
} from '../application/commands/privacy-export-section.js';
export type { NoticeRecipientsPort } from '../application/ports/recipients.js';
export { LIST_LIMIT, type InboxPage } from '../application/queries/queries.js';
// G-ENG-005-3 D-4: the workflow health gauges `fixora-worker` samples (FIX-OBS-003 D6)
export {
  ENGAGEMENT_WORKFLOW_HEALTH_INSTRUMENTS,
  WORKFLOW_HEALTH_FAILURE_MESSAGE as ENGAGEMENT_WORKFLOW_HEALTH_FAILURE_MESSAGE,
  createWorkflowHealthSampler as createEngagementWorkflowHealthSampler,
  sampleWorkflowHealth as sampleEngagementWorkflowHealth,
} from '../application/queries/workflow-health.js';
export { NO_QUIET_HOURS_CONFIGURATION, PENDING_TRANSITION_SINK };
export {
  EMAIL_IDEMPOTENCY_PREFIX,
  emailIdempotencyKey,
  type DeliveryFactResult,
  type EmailDeliveryFactInput,
  type HandOffResult,
} from '../application/commands/email-channel.js';
export {
  EMAIL_SWITCH_ON,
  switchedOnInstant,
  type EmailSwitchOn,
} from '../domain/value-objects/email-switch.js';
export {
  EMAIL_CHANNEL_REASONS,
  type EmailChannelReason,
} from '../domain/value-objects/email-channel-reasons.js';
export type {
  DeliveryAddressPort,
  DeliveryAddressRequest,
  EmailChannel,
  EmailSendLimits,
  EmailSenderPort,
} from '../application/ports/email-channel.js';
export {
  NOTIFICATION_CATALOGUE,
  NOTIFICATION_TOPICS,
  PROMOTIONAL_CATALOGUE,
  type CatalogueEntry,
  type NotificationTopic,
  type PromotionalCatalogueEntry,
} from '../domain/value-objects/catalogue.js';
// FIX-ENG-007 D-4, D-12: the policy port and the promotional delivery mode a composition binds
export {
  NO_PROMOTIONAL_CONTACT_POLICY,
  type PromotionalContactPolicyPort,
  type PromotionalPolicyRequest,
} from '../application/ports/promotional-policy.js';
export {
  PROMOTIONAL_SWITCH_ON,
  promotionalDeliveryModeFrom,
  type PromotionalSwitchOn,
} from '../domain/value-objects/promotional-switch.js';
export {
  MARKETING_OPT_OUT_FORWARDED_ACTION,
  MARKETING_OPT_OUT_FORWARD_JOB,
  MARKETING_OPT_OUT_FORWARD_JOB_NAME,
  MARKETING_OPT_OUT_STALE_ACTION,
  MARKETING_UNSUBSCRIBE_REASON,
  UNSUBSCRIBE_APPLIED_ACTION,
  UNSUBSCRIBE_LINK_ACTOR,
  type UnsubscribeResult,
} from '../application/commands/unsubscribe.js';
export {
  MAX_UNSUBSCRIBE_LINK_LIFETIME_SECONDS,
  MAX_UNSUBSCRIBE_TOKEN_LENGTH,
  type UnsubscribeKeyring,
  issueUnsubscribeToken,
  readUnsubscribeKeyring,
  verifyUnsubscribeToken,
} from '../domain/value-objects/unsubscribe-token.js';
export type { MarketingOptOutPort } from '../application/ports/marketing-opt-out.js';
export type { UnsubscribeLinks } from '../application/ports/unsubscribe-links.js';
export { ENGAGEMENT_UNSUBSCRIBE_LINK_INVALID } from '../domain/errors/engagement-application-errors.js';
// FIX-VS-010 plan section 12: the delivery failure drill of a test environment
export {
  DELIVERY_DRILL_ACTION,
  DELIVERY_DRILL_ACTOR,
  DELIVERY_DRILL_REFUSALS,
  type DeliveryDrillData,
  type DeliveryDrillInput,
} from '../application/commands/delivery-drill.js';
export {
  deliveryDrillAllowedIn,
  deliveryDrillFrom,
  type DeliveryDrillSettings,
} from '../domain/value-objects/delivery-drill.js';
export type { PromotionalDeliveryMode } from '../domain/state-machines/delivery-rules.js';
export type {
  ContactFactsAnswer,
  ContactFactsPort,
  ContactFactsRequest,
} from '../application/ports/contact-facts.js';
export type { QuietHoursConfigurationPort } from '../application/ports/quiet-hours.js';
export type {
  NeedsPersonFlag,
  TransitionContext,
  TransitionSink,
} from '../application/ports/transition-sink.js';
export type {
  AttributeReferralInput,
  AttributionOutcome,
  AttributionResult,
  CommandResult,
  CreateNotificationInput,
  CreateReferralInput,
  MarkReferralSharedInput,
  DeliveryStatusInput,
  MarkReadData,
  NotificationCommandData,
  NotificationCommandInput,
  RequestReviewInput,
  SubmitReviewInput,
  SuppressionInput,
  TemplateVersionInput,
};
export type { CommandActor, SystemActor, UserActor } from '../application/commands/runtime.js';

export interface EngagementApplicationDeps {
  /** The request pool, for the queries and `deliverInApp`; each runs in its own transaction. */
  readonly database?: Pick<Database, 'transaction'>;
  readonly logger: Logger;
  readonly telemetry?: Telemetry;
  /** Customer & Identity on the decision pool; absent, every send fails closed (S6). */
  readonly contactFacts?: ContactFactsPort;
  /** Absent: `NO_QUIET_HOURS_CONFIGURATION` (OD-W7-10 open: every email send refused). */
  readonly quietHours?: QuietHoursConfigurationPort;
  /**
   * Required (FIX-ENG-004 D-3): the events of every command go through it, in the transaction of
   * the state change; a `TypeError` without it unless a test passes its own `transitions`.
   */
  readonly outbox?: Outbox;
  /** Test-only: a sink replacing the outbox writer. */
  readonly transitions?: TransitionSink;
  /** FIX-ENG-004 D-7: who a notice is for (the worker composes it on the decision pool). */
  readonly recipients?: NoticeRecipientsPort;
  /**
   * FIX-ENG-006 plan D-4: the email channel; absent (every deployable on main), the channel is off
   * and an `EMAIL` hand-off records `EMAIL_CHANNEL_OFF` without any call.
   */
  readonly emailChannel?: EmailChannel;
  /** FIX-ENG-006 plan D-10: Customer & Identity's verified address (decision pool). */
  readonly deliveryAddress?: DeliveryAddressPort;
  /** Test-only: a switch-on record other than `EMAIL_SWITCH_ON` (`null` on main). */
  readonly emailSwitchOn?: EmailSwitchOn | null;
  /** FIX-ENG-007 D-4 step 5: the policy port; absent, `NO_PROMOTIONAL_CONTACT_POLICY` (`null`). */
  readonly promotionalPolicy?: PromotionalContactPolicyPort;
  /**
   * FIX-ENG-007 D-12: the mode from `promotionalDeliveryModeFrom` (`ENGAGEMENT_PROMOTIONAL_DELIVERY`);
   * absent, `OFF`.
   */
  readonly promotionalDelivery?: PromotionalDeliveryMode;
  /**
   * FIX-ENG-007 D-10: the unsubscribe link's keyring and settings; absent, every unsubscribe request
   * is refused alike and no promotional email is handed off.
   */
  readonly unsubscribeLinks?: UnsubscribeLinks;
  /** FIX-ENG-007 D-11: Customer & Identity's `RecordMarketingOptOut` (decision pool; the worker). */
  readonly marketingOptOut?: MarketingOptOutPort;
  /**
   * FIX-VS-010 plan section 12: the drill from `deliveryDrillFrom`
   * (`ENGAGEMENT_DELIVERY_DRILL_RECIPIENT`); absent, it is off.
   */
  readonly deliveryDrill?: DeliveryDrillSettings;
  readonly clock?: () => Date;
  readonly newId?: () => string;
  /** Test-only: the system-actor registry; `SYSTEM_ACTORS` by default. */
  readonly systemActors?: SystemActorRegistry;
}

type Command<I, D> = (tx: Transaction, input: I) => Promise<CommandResult<D>>;

export interface EngagementApplication {
  readonly commands: {
    readonly createNotification: Command<CreateNotificationInput, NotificationCommandData>;
    readonly queueNotification: Command<NotificationCommandInput, NotificationCommandData>;
    readonly sendMessage: Command<NotificationCommandInput, NotificationCommandData>;
    readonly recordDeliveryStatus: Command<DeliveryStatusInput, NotificationCommandData>;
    readonly markNotificationRead: Command<NotificationCommandInput, MarkReadData>;
    readonly createTemplateVersion: Command<TemplateVersionInput, TemplateVersionDto>;
    readonly createSuppression: Command<SuppressionInput, SuppressionDto>;
    /** FIX-VS-010 plan section 12: one waiting in-app notice of the named test customer fails. */
    readonly failNotificationForDrill: Command<DeliveryDrillInput, DeliveryDrillData>;
    readonly requestReview: Command<RequestReviewInput, ReviewDto>;
    readonly submitReview: Command<SubmitReviewInput, ReviewDto>;
    /** FIX-ENG-008 D-1: the acting person's one referral; idempotent per person. */
    readonly createReferral: Command<CreateReferralInput, ReferralDto>;
    /** FIX-ENG-008 D-3: the acting person's client reports the share. */
    readonly markReferralShared: Command<MarkReferralSharedInput, ReferralDto>;
    /**
     * FIX-ENG-008 D-7: the attribution of a sign-up, run by a registered system actor (the consumer
     * of `USER_REGISTERED`); no route. A bad or unknown reference is a no-op, never a refusal.
     */
    readonly attributeReferral: (
      tx: Transaction,
      input: AttributeReferralInput,
    ) => Promise<AttributionResult>;
  };
  /** Each query runs in its own transaction on the composition database. */
  readonly queries: {
    readonly getNotifications: (
      userId: string,
      page?: { readonly limit?: number; readonly after?: string },
    ) => Promise<InboxPage>;
    readonly getUnreadNotificationCount: (
      userId: string,
    ) => Promise<{ readonly unread_count: number }>;
    readonly getDeliveryStatus: (notificationId: string) => Promise<DeliveryStatusDto>;
    readonly getReview: (userId: string, reviewId: string) => Promise<ReviewDto>;
    /** FIX-HO-014 P4-5: the acting person's own feedback request of one work order. */
    readonly getReviewForWorkOrder: (userId: string, workOrderId: string) => Promise<ReviewDto>;
    /** FIX-ENG-008 D-5: the acting person's own referral: reference, state, created at. */
    readonly getReferral: (userId: string) => Promise<ReferralDto>;
  };
  /**
   * Plan D-7, the in-app channel: `SendMessage` in one transaction, then, once it committed and only
   * if it handed an attempt to the channel, `RecordDeliveryStatus` with `DELIVERED` for that attempt
   * in a second. A withheld or replayed send returns as it is; a failure of the second transaction
   * leaves the notice `SENT` with an open attempt (FIX-ENG-004's stale-`SENT` check).
   */
  readonly deliverInApp: (
    input: Pick<NotificationCommandInput, 'actor' | 'operationId' | 'notificationId'>,
  ) => Promise<CommandResult<NotificationCommandData>>;
  /** The sink in use, so a composition test can pin it (D-14; OUTBOX since FIX-ENG-004 D-3). */
  readonly transitionSink: TransitionSink;
  /** FIX-ENG-004 D-10: RetryDelivery's two steps, the resend followed by the in-app answer. */
  readonly retryDelivery: {
    readonly decideFailed: (
      input: Pick<RetryStepInput, 'actor' | 'operationId' | 'notificationId' | 'retryPolicy'>,
    ) => Promise<CommandResult<NotificationCommandData>>;
    readonly resendInApp: (
      input: Pick<RetryStepInput, 'actor' | 'operationId' | 'notificationId' | 'retryPolicy'>,
    ) => Promise<CommandResult<NotificationCommandData>>;
  };
  /**
   * FIX-ENG-006 plan D-5: `SendMessage` in one transaction, then, only if it handed an `EMAIL`
   * attempt to the channel, the hand-off (address, spend claim, one provider call, the answer).
   */
  readonly deliverEmail: (
    input: Pick<NotificationCommandInput, 'actor' | 'operationId' | 'notificationId'>,
  ) => Promise<CommandResult<NotificationCommandData> & { readonly handOff?: HandOffResult }>;
  /**
   * FIX-ENG-006 plan D-8: `ProcessProviderDeliveryWebhook`, in the caller's (the webhook receipt's)
   * transaction.
   */
  readonly processEmailDeliveryWebhook: (
    tx: Transaction,
    input: EmailDeliveryFactInput,
  ) => Promise<DeliveryFactResult>;
  /**
   * FIX-ENG-007 D-10: `UnsubscribeFromMarketing`, in its own transaction (the route is anonymous and
   * has none), as the registered actor `engagement.unsubscribe-link`. Every refusal rejects with the
   * one `ENGAGEMENT_UNSUBSCRIBE_LINK_INVALID` and writes nothing.
   */
  readonly unsubscribeFromMarketing: (input: {
    readonly token: unknown;
  }) => Promise<{ readonly outcome: UnsubscribeResult }>;
  /** The runtime the worker's consumers and jobs run over (`createEngagementWorker`). */
  readonly runtime: EngagementRuntime;
}

function failMissingOutbox(): never {
  throw new TypeError(
    'composeEngagementApplication: outbox is required (FIX-ENG-004 D-3): events are written in the transaction of their state change',
  );
}

export function composeEngagementApplication(
  deps: EngagementApplicationDeps,
): EngagementApplication {
  const telemetry = deps.telemetry ?? NOOP_TELEMETRY;
  const newId = deps.newId ?? randomUUID;
  // a test registry also reaches the audit writer, so a suite's system actor is a registered one
  const audit = (tx: Transaction, input: AuditEventInput) =>
    recordAuditEvent(
      tx,
      input,
      deps.systemActors === undefined ? {} : { registry: deps.systemActors },
    );
  const sink =
    deps.transitions ??
    createOutboxTransitionSink({
      outbox: deps.outbox ?? failMissingOutbox(),
      readers: {
        notifications: notificationRepository,
        suppressions: suppressionRepository,
        reviews: reviewRepository,
        referrals: referralRepository,
        promotionalSends: promotionalSendRepository,
      },
      audit,
    });
  const runtime: EngagementRuntime = Object.freeze({
    notifications: notificationRepository,
    templates: templateRepository,
    suppressions: suppressionRepository,
    reviews: reviewRepository,
    referrals: referralRepository,
    operations: operationRepository,
    projection: preferenceProjectionRepository,
    erasures: erasureRepository,
    recipients: deps.recipients,
    contactFacts: deps.contactFacts,
    quietHours: deps.quietHours ?? NO_QUIET_HOURS_CONFIGURATION,
    emailChannel: deps.emailChannel,
    deliveryAddress: deps.deliveryAddress,
    emailSendClaims: emailSendClaimRepository,
    // FIX-ENG-006 D-12: the one narrowing read of the projection (switch-on-basis.ts)
    preferenceChangedAt: async (
      tx: Transaction,
      request: { readonly userId: string; readonly channel: 'EMAIL'; readonly topic: string },
    ) =>
      (await preferenceProjectionRepository.listPreferences(tx, request.userId)).find(
        (p) => p.channel === request.channel && p.topic === request.topic,
      )?.sourceOccurredAt ?? null,
    emailSwitchOn: deps.emailSwitchOn === undefined ? EMAIL_SWITCH_ON : deps.emailSwitchOn,
    promotionalSends: promotionalSendRepository,
    promotionalPolicy: deps.promotionalPolicy ?? NO_PROMOTIONAL_CONTACT_POLICY,
    promotionalDelivery: deps.promotionalDelivery ?? 'OFF',
    unsubscribeLinks: deps.unsubscribeLinks,
    marketingOptOuts: marketingOptOutRepository,
    marketingOptOut: deps.marketingOptOut,
    // FIX-ENG-007 D-10 (B16): the one refusing read of the projection (unsubscribe.ts)
    marketingEnabledSince: async (
      tx: Transaction,
      request: { readonly userId: string; readonly since: Date },
    ) =>
      (await preferenceProjectionRepository.listPreferences(tx, request.userId)).some(
        (p) =>
          p.topic === MARKETING_TOPIC &&
          p.enabled &&
          // the token's issue instant is whole seconds, rounded down: a change in that same second
          // is not "later", so the link the person holds still works
          p.sourceOccurredAt.getTime() > request.since.getTime() + 999,
      ),
    deliveryDrill: deps.deliveryDrill,
    transitions: sink,
    logger: deps.logger.child({ domain: 'engagement' }),
    counter: telemetry.counter(ENGAGEMENT_COMMANDS_COUNTER),
    audit,
    clock: deps.clock ?? (() => new Date()),
    systemActors: deps.systemActors ?? SYSTEM_ACTORS,
  });
  const commands: EngagementApplication['commands'] = Object.freeze({
    createNotification: (tx, input) => createNotificationCommand(runtime, tx, input),
    queueNotification: (tx, input) => queueNotificationCommand(runtime, tx, input),
    sendMessage: (tx, input) => sendMessageCommand(runtime, tx, input),
    recordDeliveryStatus: (tx, input) => recordDeliveryStatusCommand(runtime, tx, input),
    markNotificationRead: (tx, input) => markNotificationReadCommand(runtime, tx, input),
    createTemplateVersion: (tx, input) => createTemplateVersionCommand(runtime, tx, input),
    createSuppression: (tx, input) => createSuppressionCommand(runtime, tx, input),
    failNotificationForDrill: (tx, input) => failNotificationForDrillCommand(runtime, tx, input),
    requestReview: (tx, input) => requestReviewCommand(runtime, tx, input),
    submitReview: (tx, input) => submitReviewCommand(runtime, tx, input),
    createReferral: (tx, input) => createReferralCommand(runtime, tx, input),
    markReferralShared: (tx, input) => markReferralSharedCommand(runtime, tx, input),
    attributeReferral: (tx, input) => attributeReferralCommand(runtime, tx, input),
  });
  const read = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> => {
    if (deps.database === undefined) {
      return Promise.reject(new Error('an Engagement query needs the composition database'));
    }
    return deps.database.transaction(work);
  };
  const queries: EngagementApplication['queries'] = Object.freeze({
    getNotifications: (userId, page) => read((tx) => getNotifications(runtime, tx, userId, page)),
    getUnreadNotificationCount: (userId) =>
      read((tx) => getUnreadNotificationCount(runtime, tx, userId)),
    getDeliveryStatus: (id) => read((tx) => getDeliveryStatus(runtime, tx, id)),
    getReview: (userId, reviewId) => read((tx) => getReview(runtime, tx, userId, reviewId)),
    getReviewForWorkOrder: (userId, workOrderId) =>
      read((tx) => getReviewForWorkOrder(runtime, tx, userId, workOrderId)),
    getReferral: (userId) => read((tx) => getReferral(runtime, tx, userId)),
  });
  // the in-app channel's answer follows the commit of the move into SENT (FIX-ENG-003 m1): the inbox
  // now holds the notice; a failure here leaves SENT with an open attempt (the stale-SENT check)
  const answerInApp = async (
    input: { readonly actor: unknown; readonly notificationId: unknown },
    sent: CommandResult<NotificationCommandData>,
  ): Promise<CommandResult<NotificationCommandData>> => {
    const attemptId = sent.data.delivery_attempt_id;
    if (sent.outcome !== 'changed' || attemptId === undefined) return sent;
    if (sent.data.notification.channel !== 'IN_APP') return sent;
    return read((tx) =>
      recordDeliveryStatusCommand(runtime, tx, {
        actor: input.actor,
        operationId: newId(),
        notificationId: input.notificationId,
        deliveryAttemptId: attemptId,
        outcome: 'DELIVERED',
      }),
    );
  };
  const deliverInApp: EngagementApplication['deliverInApp'] = async (input) =>
    answerInApp(input, await read((tx) => sendMessageCommand(runtime, tx, input)));
  const retryDelivery: EngagementApplication['retryDelivery'] = Object.freeze({
    decideFailed: (input) => read((tx) => decideFailedNotificationCommand(runtime, tx, input)),
    resendInApp: async (input) =>
      answerInApp(input, await read((tx) => retryNotificationCommand(runtime, tx, input))),
  });
  const deliverEmail: EngagementApplication['deliverEmail'] = async (input) => {
    const sent = await read((tx) => sendMessageCommand(runtime, tx, input));
    const attemptId = sent.data.delivery_attempt_id;
    if (sent.outcome !== 'changed' || attemptId === undefined) return sent;
    if (sent.data.notification.channel !== 'EMAIL' || deps.database === undefined) return sent;
    const handOff = await handOffEmail(runtime, deps.database, {
      actor: input.actor,
      notificationId: sent.aggregateId,
      deliveryAttemptId: attemptId,
    });
    return Object.freeze({ ...sent, handOff });
  };
  return Object.freeze({
    commands,
    queries,
    deliverInApp,
    deliverEmail,
    processEmailDeliveryWebhook: (tx: Transaction, input: EmailDeliveryFactInput) =>
      processEmailDeliveryFact(runtime, tx, input),
    transitionSink: sink,
    retryDelivery,
    unsubscribeFromMarketing: (input: { readonly token: unknown }) => {
      const entry = runtime.systemActors.entries.find((e) => e.key === UNSUBSCRIBE_LINK_ACTOR);
      if (entry === undefined) {
        return Promise.reject(
          new TypeError(`${UNSUBSCRIBE_LINK_ACTOR}: no registered system actor`),
        );
      }
      // section 9: a request that does not verify opens no transaction and takes no connection
      try {
        refuseUnverifiedUnsubscribeToken(runtime, input.token);
      } catch (error) {
        return Promise.reject(error instanceof Error ? error : new Error('refused'));
      }
      return read((tx) =>
        unsubscribeFromMarketingCommand(runtime, tx, {
          actor: { type: 'system', id: entry.actor_id },
          token: input.token,
        }),
      );
    },
    runtime,
  });
}

/**
 * Customer & Identity's contact facts in Engagement's vocabulary (FIX-ENG-002 D-5, moved here by
 * FIX-ENG-004 D-16 so `fixora-api` and `fixora-worker` use one mapping): the reader is Customer &
 * Identity's `getContactFacts`, typed structurally (no domain imports another domain's package).
 * Engagement's channels are its own (`IN_APP`, `EMAIL`); Customer & Identity keys a preference by a
 * free channel key (`0006`): the mapping is fixed here and nowhere else.
 */
export const IDENTITY_CHANNEL_KEYS = Object.freeze({ IN_APP: 'in_app', EMAIL: 'email' } as const);

export interface ContactFactsReader {
  getContactFacts(
    userId: string,
    request: { readonly channel: string; readonly topic: string },
  ): Promise<{ readonly consent: string; readonly preference: string }>;
}

export function createContactFactsAdapter(reader: ContactFactsReader): ContactFactsPort {
  return Object.freeze({
    async contactFacts(request: Parameters<ContactFactsPort['contactFacts']>[0]) {
      const channel = IDENTITY_CHANNEL_KEYS[request.channel];
      const view = await reader.getContactFacts(request.userId, { channel, topic: request.topic });
      return Object.freeze({ consent: view.consent, preference: view.preference });
    },
  });
}

/**
 * Customer & Identity's `GetDeliveryAddress` in Engagement's vocabulary (FIX-ENG-006 plan D-10;
 * FIX-ID-008 hand-off H-1): the facade reader is typed structurally. Only `EMAIL` is mapped; the
 * answer's `address` is passed on as it is and never kept.
 */
export interface DeliveryAddressReader {
  getDeliveryAddress(
    actor: { readonly type: 'system'; readonly id: string },
    userId: string,
    request: { readonly channel: string },
  ): Promise<{ readonly address: string | null }>;
}

export function createDeliveryAddressAdapter(reader: DeliveryAddressReader): DeliveryAddressPort {
  return Object.freeze({
    async deliveryAddress(request: Parameters<DeliveryAddressPort['deliveryAddress']>[0]) {
      const view = await reader.getDeliveryAddress(request.actor, request.userId, {
        channel: IDENTITY_CHANNEL_KEYS[request.channel],
      });
      return view.address;
    },
  });
}

/**
 * Customer & Identity's `RecordMarketingOptOut` in Engagement's vocabulary (FIX-ENG-007 plan D-11,
 * hand-off H-4 item 3): the facade reader is typed structurally and called on the decision pool.
 */
export interface MarketingOptOutRecorder {
  recordMarketingOptOut(
    actor: { readonly type: 'system'; readonly id: string },
    userId: string,
    request: { readonly operationId: string; readonly occurredAt: Date },
  ): Promise<unknown>;
}

export function createMarketingOptOutAdapter(
  recorder: MarketingOptOutRecorder,
): MarketingOptOutPort {
  return Object.freeze({
    recordMarketingOptOut: (request: Parameters<MarketingOptOutPort['recordMarketingOptOut']>[0]) =>
      recorder.recordMarketingOptOut(request.actor, request.userId, {
        operationId: request.operationId,
        occurredAt: request.requestedAt,
      }),
  });
}

export interface EngagementWorkerOptions extends Omit<EngagementApplicationDeps, 'database'> {
  /** The worker's database: the jobs' transactions. */
  readonly database: Pick<Database, 'transaction'>;
  /** Validated engineering settings of the two jobs (`validateDeliverySettings`). */
  readonly jobs: EngagementJobSettings;
  readonly retry: DeliveryRetrySettings;
}

export interface EngagementWorker {
  /** The six notice consumers and the preference projection's (D-6, D-7). */
  readonly consumers: readonly EventConsumer[];
  /** The four erasure consumers (D-12). */
  readonly erasureConsumers: readonly EventConsumer[];
  /** The export section's consumer, composed where the export runs (D-11). */
  readonly privacyExportConsumer: (deps: PrivacyExportSectionDeps) => EventConsumer;
  readonly sendNotificationJob: ScheduledJob;
  readonly retryDeliveryJob: ScheduledJob;
  /** FIX-ENG-007 D-11: forwards each unsubscribe link's opt-out to Customer & Identity, once. */
  readonly marketingOptOutForwardJob: ScheduledJob;
  /** ADR-0017 phase 3, exposed and not scheduled (D-12; the runbook's step 2). */
  readonly runErasureHardDeletePass: (options: {
    readonly batchSize: number;
  }) => Promise<ErasurePassResult>;
}

/** The Engagement side of `fixora-worker` (FIX-ENG-004 D-16) over one application composition. */
export function createEngagementWorker(options: EngagementWorkerOptions): EngagementWorker {
  const application = composeEngagementApplication(options);
  const { runtime } = application;
  const jobDeps = {
    runtime,
    database: options.database,
    settings: options.jobs,
    retry: options.retry,
    deliverInApp: application.deliverInApp,
    deliverEmail: application.deliverEmail,
    resendInApp: application.retryDelivery.resendInApp,
    decideFailed: application.retryDelivery.decideFailed,
  };
  return Object.freeze({
    consumers: createEngagementConsumers(runtime),
    erasureConsumers: createErasureConsumers(runtime),
    privacyExportConsumer: (deps: PrivacyExportSectionDeps) =>
      createPrivacyExportConsumer(runtime, deps),
    sendNotificationJob: createSendNotificationJob(jobDeps),
    retryDeliveryJob: createRetryDeliveryJob(jobDeps),
    marketingOptOutForwardJob: createMarketingOptOutForwardJob({
      runtime,
      database: options.database,
      settings: options.jobs,
      // the engineering age after which an open step is surfaced for a person (FIX-ENG-004 D-8)
      staleAfterMs: options.retry.staleSentAfterMs,
    }),
    runErasureHardDeletePass: (pass: { readonly batchSize: number }) =>
      runErasureHardDeletePass(runtime, options.database, pass),
  });
}
