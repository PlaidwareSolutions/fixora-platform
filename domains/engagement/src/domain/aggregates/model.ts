import type { Transaction } from '@fixora/platform-database';

import type { FinalReason } from '../state-machines/common.js';
import type {
  CampaignSendOutcome,
  DeliveryChannel,
  FeedbackAnswers,
  MessageClass,
  NotificationState,
  OperationAggregate,
  ReferralState,
  ReviewState,
  SuppressionScope,
} from '../value-objects/vocabulary.js';

/**
 * The aggregates and repository interfaces of Engagement (FIX-ENG-001 decisions D-1 to D-16).
 * Domain-private: `contracts/public.ts` exports vocabularies only. Every repository method takes
 * the caller's `Transaction` and opens none; a call outside one is a `TypeError`. The repositories
 * write no audit row and no event, evaluate no policy, read no consent and decide no state move:
 * commands do (FIX-ENG-002, FIX-ENG-003, FIX-ENG-004). A root save is a compare-and-set on
 * `version`, and EVERY child write (a template version; a delivery attempt and its result) compares
 * and bumps its root's version in the same transaction, so it is written only under the version the
 * command read (the FIX-SVC-001 review M2 lesson). An unknown root is its own not-found error.
 *
 * Ids of other domains (users, work orders, related records, events) are opaque lower-case uuids:
 * no repository reads another schema. No contact address exists anywhere here (outline G-5).
 */

// message template aggregate: the root and its immutable versions (decision D-5) ---------------

