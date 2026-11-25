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
import { NOOP_TELEMETRY, type Logger, type Telemetry } from '@fixora/platform-observability';

import type {
  DeliveryStatusDto,
  ReviewDto,
  SuppressionDto,
  TemplateVersionDto,
} from '../domain/aggregates/dto.js';
import {
  type CreateNotificationInput,
  type DeliveryStatusInput,
  type MarkReadData,
  type NotificationCommandData,
  type NotificationCommandInput,
  createNotificationCommand,
  markNotificationReadCommand,
  queueNotificationCommand,
  recordDeliveryStatusCommand,
  sendMessageCommand,
} from '../application/commands/notification-commands.js';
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
import type { ContactFactsPort } from '../application/ports/contact-facts.js';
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
  getReview,
  getUnreadNotificationCount,
} from '../application/queries/queries.js';
import { notificationRepository } from '../infrastructure/repositories/notification-repository.js';
import { operationRepository } from '../infrastructure/repositories/operation-repository.js';
import { reviewRepository } from '../infrastructure/repositories/review-repository.js';
import { suppressionRepository } from '../infrastructure/repositories/suppression-repository.js';
import { templateRepository } from '../infrastructure/repositories/template-repository.js';

export {
  ENGAGEMENT_PERMISSIONS,
  MESSAGE_TEMPLATE_VERSION_CREATE,
  NOTIFICATION_DELIVERY_STATUS_READ,
  NOTIFICATION_MARK_READ,
  NOTIFICATION_READ,
  SUPPRESSION_CREATE,
  type EngagementPermission,
} from '../application/commands/permissions.js';
export { ENGAGEMENT_APPLICATION_ERRORS } from '../domain/errors/engagement-application-errors.js';
export { ENGAGEMENT_ERRORS } from '../domain/errors/engagement-errors.js';
export { ENGAGEMENT_RULE_ERRORS } from '../domain/errors/engagement-rule-errors.js';
export { LIST_LIMIT, type InboxPage } from '../application/queries/queries.js';
export { NO_QUIET_HOURS_CONFIGURATION, PENDING_TRANSITION_SINK };
export {
  NOTIFICATION_CATALOGUE,
  NOTIFICATION_TOPICS,
  type CatalogueEntry,
  type NotificationTopic,
} from '../domain/value-objects/catalogue.js';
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
  CommandResult,
  CreateNotificationInput,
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
  /** The pending sink until FIX-ENG-004 (D-14); a test may pass a recording one. */
  readonly transitions?: TransitionSink;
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
    readonly requestReview: Command<RequestReviewInput, ReviewDto>;
    readonly submitReview: (tx: Transaction, input: SubmitReviewInput) => Promise<never>;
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
  /** The sink in use, so a composition test can pin it (D-14). */
  readonly transitionSink: TransitionSink;
}

export function composeEngagementApplication(
  deps: EngagementApplicationDeps,
): EngagementApplication {
  const telemetry = deps.telemetry ?? NOOP_TELEMETRY;
  const sink = deps.transitions ?? PENDING_TRANSITION_SINK;
  const newId = deps.newId ?? randomUUID;
  const runtime: EngagementRuntime = Object.freeze({
    notifications: notificationRepository,
    templates: templateRepository,
    suppressions: suppressionRepository,
    reviews: reviewRepository,
    operations: operationRepository,
    contactFacts: deps.contactFacts,
    quietHours: deps.quietHours ?? NO_QUIET_HOURS_CONFIGURATION,
    transitions: sink,
    logger: deps.logger.child({ domain: 'engagement' }),
    counter: telemetry.counter(ENGAGEMENT_COMMANDS_COUNTER),
    // a test registry also reaches the audit writer, so a suite's system actor is a registered one
    audit: (tx: Transaction, input: AuditEventInput) =>
      recordAuditEvent(
        tx,
        input,
        deps.systemActors === undefined ? {} : { registry: deps.systemActors },
      ),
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
    requestReview: (tx, input) => requestReviewCommand(runtime, tx, input),
    submitReview: (tx, input) => submitReviewCommand(runtime, tx, input),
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
  });
  const deliverInApp: EngagementApplication['deliverInApp'] = async (input) => {
    const sent = await read((tx) => sendMessageCommand(runtime, tx, input));
    const attemptId = sent.data.delivery_attempt_id;
    if (sent.outcome !== 'changed' || attemptId === undefined) return sent;
    if (sent.data.notification.channel !== 'IN_APP') return sent;
    // the channel's answer follows the commit (FIX-ENG-003 m1): the inbox now holds the notice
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
  return Object.freeze({ commands, queries, deliverInApp, transitionSink: sink });
}
