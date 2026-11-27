import type { Money } from '@fixora/money';
import type { Transaction } from '@fixora/platform-database';

import type { TransitionRecord } from '../../domain/state-machines/common.js';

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
 * OD-W6-18 option A) and the contractor company of the active assignment's technician row
 * (Fulfillment and Marketplace Supply; FD-11). `payeeOrganizationId` is `null` without a live
 * assignment. `null` for an unknown request.
 */
export interface PaymentParties {
  readonly serviceRequestId: string;
  readonly payerUserId: string;
  readonly payeeOrganizationId: string | null;
}

export interface PaymentPartiesPort {
  partiesOfRequest(serviceRequestId: string): Promise<PaymentParties | null>;
}

/** Customer & Identity's `GetOrganizationMemberships`: the organizations a user acts for. */
export interface OrganizationMembershipPort {
  organizationsOf(userId: string): Promise<readonly string[]>;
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
  valuesOf(
    decision: Pick<CommercePolicyDecision, 'policyName' | 'policyVersion'>,
  ): Promise<CommercePolicyValues>;
}

/**
 * Where the transition records of a committed move go (plan D-22): the outbox writer of FIX-COM-004
 * later; until then the pending sink, which records nothing. Called in the command's transaction.
 */
export interface TransitionSink {
  record(
    tx: Transaction,
    records: readonly TransitionRecord[],
    context: { readonly operation: string },
  ): Promise<void>;
}

/** FIX-COM-004 replaces this with the outbox writer; nothing is published in Part 1 (plan D-22). */
export const PENDING_TRANSITION_SINK: TransitionSink = Object.freeze({
  record: () => Promise.resolve(),
});
