import type { Money } from '@fixora/money';
import type { Transaction } from '@fixora/platform-database';

import type { TransitionRecord } from '../../domain/state-machines/common.js';
import type { AssignmentStanding } from '../commands/assignment-standing.js';

/**
 * The ports Commerce declares (FIX-COM-002 plan D-7, D-8, D-11, D-12, D-22; ADR-0011 S2, S3, P1;
 * the manifest's `ports`). Each is in Commerce's own vocabulary and implemented by the composition
 * root over the provider domain's public entry, on the decision pool; nothing here writes another
 * domain. A rejection is read as unavailable (`COMMERCE_PORT_UNAVAILABLE`), never as "no fact" (S6).
 */

/**
 * Service Execution's `GetApprovedScopeVersion` (FIX-SVC-006), as Commerce reads it: the work
 * order's current authorised scope version and its technician-confirmed price, as returned (never
 * re-parsed). `undefined` for an unknown work order. The read opens its own transaction on the
 * decision pool (ADR-0011 T2); it never joins a Commerce transaction.
 */
export interface ApprovedScopeView {
  readonly workOrderId: string;
  readonly serviceRequestId: string;
  /** The work order's own assignment: the payee is read from it, never from the request alone. */
  readonly assignmentId: string;
  /**
   * The work order's Service Execution state, as the facade answers it (FIX-COM-004 review MAJOR-1):
   * Commerce reads it only to refuse a charge on a cancelled work order, and an unknown or
   * unreadable value refuses (fail closed). Never written or compared to a payment state.
   */
  readonly workOrderState: string;
  /**
   * Whether work had started, also after the work order was cancelled (G-FUL-002-1 step 2), as the
   * facade answers it. Whoever frees or gives up money must treat every value except `NOT_STARTED` as
   * started, an unknown one included. `NOT_STARTED` means only that nobody pressed "start" in Fixora. It
   * is no proof that no work was done and no material was bought. The release of a hold reads it (`jobEndOf`).
   */
  readonly workStart: string;
  readonly current: {
    readonly scopeVersionId: string;
    /** `null` for a version recorded without a price (OD-SVC-006-02 option B). */
    readonly total: Money | null;
  } | null;
  readonly changePending: boolean;
}

export interface ApprovedScopePort {
  approvedScope(workOrderId: string): Promise<ApprovedScopeView | undefined>;
}

/**
 * Who pays and who is paid for a service request (plan D-8): the request's creator (Fulfillment;
 * OD-W6-18 option A) and the contractor company of the technician of the work order's own assignment
 * (Fulfillment and Marketplace Supply; FD-11). `payeeOrganizationId` is `null` unless that assignment
 * is live or its work was completed (G-COM-002-21, G-COM-002-22): never the company of a job taken
 * over or cancelled before that, or of another assignment of the request. `null` for an unknown
 * request.
 */
export interface PaymentParties {
  readonly serviceRequestId: string;
  readonly payerUserId: string;
  readonly payeeOrganizationId: string | null;
  /** How the work order's own assignment stands: no new money is asked for a job taken back (G-COM-002-22). */
  readonly assignmentStanding: AssignmentStanding;
  /** When that assignment ended; `null` while it is live, or when its end is not known. */
  readonly assignmentEndedAt: Date | null;
}

export interface PaymentPartiesPort {
  /** `workCompleted`: what Service Execution says of the work order; it decides before Fulfillment has heard. */
  partiesOfRequest(
    serviceRequestId: string,
    assignmentId: string,
    workCompleted: boolean,
  ): Promise<PaymentParties | null>;
}

/** Customer & Identity's `GetOrganizationMemberships`: the organizations a user acts for. */
export interface OrganizationMembershipPort {
  organizationsOf(userId: string): Promise<readonly string[]>;
}

/**
 * FIX-COM-005 box 4: whether a colleague may still settle alerts about money, asked before another person confirms
 * what that colleague stated. Customer & Identity answers in the caller's transaction and holds the grant until it
 * ends, so a role that is taken away meanwhile is seen (as for a flag or a role change, FIX-PLAT-010 D-16).
 */
export interface StaffStandingPort {
  maySettleAlerts(tx: Transaction, userId: string): Promise<boolean>;
}

/**
 * FIX-COM-002 Part 3 (plan P3-D3; G-COM-004-2): Trust & Risk's `GetEligibilityBlockState` on the
 * payee contractor company, read as the payout's risk hold. `CLEAR` is no hold, `BLOCKED` a hold;
 * `UNKNOWN` (any failure, an unreadable state) is unknown and never eligible. The read runs in a
 * transaction of its own on the decision pool and never joins Commerce's (ADR-0011 T2, P1).
 */
