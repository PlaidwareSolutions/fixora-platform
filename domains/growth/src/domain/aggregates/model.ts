import type { Transaction } from '@fixora/platform-database';

import type {
  CampaignState,
  CampaignType,
  LifecycleStateName,
  OperationAggregate,
  RecipientState,
  SegmentAttribute,
  TriggerType,
} from '../value-objects/vocabulary.js';

/**
 * The aggregates and repository interfaces of Growth & Demand Orchestration (FIX-GROW-001
 * decisions D-1 to D-14). Domain-private: `contracts/public.ts` exports vocabularies only. Every
 * repository method takes the caller's `Transaction` and opens none; a call outside one is a
 * `TypeError`. The repositories write no audit row and no event, evaluate no policy and decide no
 * state move: commands do (FIX-GROW-002, FIX-GROW-003, FIX-GROW-004). A root save is a
 * compare-and-set on `version`, and EVERY child write of a campaign (a version, its audience, its
 * trigger, its rules) and every run start compares and bumps the campaign's version in the same
 * transaction. Recipients and lifecycle states are saved by compare-and-set on the expected state.
 *
 * No contact address, consent record, preference, amount, content or score exists anywhere here
 * (FD-14 statement 1; OD-W9-08 A; OD-W9-26 A): a person is a Customer & Identity user id and a home
 * a Home Intelligence property id, both opaque lower-case uuids held by reference.
 */

// audience aggregate: the definition and its segments, both append only (decision D-7) ----------

export interface AudienceDefinition {
  readonly id: string;
  readonly displayName: string;
  readonly createdAt: Date;
}

export interface NewAudienceDefinition {
  readonly id?: string;
  readonly displayName: string;
  /** FIX-GROW-002 D-4: the staff drafter (OD-W9-06); the commands always pass it. */
  readonly createdByUserId?: string;
}

export interface Segment {
  readonly id: string;
  readonly audienceDefinitionId: string;
  readonly attribute: SegmentAttribute;
  /** The reference the attribute is matched against; null exactly for `MARKETING_CONSENT`. */
  readonly attributeValue: string | null;
  readonly createdAt: Date;
}

export interface NewSegment {
  readonly id?: string;
  readonly attribute: SegmentAttribute;
  readonly attributeValue: string | null;
  /** FIX-GROW-002 D-4: the staff drafter (OD-W9-06); the commands always pass it. */
  readonly createdByUserId?: string;
}

export interface AudienceRepository {
  createAudienceDefinition(
    tx: Transaction,
    input: NewAudienceDefinition,
  ): Promise<AudienceDefinition>;
  loadAudienceDefinition(tx: Transaction, id: string): Promise<AudienceDefinition | undefined>;
  /**
   * `GROWTH_AUDIENCE_DEFINITION_NOT_FOUND` for an unknown definition, before any write;
   * `GROWTH_WRITE_CONFLICT` once a campaign version names the definition; a gated attribute
   * (OD-W9-07) is refused by the schema (`GROWTH_WRITE_REJECTED`).
   */
  addSegment(tx: Transaction, audienceDefinitionId: string, input: NewSegment): Promise<Segment>;
  loadSegment(tx: Transaction, id: string): Promise<Segment | undefined>;
  listSegments(tx: Transaction, audienceDefinitionId: string): Promise<readonly Segment[]>;
  /**
   * FIX-MGMT-010 D-2: up to `limit` definitions, newest first, each with whether a campaign version
   * names it (it then gains no segment); with `afterId`, only those older than that definition.
   */
  listAudienceDefinitions(
    tx: Transaction,
    limit: number,
    afterId?: string,
  ): Promise<readonly ListedAudienceDefinition[]>;
}

/** A definition as the staff list reads it (FIX-MGMT-010 D-2). */
export interface ListedAudienceDefinition extends AudienceDefinition {
  /** A campaign version names the definition: `addSegment` is then a conflict. */
  readonly inUse: boolean;
}

// campaign aggregate: the root, its versions and each version's trigger and rules (D-5 to D-9) -