export interface MessageTemplate {
  readonly id: string;
  readonly templateKey: string;
  readonly channel: DeliveryChannel;
  /** FIX-ENG-007 D-2: written once with the template. */
  readonly messageClass: MessageClass;
  readonly version: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface NewMessageTemplate {
  readonly id?: string;
  /** An opaque code; no catalogue is seeded (OD-W7-18 is FIX-ENG-002's). */
  readonly templateKey: string;
  readonly channel: DeliveryChannel;
  /** FIX-ENG-007 D-2: `TRANSACTIONAL` when absent. */
  readonly messageClass?: MessageClass;
}

export interface TemplateVersion {
  readonly id: string;
  readonly messageTemplateId: string;
  readonly channel: DeliveryChannel;
  readonly versionNumber: number;
  readonly subjectText: string | null;
  readonly bodyText: string;
  readonly createdAt: Date;
}

/** Numbered by the repository as the next version of the template; never changed afterwards. */
export interface NewTemplateVersion {
  readonly id?: string;
  /** One line, Fixora-authored (counsel approves wording before real users, OD-W7-13). */
  readonly subjectText?: string | null;
  readonly bodyText: string;
}

export interface AppendedTemplateVersion {
  readonly templateVersion: TemplateVersion;
  /** The template's version after the append. */
  readonly messageTemplateVersion: number;
}

export interface TemplateRepository {
  createTemplate(tx: Transaction, input: NewMessageTemplate): Promise<MessageTemplate>;
  loadTemplate(tx: Transaction, id: string): Promise<MessageTemplate | undefined>;
  findTemplate(
    tx: Transaction,
    templateKey: string,
    channel: DeliveryChannel,
  ): Promise<MessageTemplate | undefined>;
  /** Under the template's expected version: a stale version is `VERSION_CONFLICT` and writes nothing. */
  appendTemplateVersion(
    tx: Transaction,
    messageTemplateId: string,
    expectedVersion: number,
    input: NewTemplateVersion,
  ): Promise<AppendedTemplateVersion>;
  loadTemplateVersion(tx: Transaction, id: string): Promise<TemplateVersion | undefined>;
  listTemplateVersions(
    tx: Transaction,
    messageTemplateId: string,
  ): Promise<readonly TemplateVersion[]>;
}

// notification aggregate: the root and its delivery attempts (decisions D-6, D-7) --------------

export interface Notification {
  readonly id: string;
  readonly recipientUserId: string;
  readonly notificationType: string;
  readonly channel: DeliveryChannel;
  readonly templateVersionId: string;
  readonly relatedRecordType: string | null;
  readonly relatedRecordId: string | null;
  readonly sourceEventId: string | null;
  readonly state: NotificationState;
  readonly stateChangedAt: Date;
  /**
   * FIX-ENG-002 D-9: when the recipient marked the delivered in-app notice read; written once, only
   * on a `DELIVERED` notice, never cleared (migration `engagement-notification-read`).
   */
  readonly readAt: Date | null;
  /** FIX-ENG-004 D-8: when and why the first send was withheld (written once, while QUEUED). */
  readonly withheldAt: Date | null;
  readonly withheldReason: string | null;
  /** Review m-1: when a stale SENT notice was surfaced for a person (written once). */
  readonly staleFlaggedAt: Date | null;
  /** FIX-ENG-007 D-2: the notice's class, equal to its template's (written once). */
  readonly messageClass: MessageClass;
  /** FIX-ENG-007 D-6: why it ended `FAILED_FINAL`, written with that move (null before 0136). */
  readonly finalReason: FinalReason | null;
  readonly version: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface NewNotification {
  readonly id?: string;
  /** A Customer & Identity user: never an address. */
  readonly recipientUserId: string;
  /** An opaque code; the catalogue is FIX-ENG-002's (OD-W7-18). */
  readonly notificationType: string;
  readonly channel: DeliveryChannel;
  /** A version of a template on the same channel (invariant 4; the database holds it). */
  readonly templateVersionId: string;
  /** The record the notice is about: both or neither. */
  readonly relatedRecordType?: string | null;
  readonly relatedRecordId?: string | null;
  /** One notice per event, recipient, type and channel (decision D-6). */
  readonly sourceEventId?: string | null;
  /** FIX-ENG-007 D-2: `TRANSACTIONAL` when absent; the template's own class. */
  readonly messageClass?: MessageClass;
}

/**
 * A save compares `version` and bumps it. Only the state moves; which moves are legal is
 * FIX-ENG-003's, and a save takes only a change one of its operations returned (decision D-2).
 */
export interface NotificationChange {
  readonly id: string;
  readonly state: NotificationState;
  readonly version: number;
  /** FIX-ENG-007 D-6: present exactly on a move into `FAILED_FINAL`. */
  readonly finalReason?: FinalReason;
}

export interface DeliveryAttempt {
  readonly id: string;
  readonly notificationId: string;
  readonly attemptNumber: number;
  readonly attemptedAt: Date;
  readonly providerReference: string | null;
  readonly outcomeCode: string | null;
  readonly outcomeRecordedAt: Date | null;
  readonly createdAt: Date;
}

/** Numbered by the repository as the next attempt of the notification. */
export interface NewDeliveryAttempt {
  readonly id?: string;
  readonly attemptedAt: Date;
}

/** Each result column is written once (decision D-7). */
export interface DeliveryOutcome {
  readonly deliveryAttemptId: string;
  /** An opaque code: the outcome vocabulary is FIX-ENG-003 and FIX-ENG-006's. */
  readonly outcomeCode: string;
  readonly outcomeRecordedAt: Date;
  /** Opaque adapter metadata (invariant 5); omitted or null keeps what is stored. */
  readonly providerReference?: string | null;
}

export interface NotificationChildWrite<T> {
  readonly deliveryAttempt: T;
  /** The notification's version after the write. */
  readonly notificationVersion: number;
}

/** The outcome of an idempotent create for an event: the notice created now, or the one created before. */
export interface NotificationForEvent {
  readonly created: boolean;
  readonly notification: Notification;
}

/** One delivered in-app notice of the inbox with the template version it renders (FIX-ENG-002). */
export interface InboxEntry {
  readonly notification: Notification;
  readonly subjectText: string | null;
  readonly bodyText: string;
}

export interface InboxPageRequest {
  readonly recipientUserId: string;
  /** At most this many entries (the caller bounds it). */
  readonly limit: number;
  /** The id of the last entry of the previous page. */
  readonly after?: string;
}

export interface NotificationRepository {
  createNotification(tx: Transaction, input: NewNotification): Promise<Notification>;
  /**
   * The idempotent create a consumer uses (review m2): `sourceEventId` is required; a replay of the
   * same event, recipient, type and channel inserts nothing, never aborts the transaction, and
   * returns the notice already created with `created: false`.
   */
  createNotificationForEvent(
    tx: Transaction,
    input: NewNotification & { readonly sourceEventId: string },
  ): Promise<NotificationForEvent>;
  loadNotification(tx: Transaction, id: string): Promise<Notification | undefined>;
  saveNotification(tx: Transaction, change: NotificationChange): Promise<Notification>;
  appendDeliveryAttempt(
    tx: Transaction,
    notificationId: string,
    expectedVersion: number,
    input: NewDeliveryAttempt,
  ): Promise<NotificationChildWrite<DeliveryAttempt>>;
  recordDeliveryOutcome(
    tx: Transaction,
    notificationId: string,
    expectedVersion: number,
    input: DeliveryOutcome,
  ): Promise<NotificationChildWrite<DeliveryAttempt>>;
  listDeliveryAttempts(
    tx: Transaction,
    notificationId: string,
  ): Promise<readonly DeliveryAttempt[]>;
  /**
   * FIX-ENG-002 (A-3): the recipient's delivered in-app notices, newest first (created, then id),
   * one keyset page, each with its template version's wording, in one statement. `undefined` when
   * `after` is not one of the recipient's delivered in-app notices.
   */
  listInbox(tx: Transaction, page: InboxPageRequest): Promise<readonly InboxEntry[] | undefined>;
  /** FIX-ENG-002 (A-3): how many of the recipient's delivered in-app notices are unread. */
  countUnread(tx: Transaction, recipientUserId: string): Promise<number>;
  /**
   * FIX-ENG-002 D-9: writes `readAt` once under the expected version (compare-and-set, bumped). A
   * stale version is `VERSION_CONFLICT` and writes nothing; the database refuses a second write and a
   * notice that is not `DELIVERED`.
   */
  markNotificationRead(
    tx: Transaction,
    id: string,
    expectedVersion: number,
    readAt: Date,
  ): Promise<Notification>;
  /** FIX-ENG-004 D-8: the withheld mark, once, under the version (compare and bump). */
  markNotificationWithheld(
    tx: Transaction,
    id: string,
    expectedVersion: number,
    input: { readonly reason: string; readonly withheldAt: Date },
  ): Promise<Notification>;
  /**
   * FIX-ENG-004 D-9, D-10: up to `limit` notices in `state`, oldest state change first. In the
   * sending state only notices never withheld are listed (D-8).
   */
  listNotificationsInState(
    tx: Transaction,
    state: NotificationState,
    limit: number,
  ): Promise<readonly Notification[]>;
  /**
   * FIX-VS-010 plan section 12: the notices of one person, type, record and channel that wait in
   * `state` and were never withheld, oldest first. At most two: the drill acts on exactly one and
   * only needs to know that there is more.
   */
  findWaitingNotices(
    tx: Transaction,
    match: {
      readonly state: NotificationState;
      readonly channel: DeliveryChannel;
      readonly recipientUserId: string;
      readonly notificationType: string;
      readonly relatedRecordId: string;
    },
  ): Promise<readonly Notification[]>;
  /**
   * Review m-1: marks a stale notice surfaced, once (compare-and-bump on the mark itself);
   * `false` when it was already marked or is no longer in `state`.
   */
  markStaleFlagged(
    tx: Transaction,
    id: string,
    state: NotificationState,
    flaggedAt: Date,
  ): Promise<boolean>;
  /**
   * FIX-ENG-006 plan D-6: writes the provider's message id once on an attempt that has none, under
   * the notification's expected version (compared and bumped). No outcome is written: the attempt
   * stays open until the provider's delivery fact. Adapter metadata only (invariant 5).
   */
  recordProviderReference(
    tx: Transaction,
    notificationId: string,
    expectedVersion: number,
    input: { readonly deliveryAttemptId: string; readonly providerReference: string },
  ): Promise<NotificationChildWrite<DeliveryAttempt>>;
  /**
   * FIX-ENG-006 plan D-8: the `EMAIL` notifications whose attempt holds this provider reference,
   * each with that attempt (the delivery webhook's join; the reference is not unique by schema).
   */
  findEmailAttemptsByProviderReference(
    tx: Transaction,
    providerReference: string,
  ): Promise<readonly { readonly notification: Notification; readonly attempt: DeliveryAttempt }[]>;
  /**
   * FIX-ENG-004 D-9: notices in `state` never marked stale whose latest attempt is open and was made
   * at or before `before`.
   */
  listStaleOpenAttempts(
    tx: Transaction,
    state: NotificationState,
    before: Date,
    limit: number,
  ): Promise<readonly { readonly notification: Notification; readonly attempt: DeliveryAttempt }[]>;
  /**
   * G-ENG-005-3 D-3: the notices waiting for a person, by channel, in one statement: `FAILED_FINAL`
   * (oldest by its state change) and `NEEDS_PERSON` (a `SENT` notice whose latest attempt holds an
   * answer that can never be mapped; oldest by that answer). A channel with none has no row.
   */
  readNotificationHealth(tx: Transaction): Promise<readonly NotificationHealthRow[]>;
}

/** G-ENG-005-3: a backlog in which a notice waits for a person (OD-W7-19, OD-ENG-003-01). */
export type NotificationHealthBacklog = 'FAILED_FINAL' | 'NEEDS_PERSON';

export interface NotificationHealthRow {
  readonly backlog: NotificationHealthBacklog;
  readonly channel: DeliveryChannel;
  readonly count: number;
  /** The oldest notice's instant of entering the backlog. */
  readonly oldestAt: Date;
}

// review aggregate (decision D-11) -------------------------------------------------------------

export interface Review {
  readonly id: string;
  readonly workOrderId: string;
  readonly requestedOfUserId: string;
  readonly requestedAt: Date;
  readonly state: ReviewState;
  readonly stateChangedAt: Date;
  readonly submittedAt: Date | null;
  /** FIX-HO-014 P4-2: the five answers, all `null` until the submission writes them once. */
  readonly answers: FeedbackAnswers;
  readonly version: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** One request per job (OD-W7-06 option A): a second is `ENGAGEMENT_REVIEW_ALREADY_REQUESTED`. */
export interface NewReview {
  readonly id?: string;
  /** The Service Execution work order: the job, by reference. */
  readonly workOrderId: string;
  readonly requestedOfUserId: string;
  readonly requestedAt: Date;
}

/**
 * `submittedAt` is present exactly when the state is `SUBMITTED` and is written once. A save takes
 * only a change a FIX-ENG-003 operation returned (decision D-2).
 */
export interface ReviewChange {
  readonly id: string;
  readonly state: ReviewState;
  readonly submittedAt: Date | null;
  /** FIX-HO-014 P4-2: written with the submission, once. */
  readonly answers: FeedbackAnswers;
  readonly version: number;
}

export interface ReviewRepository {
  createReview(tx: Transaction, input: NewReview): Promise<Review>;
  loadReview(tx: Transaction, id: string): Promise<Review | undefined>;
  findReviewByWorkOrder(tx: Transaction, workOrderId: string): Promise<Review | undefined>;
  saveReview(tx: Transaction, change: ReviewChange): Promise<Review>;
}

// referral aggregate (FIX-ENG-008 plan D-1 to D-5) ----------------------------------------------

/**
 * A homeowner's share link (OD-W9-09 option B): one per referrer, with an opaque reference a
 * neighbour's sign-up may carry. It names the referrer by reference only and never a referred
 * person; `sharedAt` and `attributedAt` are each written once.
 */
export interface Referral {
  readonly id: string;
  readonly referrerUserId: string;
  /** The share reference (D-2): 27 base64url characters, issued once, never a credential. */
  readonly reference: string;
  readonly state: ReferralState;
  readonly sharedAt: Date | null;
  readonly attributedAt: Date | null;
  readonly version: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface NewReferral {
  readonly id?: string;
  readonly referrerUserId: string;
  readonly reference: string;
  readonly createdAt: Date;
}

/** A save takes only a change a FIX-ENG-008 operation returned (FIX-ENG-003 D-2). */
export interface ReferralChange {
  readonly id: string;
  readonly state: ReferralState;
  readonly sharedAt: Date | null;
  readonly attributedAt: Date | null;
  readonly version: number;
}

/** One attributed sign-up (D-4): append-only, one per referred person, first reference wins. */
export interface NewReferralAttribution {
  readonly referralId: string;
  readonly referredUserId: string;
  /** The `USER_REGISTERED` event the attribution follows; a replay records nothing. */
  readonly sourceEventId: string;
  readonly attributedAt: Date;
}

export interface ReferralRepository {
  /**
   * Inserts the referrer's one referral, or returns the one that exists (`created: false`); two
   * concurrent creations leave one row (D-1).
   */
  createReferral(
    tx: Transaction,
    input: NewReferral,
  ): Promise<{ readonly created: boolean; readonly referral: Referral }>;
  loadReferral(tx: Transaction, id: string): Promise<Referral | undefined>;
  findReferralByReferrer(tx: Transaction, referrerUserId: string): Promise<Referral | undefined>;
  /** Locks and reads the referral a reference names (`FOR UPDATE`), for the attribution. */
  lockReferralByReference(tx: Transaction, reference: string): Promise<Referral | undefined>;
  saveReferral(tx: Transaction, change: ReferralChange): Promise<Referral>;
  /**
   * Appends one attribution; `recorded: false` when the person already has one or the event was
   * already applied (nothing is written).
   */
  recordAttribution(
    tx: Transaction,
    input: NewReferralAttribution,
  ): Promise<{ readonly recorded: boolean }>;
}

// suppression (immutable record, decision D-10) ------------------------------------------------

export interface Suppression {
  readonly id: string;
  readonly userId: string;
  readonly channel: DeliveryChannel;
  readonly reasonCode: string;
  /** FIX-ENG-007 D-9: `ALL` stops every notice on the channel, `MARKETING` promotional ones only. */
  readonly scope: SuppressionScope;
  readonly effectiveAt: Date;
  readonly createdAt: Date;
}

export interface NewSuppression {
  readonly id?: string;
  /** By user reference and channel, never an address (OD-W7-14, FIX-ID-008). */
  readonly userId: string;
  readonly channel: DeliveryChannel;
  /** An opaque code; no list is seeded. */
  readonly reasonCode: string;
  /** FIX-ENG-007 D-9: `ALL` when absent (every writer before the unsubscribe link). */
  readonly scope?: SuppressionScope;
  readonly effectiveAt: Date;
}

export interface SuppressionRepository {
  createSuppression(tx: Transaction, input: NewSuppression): Promise<Suppression>;
  listSuppressions(tx: Transaction, userId: string): Promise<readonly Suppression[]>;
  /** FIX-ENG-004 D-2: the saved row the outbox writer announces. */
  loadSuppression(tx: Transaction, id: string): Promise<Suppression | undefined>;
}

// promotional send (FIX-ENG-007 plan D-5, D-6) -------------------------------------------------

/** One Growth send request as Engagement delivers it; a record of the `Notification` aggregate. */
export interface PromotionalSend {
  readonly id: string;
  readonly campaignRecipientId: string;
  readonly sourceEventId: string;
  readonly campaignId: string;
  readonly campaignRunId: string;
  readonly recipientUserId: string;
  readonly campaignType: string;
  readonly createdAt: Date;
  readonly settledAt: Date | null;
  readonly settledOutcome: CampaignSendOutcome | null;
}

export interface NewPromotionalSend {
  readonly id?: string;
  readonly campaignRecipientId: string;
  readonly sourceEventId: string;
  readonly campaignId: string;
  readonly campaignRunId: string;
  readonly recipientUserId: string;
  readonly campaignType: string;
}

export interface PromotionalSendRepository {
  /**
   * D-3: inserts the send unless one exists for the campaign recipient (or the event); a replay or a
   * second event for the same recipient inserts nothing, never aborts the transaction, and answers
   * `created: false` with the row already there.
   */
  recordSend(
    tx: Transaction,
    input: NewPromotionalSend,
  ): Promise<{ readonly created: boolean; readonly send: PromotionalSend }>;
  /**
   * D-4: a transaction advisory lock on the recipient, so two promotional notices for one person
   * are decided one at a time (the frequency read then sees the first).
   */
  lockRecipient(tx: Transaction, userId: string): Promise<void>;
  /** The send of a campaign recipient, or undefined. */
  findByCampaignRecipient(
    tx: Transaction,
    campaignRecipientId: string,
  ): Promise<PromotionalSend | undefined>;
  /** D-6: the send locked `FOR UPDATE` (after the notice the command holds), or undefined. */
  lockByCampaignRecipient(
    tx: Transaction,
    campaignRecipientId: string,
  ): Promise<PromotionalSend | undefined>;
  /** D-6: the notices of the send (one per channel), as saved in this transaction. */
  listNotices(tx: Transaction, campaignRecipientId: string): Promise<readonly Notification[]>;
  /** D-6: writes the settlement once (the guard refuses a second). */
  settle(
    tx: Transaction,
    id: string,
    input: { readonly outcome: CampaignSendOutcome; readonly settledAt: Date },
  ): Promise<PromotionalSend>;
}

// marketing opt-out request (FIX-ENG-007 plan D-11) ----------------------------------------------

/** One person's marketing opt-out through an unsubscribe link, forwarded once to Customer & Identity. */
export interface MarketingOptOutRequest {
  readonly id: string;
  readonly userId: string;
  readonly requestedAt: Date;
  readonly forwardedAt: Date | null;
  readonly staleFlaggedAt: Date | null;
}

export interface MarketingOptOutRepository {
  /**
   * D-11: writes the person's request unless one exists (one per person); a second valid link
   * inserts nothing and never aborts the transaction. Answers whether this call created it.
   */
  recordRequest(
    tx: Transaction,
    input: { readonly id: string; readonly userId: string; readonly requestedAt: Date },
  ): Promise<{ readonly created: boolean }>;
  /** The oldest requests not yet forwarded, at most `limit`. */
  listUnforwarded(tx: Transaction, limit: number): Promise<readonly MarketingOptOutRequest[]>;
  /** Marks the request forwarded, once; `false` when it already was (or is gone). */
  markForwarded(tx: Transaction, id: string, at: Date): Promise<boolean>;
  /** Marks an unforwarded request surfaced for a person, once; `false` when it already was. */
  markStaleFlagged(tx: Transaction, id: string, at: Date): Promise<boolean>;
  /** The `requested_at` of the oldest unforwarded request, or `null` (the pending-age gauge). */
  oldestUnforwarded(tx: Transaction): Promise<Date | null>;
}

// preference projection (decision D-8) ---------------------------------------------------------

export interface PreferenceProjection {
  readonly userId: string;
  readonly channel: DeliveryChannel;
  readonly topic: string;
  readonly enabled: boolean;
  readonly sourceOccurredAt: Date;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface PreferenceChange {
  readonly userId: string;
  readonly channel: DeliveryChannel;
  /** Customer & Identity's topic key (format of migration 0006; vocabulary OD-W7-18). */
  readonly topic: string;
  readonly enabled: boolean;
  /** The time of the Customer & Identity change: only a strictly later one is applied. */
  readonly sourceOccurredAt: Date;
}

export interface ProjectedPreference {
  /** False when the stored row reflects a change at least as recent: nothing was written. */
  readonly applied: boolean;
  readonly preference: PreferenceProjection;
}

export interface PreferenceProjectionRepository {
  projectPreference(tx: Transaction, change: PreferenceChange): Promise<ProjectedPreference>;
  listPreferences(tx: Transaction, userId: string): Promise<readonly PreferenceProjection[]>;
}

// idempotency key (decision D-15) --------------------------------------------------------------

export interface OperationRepository {
  /** Records the operation id once; `recorded` is false when it was already recorded. */
  recordOperation(
    tx: Transaction,
    aggregate: { readonly type: OperationAggregate; readonly id: string },
    operationId: string,
    command: string,
  ): Promise<{ readonly recorded: boolean }>;
  /** The command recorded under the operation id, or undefined. */
  commandOf(
    tx: Transaction,
    aggregate: { readonly type: OperationAggregate; readonly id: string },
    operationId: string,
  ): Promise<string | undefined>;
  /** FIX-ENG-004 D-13: deletes up to `limit` keys recorded at or before `cutoff`; the count. */
  expireOperations(tx: Transaction, cutoff: Date, limit: number): Promise<number>;
  /** FIX-ENG-004 D-13: the oldest key recorded at or before `cutoff`, or `null`. */
  oldestOverdueOperation(tx: Transaction, cutoff: Date): Promise<Date | null>;
}

// the email spend guard (FIX-ENG-006 plan D-9) ---------------------------------------------------

export type EmailSendClaimResult =
  'CLAIMED' | 'ALREADY_CLAIMED' | 'DAILY_LIMIT_REACHED' | 'MONTHLY_LIMIT_REACHED';

export interface EmailSendClaimRepository {
  /** Claims one send under the owner's limits of the UTC day and month of `at` (advisory lock). */
  claim(
    tx: Transaction,
    input: {
      readonly idempotencyKey: string;
      readonly at: Date;
      readonly limits: { readonly daily: number; readonly monthly: number };
    },
  ): Promise<EmailSendClaimResult>;
}

// erasure intent and the user's records (FIX-ENG-004 D-11, D-12; ADR-0017) ---------------------

/** Where the Engagement tombstone of a user's account erasure stands (not a section 5 machine). */
export type ErasurePhase = 'REQUESTED' | 'CLEARED' | 'VETOED' | 'DELETED';

export interface ErasureIntent {
  readonly id: string;
  readonly userId: string;
  /** The Customer & Identity deletion intent this one follows; `null` until it is known. */
  readonly accountIntentId: string | null;
  readonly generation: number;
  readonly phase: ErasurePhase;
  readonly requestedAt: Date;
  readonly erasableFrom: Date | null;
  readonly decidedAt: Date | null;
  readonly deletedAt: Date | null;
  readonly version: number;
}

/** One exported row: identifiers, closed codes, flags and ISO instants only. */
export type ExportRow = Readonly<Record<string, string | number | boolean | null>>;

/**
 * What the export section holds of one user (FIX-ENG-004 D-11): the user's own records only; never
 * a provider reference, template wording, a reason text or another person's record.
 */
export interface UserRecords {
  readonly notifications: readonly ExportRow[];
  readonly deliveryAttempts: readonly ExportRow[];
  readonly preferences: readonly ExportRow[];
  readonly suppressions: readonly ExportRow[];
  readonly reviewRequests: readonly ExportRow[];
  /** FIX-ENG-007 D-14: campaign type, created, settled outcome; no campaign wording. */
  readonly promotionalSends: readonly ExportRow[];
  /** FIX-ENG-007 D-14: the person's marketing opt-out request, if any. */
  readonly marketingOptOutRequests: readonly ExportRow[];
  /** FIX-ENG-008 D-11: the person's own referral (reference, state, created at), if any. */
  readonly referrals: readonly ExportRow[];
}

export interface ErasureRepository {
  findOpenIntentOfUser(tx: Transaction, userId: string): Promise<ErasureIntent | undefined>;
  findIntentByAccountIntent(
    tx: Transaction,
    accountIntentId: string,
  ): Promise<ErasureIntent | undefined>;
  /** Inserts the open intent of the user, or returns the one that exists (`created: false`). */
  openIntent(
    tx: Transaction,
    input: {
      readonly userId: string;
      readonly accountIntentId: string | null;
      readonly generation: number;
      readonly requestedAt: Date;
    },
  ): Promise<{ readonly created: boolean; readonly intent: ErasureIntent }>;
  /** Writes the given fields under the version (compare and bump); the guard decides the move. */
  saveIntent(
    tx: Transaction,
    change: {
      readonly id: string;
      readonly version: number;
      readonly phase: ErasurePhase;
      readonly accountIntentId: string | null;
      readonly generation: number;
      readonly requestedAt: Date;
      readonly erasableFrom: Date | null;
      readonly decidedAt: Date | null;
      readonly deletedAt: Date | null;
    },
  ): Promise<ErasureIntent>;
  /** Locks and re-reads one intent (`FOR UPDATE`). */
  lockIntent(tx: Transaction, id: string): Promise<ErasureIntent | undefined>;
  /** Review M-3: whether the user's erasure is cleared or done, so nothing personal may be written. */
  isErasureUnderway(tx: Transaction, userId: string): Promise<boolean>;
  /** Review M-3: DELETED intents erased at or after `since` (the re-sweep horizon), newest first. */
  listRecentlyErased(
    tx: Transaction,
    since: Date,
    limit: number,
  ): Promise<readonly ErasureIntent[]>;
  /** Up to `limit` cleared intents whose window ended at or before `asOf`, oldest window first. */
  listErasable(tx: Transaction, asOf: Date, limit: number): Promise<readonly ErasureIntent[]>;
  /** Every engagement record of the user the export section names. */
  readUserRecords(tx: Transaction, userId: string): Promise<UserRecords>;
  /**
   * Deletes the user's attempts, notifications, preference projections, review requests and
   * promotional sends (FIX-ENG-007 D-14), the user's referral with its attribution rows and the
   * user's own attribution row (FIX-ENG-008 D-10).
   */
  deleteUserRecords(
    tx: Transaction,
    userId: string,
  ): Promise<{
    readonly notifications: number;
    readonly attempts: number;
    readonly preferences: number;
    readonly reviews: number;
    readonly promotionalSends: number;
    readonly marketingOptOutRequests: number;
    /** FIX-ENG-008 D-10: the person's referral, and the attribution rows deleted with either side. */
    readonly referrals: number;
    readonly referralAttributions: number;
  }>;
}