export type PayeeBlockState = 'CLEAR' | 'BLOCKED' | 'UNKNOWN';

export interface PayoutRiskPort {
  payeeBlockState(payeeOrganizationId: string): Promise<PayeeBlockState>;
}

/**
 * G-COM-004-3: Trust & Risk's own answer to whether a work order has a claim that is not closed, read
 * beside Commerce's record of the claim events, which misses a claim whose event never reached it.
 * Only `NONE` lets a payout through; `UNKNOWN` (any failure) is never eligible. The read runs in a
 * transaction of its own on the decision pool (ADR-0011 T2, P1).
 */
export type WorkOrderClaimState = 'NONE' | 'OPEN' | 'UNKNOWN';

export interface WorkOrderClaimsPort {
  openClaimState(workOrderId: string): Promise<WorkOrderClaimState>;
}

/**
 * FIX-COM-005 box 4: the records of one job that show that work was done or material was used, for the staff
 * member who proposes to charge a kept hold: photos and parts (Service Execution) and the visits of its
 * assignment (Fulfillment). Commerce keeps the kind and the id only. Read on the decision pool, each in a
 * transaction of its own (ADR-0011 T2, P1); a rejection is unavailable, never "no records".
 */
export interface WorkRecord {
  readonly kind: 'PHOTO' | 'MATERIAL' | 'VISIT';
  readonly id: string;
  readonly recordedAt: Date;
  /** What staff read beside it, such as the name of a part; `null` when there is nothing to say. */
  readonly label: string | null;
}

export interface WorkRecordsPort {
  recordsOf(job: {
    readonly workOrderId: string;
    readonly assignmentId: string;
  }): Promise<readonly WorkRecord[]>;
}

/**
 * FIX-COM-002 Part 11 (plan P11-D2; G-COM-002-7): Marketplace Supply's `contractorExists`, asked
 * before a provider account is created for a company: the payee is the contractor company (FD-11).
 * Read in a transaction of its own on the decision pool (ADR-0011 T2, P1); a failure is unavailable,
 * never a pass.
 */
export interface PayeeCompanyPort {
  contractorExists(payeeOrganizationId: string): Promise<boolean>;
}

/**
 * FIX-TECH-013 (plan D-5 to D-7): the caller's own completed work in one contractor company, for
 * `GetTechnicianEarnings`. Marketplace Supply names the caller's `ACTIVE` technician rows in that
 * company and Service Execution lists the work orders those rows completed (its technician
 * completion record), newest completion first, at most `limit`. `null` when the caller has no
 * `ACTIVE` technician row in the company (never an empty list: "not a technician here" is a
 * refusal, not "no jobs"). The reads run on the decision pool, each in its own transaction (ADR-0011
 * T2, P1); a rejection is unavailable (S6).
 */
export interface TechnicianCompletedWork {
  readonly workOrderId: string;
  readonly completedAt: Date;
}

export interface TechnicianWorkPort {
  completedWorkOf(
    userId: string,
    contractorId: string,
    limit: number,
  ): Promise<readonly TechnicianCompletedWork[] | null>;
}

/**
 * Trust & Risk's `EvaluatePolicy` (S3) and `GetPolicyVersion` (the decided values of the version a
 * decision named; allowlisted by the composition), the FIX-SVC-002 review M4 adapter shape. A
 * rejection with `POLICY_UNRESOLVED` and the basis `NO_ACTIVE_VERSION` means no active version.
 */
export interface CommercePolicyRequest {
  readonly policyName: string;
  readonly subject: { readonly type: string; readonly id: string };
  readonly scope: unknown;
  readonly context: unknown;
  readonly operationId: string;
  readonly actor: { readonly type: 'user' | 'system'; readonly id: string };
}

export interface CommercePolicyDecision {
  readonly decisionId: string;
  readonly policyName: string;
  /** Trust & Risk's version label, `v<n>`. */
  readonly policyVersion: string;
  readonly outcome: 'allow' | 'deny' | 'review';
  readonly reasonCodes: readonly string[];
}

export type CommercePolicyValues = Readonly<
  Record<string, number | boolean | string | readonly string[]>
>;