export interface Campaign {
  readonly id: string;
  readonly campaignType: CampaignType;
  readonly displayName: string;
  readonly state: CampaignState;
  readonly stateChangedAt: Date;
  readonly version: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface NewCampaign {
  readonly id?: string;
  readonly campaignType: CampaignType;
  readonly displayName: string;
  /** FIX-GROW-002 D-4: the staff drafter (OD-W9-06); the commands always pass it. */
  readonly createdByUserId?: string;
}

/**
 * Who drafted the campaign, which version was validated by whom and which approved by whom
 * (FIX-GROW-002 D-4, D-5; G-GROW-001-1, G-GROW-003-3). Each decision is written once.
 */
export interface CampaignDecisions {
  readonly createdByUserId: string | null;
  readonly validatedVersionId: string | null;
  readonly validatedByUserId: string | null;
  readonly validatedAt: Date | null;
  readonly approvedVersionId: string | null;
  readonly approvedByUserId: string | null;
  readonly approvedAt: Date | null;
}

/** Every person who wrote a part of a version; `complete` is false when any part has no drafter. */
export interface VersionDrafters {
  readonly userIds: readonly string[];
  readonly complete: boolean;
}

/**
 * A state save at the version and from the state the caller read (FIX-GROW-003 review m-2); only a
 * change a FIX-GROW-003 operation minted is saved.
 */
export interface CampaignStateChange {
  readonly id: string;
  readonly expectedState: CampaignState;
  readonly state: CampaignState;
  readonly version: number;
}

export interface CampaignVersion {
  readonly id: string;
  readonly campaignId: string;
  readonly versionNumber: number;
  readonly audienceDefinitionId: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface NewCampaignVersion {
  readonly id?: string;
  readonly audienceDefinitionId: string | null;
  /** FIX-GROW-002 D-4: the staff drafter (OD-W9-06); the commands always pass it. */
  readonly createdByUserId?: string;
}

export interface CampaignTrigger {
  readonly id: string;
  readonly campaignVersionId: string;
  readonly triggerType: TriggerType;
  readonly createdAt: Date;
}

/** An eligibility or a suppression rule of a version, by code (decision D-9). */
export interface CampaignRule {
  readonly id: string;
  readonly campaignVersionId: string;
  readonly ruleCode: string;
  readonly createdAt: Date;
}

export interface CampaignVersionContents {
  readonly version: CampaignVersion;
  readonly trigger: CampaignTrigger | null;
  readonly eligibilityRules: readonly CampaignRule[];
  readonly suppressionRules: readonly CampaignRule[];
}

export interface CampaignChildWrite<T> {
  readonly value: T;
  /** The campaign's version after the write. */
  readonly campaignVersion: number;
}

export interface CampaignRepository {
  createCampaign(tx: Transaction, input: NewCampaign): Promise<Campaign>;
  loadCampaign(tx: Transaction, id: string): Promise<Campaign | undefined>;
  /**
   * FIX-GROW-002 review m-3: the campaign read under a `FOR SHARE` row lock held to the end of the
   * caller's transaction, so a pause or completion (which updates the row) waits for it.
   */
  lockCampaignForShare(tx: Transaction, id: string): Promise<Campaign | undefined>;
  saveCampaignState(tx: Transaction, change: CampaignStateChange): Promise<Campaign>;
  /** The next version number of the campaign, taken under its compare-and-set. */
  createVersion(
    tx: Transaction,
    campaignId: string,
    expectedVersion: number,
    input: NewCampaignVersion,
  ): Promise<CampaignChildWrite<CampaignVersion>>;
  loadVersion(tx: Transaction, id: string): Promise<CampaignVersion | undefined>;
  listVersions(tx: Transaction, campaignId: string): Promise<readonly CampaignVersion[]>;
  /** `GROWTH_CAMPAIGN_VERSION_IMMUTABLE` once a run references the version (invariant 4). */
  setVersionAudience(
    tx: Transaction,
    campaignId: string,
    expectedVersion: number,
    campaignVersionId: string,
    audienceDefinitionId: string | null,
  ): Promise<CampaignChildWrite<CampaignVersion>>;
  /** One trigger per version, written once; a second is `GROWTH_WRITE_CONFLICT`. */
  addVersionTrigger(
    tx: Transaction,
    campaignId: string,
    expectedVersion: number,
    campaignVersionId: string,
    input: { readonly id?: string; readonly triggerType: TriggerType },
  ): Promise<CampaignChildWrite<CampaignTrigger>>;
  addEligibilityRule(
    tx: Transaction,
    campaignId: string,
    expectedVersion: number,
    campaignVersionId: string,
    input: { readonly id?: string; readonly ruleCode: string },
  ): Promise<CampaignChildWrite<CampaignRule>>;
  addSuppressionRule(
    tx: Transaction,
    campaignId: string,
    expectedVersion: number,
    campaignVersionId: string,
    input: { readonly id?: string; readonly ruleCode: string },
  ): Promise<CampaignChildWrite<CampaignRule>>;
  loadVersionContents(
    tx: Transaction,
    campaignVersionId: string,
  ): Promise<CampaignVersionContents | undefined>;
  /** FIX-GROW-002 D-5: the drafter and the two recorded decisions of the campaign. */
  loadCampaignDecisions(
    tx: Transaction,
    campaignId: string,
  ): Promise<CampaignDecisions | undefined>;
  /**
   * FIX-GROW-002 D-5: records the validated version and the validator at the campaign's current
   * version (no bump: the state save of the same command bumped it); written once, else
   * `GROWTH_WRITE_CONFLICT`.
   */
  recordValidation(
    tx: Transaction,
    input: {
      readonly campaignId: string;
      readonly version: number;
      readonly campaignVersionId: string;
      readonly validatedByUserId: string;
    },
  ): Promise<CampaignDecisions>;
  /** FIX-GROW-002 D-5: the approved version and the approver, as `recordValidation`. */
  recordApproval(
    tx: Transaction,
    input: {
      readonly campaignId: string;
      readonly version: number;
      readonly campaignVersionId: string;
      readonly approvedByUserId: string;
    },
  ): Promise<CampaignDecisions>;
  /**
   * FIX-GROW-002 D-4: the drafters of a version: the campaign's, the version's, its audience
   * definition's and each of its segments'.
   */
  listVersionDrafters(tx: Transaction, campaignVersionId: string): Promise<VersionDrafters>;
  /**
   * FIX-GROW-004 D-10: up to `limit` campaigns in the state, oldest state change first; with
   * `after`, only those past that keyset (review finding 4: a job pages past every campaign).
   */
  listCampaignsInState(
    tx: Transaction,
    state: CampaignState,
    limit: number,
    after?: StateKeyset,
  ): Promise<readonly Campaign[]>;
  /**
   * FIX-MGMT-010 D-2: up to `limit` campaigns of every state, newest first; with `afterId`, only
   * those older than that campaign (an unknown id lists nothing).
   */
  listCampaigns(tx: Transaction, limit: number, afterId?: string): Promise<readonly Campaign[]>;
}

/**
 * FIX-GROW-004 review finding 4: a keyset cursor over rows ordered by state-change instant (to the
 * millisecond a `Date` holds) and id: the last row of the page before. A job pages past rows that
 * stay in the state (a step that keeps failing) instead of reading the same first page each time.
 */
export interface StateKeyset {
  readonly stateChangedAt: Date;
  readonly id: string;
}

// campaign run aggregate (decision D-10) -------------------------------------------------------

export interface CampaignRun {
  readonly id: string;
  readonly campaignId: string;
  readonly campaignVersionId: string;
  readonly scheduledFor: Date;
  readonly startedAt: Date | null;
  readonly endedAt: Date | null;
  readonly version: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface NewCampaignRun {
  readonly id?: string;
  readonly campaignVersionId: string;
  /** The date staff picked for this run (OD-W9-04 (i)). */
  readonly scheduledFor: Date;
}

export interface CampaignRunProgress {
  readonly id: string;
  readonly version: number;
  readonly at: Date;
}

export interface CampaignRunRepository {
  /**
   * Created under the campaign's expected version, which it bumps, so a run start and a version
   * edit read at one campaign version cannot both commit (decision D-26).
   */
  createRun(
    tx: Transaction,
    campaignId: string,
    expectedCampaignVersion: number,
    input: NewCampaignRun,
  ): Promise<CampaignChildWrite<CampaignRun>>;
  loadRun(tx: Transaction, id: string): Promise<CampaignRun | undefined>;
  listRuns(tx: Transaction, campaignId: string): Promise<readonly CampaignRun[]>;
  /** Written once; a second start is `GROWTH_WRITE_CONFLICT`. */
  recordRunStarted(tx: Transaction, progress: CampaignRunProgress): Promise<CampaignRun>;
  /** Written once, after the start. */
  recordRunEnded(tx: Transaction, progress: CampaignRunProgress): Promise<CampaignRun>;
}

// campaign recipient (decision D-11) ------------------------------------------------------------

export interface CampaignRecipient {
  readonly id: string;
  readonly campaignRunId: string;
  /** The Customer & Identity user, by reference; never a contact address. */
  readonly recipientUserId: string;
  /** The Home Intelligence property, by reference. */
  readonly propertyId: string | null;
  readonly state: RecipientState;
  readonly stateChangedAt: Date;
  /** Present exactly in `SUPPRESSED`, `INELIGIBLE` and `FAILED`: the evidence, as a code. */
  readonly reasonCode: string | null;
  /** The instant consent, preference and suppression were read live (invariant 2). */
  readonly consentCheckedAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface NewCampaignRecipient {
  readonly id?: string;
  readonly campaignRunId: string;
  readonly recipientUserId: string;
  readonly propertyId: string | null;
}

/**
 * A recipient move, saved only while the recipient is still in `expectedState`. A null
 * `consentCheckedAt` keeps the instant already recorded; it is never cleared.
 */
export interface RecipientStateChange {
  readonly id: string;
  readonly expectedState: RecipientState;
  readonly state: RecipientState;
  readonly reasonCode: string | null;
  readonly consentCheckedAt: Date | null;
}

export interface RecipientRepository {
  /** Idempotent per person and run: a second create returns the first with `created: false`. */
  createRecipient(
    tx: Transaction,
    input: NewCampaignRecipient,
  ): Promise<{ readonly recipient: CampaignRecipient; readonly created: boolean }>;
  loadRecipient(tx: Transaction, id: string): Promise<CampaignRecipient | undefined>;
  findRecipient(
    tx: Transaction,
    campaignRunId: string,
    recipientUserId: string,
  ): Promise<CampaignRecipient | undefined>;
  /** Oldest state change first; with `after`, only those past that keyset (review finding 4). */
  listRecipientsInState(
    tx: Transaction,
    campaignRunId: string,
    state: RecipientState,
    limit: number,
    after?: StateKeyset,
  ): Promise<readonly CampaignRecipient[]>;
  /** `GROWTH_WRITE_CONFLICT` when the recipient is no longer in `expectedState`. */
  saveRecipientState(tx: Transaction, change: RecipientStateChange): Promise<CampaignRecipient>;
  /** FIX-GROW-002 `GetCampaignRun`: how many recipients of the run hold each state. */
  /**
   * FIX-GROW-004 D-5: up to `limit` recipients of the user still `CANDIDATE` or `ELIGIBLE`, in every
   * run, oldest first.
   */
  listPendingRecipientsOfUser(
    tx: Transaction,
    recipientUserId: string,
    limit: number,
  ): Promise<readonly CampaignRecipient[]>;
  /**
   * FIX-VS-011 plan F-2: up to `limit` recipients about this home still `SENT`, in every run, by id
   * after `after` (`null` for the first page).
   */
  listSentRecipientsOfProperty(
    tx: Transaction,
    propertyId: string,
    limit: number,
    after: string | null,
  ): Promise<readonly CampaignRecipient[]>;
  countRecipientsByState(
    tx: Transaction,
    campaignRunId: string,
  ): Promise<Readonly<Partial<Record<RecipientState, number>>>>;
}

// attribution (decision D-12) ------------------------------------------------------------------

export interface Attribution {
  readonly id: string;
  readonly campaignRecipientId: string;
  readonly sourceEventId: string;
  readonly sourceEventType: string;
  readonly occurredAt: Date;
  readonly createdAt: Date;
}

export interface NewAttribution {
  readonly id?: string;
  readonly campaignRecipientId: string;
  readonly sourceEventId: string;
  readonly sourceEventType: string;
  readonly occurredAt: Date;
}

export interface AttributionRepository {
  /** Idempotent per recipient and event: a redelivery returns the first with `created: false`. */
  recordAttribution(
    tx: Transaction,
    input: NewAttribution,
  ): Promise<{ readonly attribution: Attribution; readonly created: boolean }>;
  listAttributions(tx: Transaction, campaignRecipientId: string): Promise<readonly Attribution[]>;
}

// lifecycle state (decision D-13) --------------------------------------------------------------

export interface LifecycleState {
  readonly id: string;
  readonly userId: string;
  readonly state: LifecycleStateName;
  readonly stateChangedAt: Date;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface LifecycleRepository {
  /** Idempotent per person: a second create returns the first with `created: false`. */
  createLifecycleState(
    tx: Transaction,
    input: { readonly id?: string; readonly userId: string; readonly state: LifecycleStateName },
  ): Promise<{ readonly lifecycleState: LifecycleState; readonly created: boolean }>;
  loadLifecycleState(tx: Transaction, userId: string): Promise<LifecycleState | undefined>;
  /** `GROWTH_WRITE_CONFLICT` when the person is no longer in `expectedState`. */
  saveLifecycleState(
    tx: Transaction,
    change: {
      readonly userId: string;
      readonly expectedState: LifecycleStateName;
      readonly state: LifecycleStateName;
    },
  ): Promise<LifecycleState>;
}

// idempotency key (decision D-14) ---------------------------------------------------------------

export interface OperationRepository {
  /** Records the operation id once; `recorded: false` means it was already recorded. */
  recordOperation(
    tx: Transaction,
    aggregate: { readonly type: OperationAggregate; readonly id: string },
    operationId: string,
    command: string,
  ): Promise<{ readonly recorded: boolean }>;
  commandOf(
    tx: Transaction,
    aggregate: { readonly type: OperationAggregate; readonly id: string },
    operationId: string,
  ): Promise<string | undefined>;
  /** FIX-GROW-004 D-14: deletes up to `limit` keys recorded at or before `cutoff`; the count. */
  expireOperations(tx: Transaction, cutoff: Date, limit: number): Promise<number>;
  /** FIX-GROW-004 D-14: the oldest key recorded at or before `cutoff`, or `null`. */
  oldestOverdueOperation(tx: Transaction, cutoff: Date): Promise<Date | null>;
}

// erasure intent (FIX-GROW-004 D-7; ADR-0017) ---------------------------------------------------

export type ErasurePhase = 'REQUESTED' | 'CLEARED' | 'VETOED' | 'DELETED';

/** The Growth tombstone of a user's account erasure (`growth.erasure_intents`). */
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

export interface ErasureIntentChange {
  readonly id: string;
  readonly version: number;
  readonly phase: ErasurePhase;
  readonly accountIntentId: string | null;
  readonly generation: number;
  readonly requestedAt: Date;
  readonly erasableFrom: Date | null;
  readonly decidedAt: Date | null;
  readonly deletedAt: Date | null;
}

export interface ErasedRecordCounts {
  readonly attributions: number;
  readonly recipients: number;
  readonly lifecycleStates: number;
}

export interface ErasureRepository {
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
  saveIntent(tx: Transaction, change: ErasureIntentChange): Promise<ErasureIntent>;
  /** Locks and re-reads one intent (`FOR UPDATE`). */
  lockIntent(tx: Transaction, id: string): Promise<ErasureIntent | undefined>;
  /** Whether the user has any erasure intent, in any phase: no recipient is created for them. */
  hasErasureIntent(tx: Transaction, userId: string): Promise<boolean>;
  /** DELETED intents erased at or after `since` (the re-sweep horizon), newest first. */
  listRecentlyErased(
    tx: Transaction,
    since: Date,
    limit: number,
  ): Promise<readonly ErasureIntent[]>;
  /** Up to `limit` cleared intents whose window ended at or before `asOf`, oldest window first. */
  listErasable(tx: Transaction, asOf: Date, limit: number): Promise<readonly ErasureIntent[]>;
  /** Deletes the user's attributions, campaign recipients and lifecycle state; the counts. */
  deleteUserRecords(tx: Transaction, userId: string): Promise<ErasedRecordCounts>;
}