export interface CommercePolicyPort {
  evaluate(request: CommercePolicyRequest): Promise<CommercePolicyDecision>;
  /**
   * The same question without a decision record (ADR-0010 PE-22), for an answer that moves nothing.
   * Absent: the caller asks `evaluate`.
   */
  preview?(
    request: Omit<CommercePolicyRequest, 'operationId' | 'actor'>,
  ): Promise<Omit<CommercePolicyDecision, 'decisionId'>>;
  valuesOf(
    decision: Pick<CommercePolicyDecision, 'policyName' | 'policyVersion'>,
  ): Promise<CommercePolicyValues>;
}

/**
 * Who a Commerce event and audit row name (ADR-0012 R2 to R4): the person whose command or
 * confirmation it is, or a registered Commerce system actor (FIX-COM-004 D-5).
 */
export type CommerceEventActor =
  { readonly type: 'user'; readonly id: string } | { readonly type: 'system'; readonly id: string };

/**
 * The facts a call site holds that are not state moves (FIX-COM-004 D-3): a creation, a hold, a
 * capture, a refund or a reconciliation item, each by id. The outbox writer reads the saved row by
 * that id inside the caller's transaction and appends the event it announces.
 */
export type CommerceFact =
  | { readonly kind: 'PAYMENT_CREATED'; readonly paymentId: string }
  | {
      readonly kind: 'AUTHORIZATION_CONFIRMED';
      readonly paymentId: string;
      readonly paymentAuthorizationId: string;
    }
  | {
      readonly kind: 'CAPTURE_CONFIRMED';
      readonly paymentId: string;
      readonly paymentCaptureId: string;
    }
  | {
      readonly kind: 'CAPTURE_DECLINED';
      readonly paymentId: string;
      readonly reconciliationItemId: string;
    }
  | { readonly kind: 'REFUND_REQUESTED'; readonly paymentId: string; readonly refundId: string }
  | { readonly kind: 'REFUND_COMPLETED'; readonly paymentId: string; readonly refundId: string }
  // FIX-COM-002 Part 12 (plan P12-D4): a dispute the provider reported, opened or closed
  | { readonly kind: 'DISPUTE_OPENED'; readonly paymentId: string; readonly disputeId: string }
  | { readonly kind: 'DISPUTE_RESOLVED'; readonly paymentId: string; readonly disputeId: string }
  // FIX-CON-013 Part 3: the one fact without a row of its own; it holds everything the event says
  | {
      readonly kind: 'PAYEE_SETUP_REQUESTED';
      readonly payeeOrganizationId: string;
      readonly requestedAt: Date;
    }
  | { readonly kind: 'RECONCILIATION_ITEM_OPENED'; readonly reconciliationItemId: string };

export interface TransitionContext {
  readonly operation: string;
  readonly actor: CommerceEventActor;
  /** The non-move facts of the same change (FIX-COM-004 D-3); empty when there are none. */
  readonly facts: readonly CommerceFact[];
}

/**
 * Where the transition records and facts of a committed change go (FIX-COM-002 plan D-22,
 * FIX-COM-004 D-3): the outbox writer, which appends each event in the caller's transaction, or a
 * test's sink. Called in the command's transaction; a failure is never caught, so the change rolls
 * back with it.
 */
export interface TransitionSink {
  /** `OUTBOX` for the writer of FIX-COM-004; `PENDING` for the test-only sink that writes nothing. */
  readonly kind: 'PENDING' | 'OUTBOX' | 'TEST';
  record(
    tx: Transaction,
    records: readonly TransitionRecord[],
    context: TransitionContext,
  ): Promise<void>;
}

/** Writes nothing: for tests only since FIX-COM-004 (no deployable composes it). */
export const PENDING_TRANSITION_SINK: TransitionSink = Object.freeze({
  kind: 'PENDING' as const,
  record: () => Promise.resolve(),
});

/**
 * The transactional outbox as Commerce uses it (FIX-COM-004 D-2): the `Outbox` of
 * `@fixora/platform-outbox`, passed in by the composition root. `append` validates the whole
 * envelope against the registered contract and inserts it in the caller's transaction.
 */
export interface CommerceOutboxEventInput {
  readonly event_type: string;
  readonly event_version: number;
  readonly producer: string;
  readonly aggregate_type: string;
  readonly aggregate_id: string;
  readonly occurred_at: Date;
  readonly actor_type: 'user' | 'system';
  readonly actor_id: string;
  readonly market_id: string | null;
  readonly causation_id: string | null;
  readonly payload: Readonly<Record<string, unknown>>;
}

export interface CommerceOutbox {
  /** A property, not a method (review NOTE): the platform's `Outbox` is checked strictly against it. */
  readonly append: (tx: Transaction, input: CommerceOutboxEventInput) => Promise<unknown>;
}
