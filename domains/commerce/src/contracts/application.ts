/**
 * @fixora/domain-commerce/application - the composition-root entry (FIX-COM-002 Part 1; the
 * FIX-ID-002 D5 `./application` entry, importable only from a deployable under `apps/`,
 * `ARCH_DOMAIN_APPLICATION_IMPORT`). The commands run in the caller's request transaction; the
 * provider-call advance, the queries and the lookups each open their own transactions on the
 * composition's database. The ports are declared by this domain and implemented by the composition
 * root (ADR-0011 S2) on the decision pool. **No payment provider is composed in any deployable**
 * (OD-W6-17, OD-W6-09): without `providers`, every command that would call one refuses with
 * `COMMERCE_PROVIDER_NOT_CONFIGURED` before any write. Since FIX-COM-004 Part 1 every change's
 * canonical events are written through the composition's outbox in the transaction of the change
 * (the outbox is required), and the entry exposes the Commerce consumers and the sweep
 * `ReconcilePayments` for `fixora-worker`.
 */
import { randomUUID } from 'node:crypto';

import {
  type AuditEventInput,
  recordAuditEvent,
  revealAuditEventText,
} from '@fixora/platform-audit';
import type { Database, Transaction } from '@fixora/platform-database';
import { NOOP_TELEMETRY, type Logger, type Telemetry } from '@fixora/platform-observability';
import type { PaymentWebhookFact, RegisteredPaymentProviders } from '@fixora/platform-payments';
import { isRecord } from '@fixora/shared-types';

import {
  type AdvanceOutcome,
  RECONCILIATION_KINDS,
  advancePaymentIntent,
} from '../application/commands/advance.js';
import {
  type AdjustAuthorizationInput,
  type AuthorizePaymentInput,
  type CapturePaymentInput,
  type CreatePaymentInput,
  type PaymentCommandData,
  type PaymentCommandInput,
  type RefundPaymentInput,
  adjustAuthorizationCommand,
  authorizePaymentCommand,
  capturePaymentCommand,
  retryDeclinedCaptureCommand,
  createPaymentCommand,
  refundPaymentCommand,
} from '../application/commands/payment-commands.js';
import {
  type ConfirmKeptHoldChargeInput,
  type FreeKeptHoldInput,
  type KeptHoldDecisionInput,
  type ProposeKeptHoldChargeInput,
  confirmKeptHoldChargeCommand,
  freeKeptHoldCommand,
  proposeKeptHoldChargeCommand,
  withdrawKeptHoldChargeCommand,
} from '../application/commands/kept-holds.js';
import {
  type RefusedStaffRequest,
  recordRefusedSecondPerson,
} from '../application/commands/refused-second-person.js';
import {
  type RetryDeclinedRefundInput,
  retryDeclinedRefundCommand,
} from '../application/commands/refund-retry.js';
import {
  type WithdrawUnsentRefundInput,
  withdrawUnsentRefundCommand,
} from '../application/commands/refund-withdraw.js';
import {
  type ConfirmRefundOutsideInput,
  type ProposeRefundOutsideInput,
  type WithdrawRefundOutsideInput,
  confirmRefundOutsideCommand,
  proposeRefundOutsideCommand,
  withdrawRefundOutsideCommand,
} from '../application/commands/refund-outside.js';
import {
  type PaymentEntryDto,
  type PaymentEntryRuntime,
  type PaymentEntryView,
  type PreparePaymentEntryInput,
  preparePaymentEntryCommand,
} from '../application/commands/payment-entry.js';
import {
  type UnreadableEventOutcome,
  recordUnreadableEvent,
} from '../application/commands/unreadable-events.js';
import {
  type FirstHoldQuestion,
  type PayoutQuestion,
  type ReportedPayee,
  askAfterReport,
  askBeforeFirstHold,
  askBeforePayout,
} from '../application/commands/payee-status.js';
import {
  type PayeeOnboardingDto,
  type PayeeOnboardingRuntime,
  type StartPayeeOnboardingInput,
  startPayeeOnboardingCommand,
} from '../application/commands/payee-onboarding.js';
import {
  type PayeeOnboardingAddressDto,
  type RenewPayeeOnboardingAddressInput,
  renewPayeeOnboardingAddressCommand,
} from '../application/commands/payee-setup-address.js';
import {
  type CustomerRecordDto,
  type RecoverCustomerRecordInput,
  recoverCustomerRecordCommand,
} from '../application/commands/customer-record.js';
import {
  type PayeeAccountDto,
  type RecoverPayeeAccountInput,
  recoverPayeeAccountCommand,
} from '../application/commands/payee-account.js';
import type { RecoveryAction, RecoveryResult } from '../application/commands/record-recovery.js';
import type { CustomerReferenceRuntime } from '../application/commands/held-asks.js';
import { payeeOnboardingIntentRepository } from '../infrastructure/repositories/payee-onboarding-repository.js';
import { customerReferenceIntentRepository } from '../infrastructure/repositories/customer-reference-repository.js';
import {
  type PayoutAdvanceOptions,
  advancePayoutRelease,
} from '../application/commands/payout-advance.js';
import {
  CREATE_CAPTURE_PAYOUTS_SETTINGS,
  type PayoutCreationRun,
  type PayoutCreationSummary,
  createCapturePayoutsJob,
} from '../application/commands/payout-creation.js';
import {
  type CaptureCheck,
  type CaptureCheckOutcome,
  type CheckCaptureAgainInput,
  type CheckCaptureAgainResult,
  checkCaptureAgainCommand,
  runCaptureCheck,
} from '../application/commands/capture-check.js';
import {
  type AlertedCheck,
  CHECK_ALERT_SETTINGS,
  type CheckAlertPort,
  type CheckAlertRuntime,
  type CheckRun,
  type CheckRunEnd,
  type NotedCheck,
  noteCheck,
} from '../application/commands/check-alerts.js';
import { reconcilePayoutReleasesSweep } from '../application/commands/payout-sweep.js';
import {
  type SavedAnswersRuntime,
  compareSavedAnswersSweep,
} from '../application/commands/saved-answers.js';
import type { UnreadableEvent } from '../domain/aggregates/model.js';
import type { DisputeCheckFinding } from '../domain/value-objects/vocabulary.js';
import {
  type CheckPaymentDisputesInput,
  type CheckPaymentDisputesResult,
  type DisputeCheckFollowUp,
  checkPaymentDisputesCommand,
  runDisputeCheck,
} from '../application/commands/dispute-check.js';
import {
  type PayoutCommandData,
  type PayoutCommandInput,
  type PayoutCommandResult,
  type PayoutDto,
  type PayoutFollowUp,
  type PayoutRuntime,
  type ReleasePayoutInput,
  type StaffPayoutDto,
  evaluatePayoutEligibilityCommand,
  getPayoutAsStaff,
  releasePayoutCommand,
  retryFailedPayoutCommand,
  startPayoutAgainCommand,
} from '../application/commands/payout-commands.js';
import { repeatPayoutReleaseCommand } from '../application/commands/payout-repeat.js';
import {
  type ReconcilePayoutInput,
  reconcilePayoutCommand,
} from '../application/commands/payout-reconcile.js';
import {
  type CardHoldsRun,
  type CardHoldsSummary,
  createWatchCardHoldsJob,
} from '../application/commands/hold-looks.js';
import {
  type PayoutComparisonRun,
  type PayoutComparisonSummary,
  createComparePayoutsJob,
} from '../application/commands/payout-compare.js';
import {
  type PayoutEvaluationRun,
  type PayoutEvaluationSummary,
  type PayeeStatusesSummary,
  createEvaluatePayoutsSweep,
  createReadPayeeStatusesJob,
} from '../application/commands/payout-evaluation.js';
import {
  type UndecidedPayRun,
  type UndecidedPaySummary,
  createTellOfUndecidedPay,
} from '../application/commands/undecided-pay.js';
import {
  RECONCILE_ACTIONS,
  type ReconcilePaymentInput,
  type ResolveReconciliationItemData,
  type ResolveReconciliationItemInput,
  reconcilePaymentCommand,
  resolveReconciliationItemCommand,
} from '../application/commands/reconcile.js';
import {
  type SettleItemOutsideData,
  type SettleItemOutsideInput,
  settleItemOutsideCommand,
} from '../application/commands/settle-item.js';
import {
  type ResolveUnmatchedItemData,
  type ResolveUnmatchedItemInput,
  resolveUnmatchedItemCommand,
} from '../application/commands/unmatched-items.js';
import {
  COMMERCE_SYSTEM_ACTORS,
  PROVIDER_ANSWER_ACTOR,
  PROVIDER_WEBHOOK_ACTOR,
  RECONCILE_PAYMENTS_ACTOR,
  RECONCILE_PROVIDER_FACTS_ACTOR,
} from '../application/commands/actors.js';
import {
  type ProviderWebhookOutcome,
  recordProviderWebhook,
} from '../application/commands/provider-webhook.js';
import {
  COMMERCE_CONSUMER_NAMES,
  type CommerceConsumedEvent,
  type CommerceConsumerEffect,
  type CommerceEventConsumer,
  createCommerceConsumers,
} from '../application/commands/consumers.js';
import {
  type CommerceClaimOnce,
  type CommerceHeldReportConsumer,
  type CommerceRetentionEntry,
  createCommerceHeldReportConsumer,
} from '../application/commands/erasure-held-report.js';
import {
  BY_FACT,
  EVENT_OF_FACT,
  EVENT_OF_RECORD,
  NO_EVENT,
  PART_2,
  createOutboxTransitionSink,
} from '../application/commands/outbox-sink.js';
import {
  type ProviderSweepRun,
  type ProviderSweepSummary,
  RECONCILE_PROVIDER_FACTS_SETTINGS,
  reconcileProviderFactsSweep,
} from '../application/commands/provider-sweep.js';
import {
  RECONCILE_PAYMENTS_SETTINGS,
  type SweepRun,
  type SweepSummary,
  reconcilePaymentsSweep,
} from '../application/commands/sweep.js';
import {
  RELEASE_HOLDS_SETTINGS,
  type ReleaseHoldsRun,
  type ReleaseHoldsSummary,
  createReleaseHoldsSweep,
} from '../application/commands/ended-jobs.js';
import { assignmentStandingOf, isPayable } from '../application/commands/assignment-standing.js';
import {
  WORK_ORDER_STATES_KNOWN,
  WORK_ORDER_STATES_REFUSING_CHARGE,
} from '../application/commands/runtime.js';
import {
  COMMERCE_COMMANDS_COUNTER,
  type CommandResult,
  type CommerceRuntime,
  type FollowUp,
} from '../application/commands/runtime.js';
import {
  type ApprovedScopePort,
  type CommerceOutbox,
  type CommercePolicyPort,
  type OrganizationMembershipPort,
  type StaffStandingPort,
  PENDING_TRANSITION_SINK,
  type PayeeCompanyPort,
  type PaymentPartiesPort,
  type PayoutRiskPort,
  type TechnicianWorkPort,
  type TransitionSink,
  type WorkOrderClaimsPort,
  type WorkRecordsPort,
} from '../application/ports/ports.js';
import type {
  PaymentDto,
  PaymentStatusDto,
  RefundDto,
  StaffPaymentDto,
} from '../application/queries/dto.js';
import {
  type ContractorPayoutDto,
  type ContractorPayoutsDto,
  PAYOUT_REPORT_LIMIT,
  getContractorPayouts,
} from '../application/queries/contractor-payouts.js';
import {
  EARNINGS_JOB_LIMIT,
  type EarningsJobDto,
  type EarningsPayoutDto,
  type TechnicianEarningsDto,
  getTechnicianEarnings,
} from '../application/queries/earnings.js';
import type { KeptHoldDecisionDto } from '../application/queries/kept-hold-dto.js';
import {
  type KeptHoldOptionsDto,
  type WorkRecordDto,
  getKeptHoldOptions,
} from '../application/queries/kept-hold.js';
import {
  type OwnPayeeSetupAddressDto,
  type OwnPayeeSetupInput,
  type OwnPayeeSetupStartedDto,
  renewOwnPayeeSetupAddressCommand,
  startOwnPayeeSetupCommand,
} from '../application/commands/payee-own-setup.js';
import {
  type GetPayeeSetupInput,
  type OwnPayeeSetupDto,
  type PayeeSetupDto,
  getOwnPayeeSetup,
  getPayeeSetup,
} from '../application/queries/payee-setup.js';
import {
  type PaymentViewer,
  getPayment,
  getPaymentAsStaff,
  getPaymentStatus,
  getRefund,
} from '../application/queries/queries.js';
import {
  type ReconciliationItemsDto,
  type UnreadableProviderEventsDto,
  listReconciliationItems,
  listUnreadableProviderEvents,
} from '../application/queries/reconciliation-items.js';
import { checkFailureRepository } from '../infrastructure/repositories/check-failure-repository.js';
import { consumedFactRepository } from '../infrastructure/repositories/consumed-fact-repository.js';
import { holdLookRepository } from '../infrastructure/repositories/hold-look-repository.js';
import { intentRepository } from '../infrastructure/repositories/intent-repository.js';
import { payoutComparisonRepository } from '../infrastructure/repositories/payout-comparison-repository.js';
import { itemSettlementRepository } from '../infrastructure/repositories/item-settlement-repository.js';
import { keptHoldRepository } from '../infrastructure/repositories/kept-hold-repository.js';
import { operationRepository } from '../infrastructure/repositories/operation-repository.js';
import { paymentRepository } from '../infrastructure/repositories/payment-repository.js';
import {
  payeeReferenceRepository,
  payoutReleaseIntentRepository,
} from '../infrastructure/repositories/payout-release-repository.js';
import { unreadableEventRepository } from '../infrastructure/repositories/unreadable-event-repository.js';
import { payeeStatusRepository } from '../infrastructure/repositories/payee-status-repository.js';
import { payoutOutcomeReviewRepository } from '../infrastructure/repositories/payout-outcome-repository.js';
import { payoutRepository } from '../infrastructure/repositories/payout-repository.js';
import {
  customerPaymentProfileRepository,
  providerEventRepository,
  reconciliationRepository,
} from '../infrastructure/repositories/records-repositories.js';

export {
  COMMERCE_PERMISSIONS,
  PAYMENT_AUTHORIZE,
  PAYMENT_CAPTURE,
  PAYMENT_CREATE,
  PAYMENT_READ,
  PAYMENT_RECONCILE,
  PAYMENT_REFUND,
  PAYMENT_STAFF_READ,
  PAYOUT_EVALUATE,
  PAYOUT_RELEASE,
  PAYEE_ONBOARD,
  PAYEE_ONBOARD_OWN,
  TECHNICIAN_EARNINGS_READ,
  CONTRACTOR_PAYOUT_REPORT_READ,
  type CommercePermission,
} from '../application/commands/permissions.js';
export {
  ACCOUNT_ERASURE_HELD_ACTION,
  ACCOUNT_ERASURE_HELD_REPORT,
  COMMERCE_HELD_REPORT_CONSUMER,
  COMMERCE_HELD_REPORT_INTENT_CLAIM,
  commerceHeldReport,
  createCommerceHeldReportConsumer,
  intentClaimKey as commerceHeldReportIntentKey,
  type CommerceClaimOnce,
  type CommerceHeldReportConsumer,
  type CommerceRetentionEntry,
  type HeldReport as CommerceHeldReport,
} from '../application/commands/erasure-held-report.js';
// FIX-COM-004 Part 4: the operation-key expiry, bound by fixora-worker (owner decision 2026-12-24)
export {
  COMMERCE_AGGREGATE_OPERATION_CLASS_ID,
  COMMERCE_AGGREGATE_OPERATION_RETENTION,
  createCommerceAggregateOperationRetention,
} from '../application/commands/retention.js';
export { COMMERCE_APPLICATION_ERRORS } from '../domain/errors/commerce-application-errors.js';
export { COMMERCE_ERRORS } from '../domain/errors/commerce-errors.js';
export { COMMERCE_RULE_ERRORS } from '../domain/errors/commerce-rule-errors.js';
export {
  PLATFORM_FEE_POLICY_NAME,
  contextSchema as platformFeeContextSchema,
  platformFeePolicy,
} from '../policies/platform-fee.js';
export {
  PAYOUT_RELEASE_POLICY_NAME,
  contextSchema as payoutReleaseContextSchema,
  payoutReleasePolicy,
} from '../policies/payout-release.js';
export {
  REFUND_POLICY_NAME,
  contextSchema as refundContextSchema,
  refundPolicy,
} from '../policies/refund.js';

/** The policies whose decided values Commerce may read through Trust & Risk (the composition's allowlist). */
export const COMMERCE_DECIDED_VALUE_POLICIES: readonly string[] = Object.freeze([
  'commerce.platform-fee',
  // FIX-COM-002 Part 3 (P3-D2): the release rule's version values (OD-W6-07)
  'commerce.payout-release',
  // a staff refund reads the values of the decided version too (OD-W6-06)
  'commerce.refund',
]);
export { PENDING_TRANSITION_SINK, RECONCILE_ACTIONS, RECONCILIATION_KINDS };
// G-COM-002-31: a scheduled check that keeps failing
export type { AlertedCheck, CheckAlertPort, CheckRun, CheckRunEnd, NotedCheck };
// G-COM-002-1: the payer's card entry
export type { PaymentEntryDto, PaymentEntryView, PreparePaymentEntryInput };
export type { PayeeOnboardingDto, StartPayeeOnboardingInput };
export type { PayeeOnboardingAddressDto, RenewPayeeOnboardingAddressInput };
export type { GetPayeeSetupInput, OwnPayeeSetupDto, PayeeSetupDto };
export type { OwnPayeeSetupAddressDto, OwnPayeeSetupInput, OwnPayeeSetupStartedDto };
// FIX-COM-004 Part 1: the event table, the system actors, the consumers and the sweep's settings
export {
  BY_FACT,
  COMMERCE_CONSUMER_NAMES,
  COMMERCE_SYSTEM_ACTORS,
  EVENT_OF_FACT,
  EVENT_OF_RECORD,
  NO_EVENT,
  PART_2,
  PROVIDER_ANSWER_ACTOR,
  PROVIDER_WEBHOOK_ACTOR,
  RECONCILE_PAYMENTS_ACTOR,
  RECONCILE_PAYMENTS_SETTINGS,
  RECONCILE_PROVIDER_FACTS_ACTOR,
  RECONCILE_PROVIDER_FACTS_SETTINGS,
  RELEASE_HOLDS_SETTINGS,
  // G-COM-002-31: when a check that keeps failing is told to staff
  CHECK_ALERT_SETTINGS,
  // G-COM-002-6: the payout creation sweep's settings
  CREATE_CAPTURE_PAYOUTS_SETTINGS,
  // re-review N-4: the work-order states Commerce knows, held equal to Service Execution's in apps/api
  WORK_ORDER_STATES_KNOWN,
  WORK_ORDER_STATES_REFUSING_CHARGE,
  // G-COM-002-21: the one rule for how the end of a work order's assignment counts
  assignmentStandingOf,
  isPayable,
};
export type {
  AssignmentEndFacts,
  AssignmentStanding,
} from '../application/commands/assignment-standing.js';
export type {
  CommerceConsumedEvent,
  CommerceConsumerEffect,
  CommerceEventConsumer,
  PayoutCreationRun,
  PayoutCreationSummary,
  ProviderSweepRun,
  ProviderSweepSummary,
  ProviderWebhookOutcome,
  SweepRun,
  SweepSummary,
};
export type {
  ApprovedScopePort,
  ApprovedScopeView,
  CommerceEventActor,
  CommerceFact,
  CommerceOutbox,
  CommerceOutboxEventInput,
  CommercePolicyDecision,
  CommercePolicyPort,
  CommercePolicyRequest,
  CommercePolicyValues,
  OrganizationMembershipPort,
  StaffStandingPort,
  PaymentParties,
  PaymentPartiesPort,
  PayeeBlockState,
  PayeeCompanyPort,
  PayoutRiskPort,
  TechnicianCompletedWork,
  TechnicianWorkPort,
  TransitionContext,
  TransitionSink,
  WorkOrderClaimState,
  WorkOrderClaimsPort,
  WorkRecord,
  WorkRecordsPort,
} from '../application/ports/ports.js';
// FIX-TECH-013: the technician's earnings read
export { EARNINGS_JOB_LIMIT };
export type { EarningsJobDto, EarningsPayoutDto, TechnicianEarningsDto };
// G-COM-005-10: what the API hands over when it refused a staff request
export type { RefusedStaffRequest };
// FIX-CON-010: the company's payout report
export { PAYOUT_REPORT_LIMIT };
export type { ContractorPayoutDto, ContractorPayoutsDto };
export type {
  AdvanceOutcome,
  AuthorizePaymentInput,
  CapturePaymentInput,
  CommandResult,
  CreatePaymentInput,
  FollowUp,
  PaymentCommandData,
  PaymentCommandInput,
  PaymentDto,
  PaymentStatusDto,
  PaymentViewer,
  PayoutAdvanceOptions,
  PayoutCommandData,
  PayoutCommandInput,
  PayoutCommandResult,
  PayoutDto,
  PayoutEvaluationRun,
  PayoutEvaluationSummary,
  UndecidedPayRun,
  UndecidedPaySummary,
  PayoutFollowUp,
  ReconcilePaymentInput,
  ReconcilePayoutInput,
  ReleasePayoutInput,
  StaffPayoutDto,
  RefundDto,
  CustomerRecordDto,
  PayeeAccountDto,
  RecoverCustomerRecordInput,
  RecoverPayeeAccountInput,
  RecoveryAction,
  RecoveryResult,
  ResolveReconciliationItemData,
  ResolveReconciliationItemInput,
  ResolveUnmatchedItemData,
  ResolveUnmatchedItemInput,
  SettleItemOutsideData,
  SettleItemOutsideInput,
  RefundPaymentInput,
  KeptHoldDecisionDto,
  KeptHoldOptionsDto,
  WorkRecordDto,
  StaffPaymentDto,
};

export interface CommerceApplicationDeps {
  /** The request pool: the advance, the queries and the lookups open their own transactions on it. */
  readonly database: Database;
  readonly logger: Logger;
  readonly telemetry?: Telemetry;
  /**
   * The payment provider's registered ports (`registerPaymentProviders`). Absent in every deployable
   * until a provider is chosen (OD-W6-17); tests compose the scripted fake.
   */
  readonly providers?: RegisteredPaymentProviders;
  /**
   * The provider's public browser key that `PreparePaymentEntry` answers with hosted fields
   * (FIX-HO-013 Part 2, P2-1). Composition only: never stored, logged or audited. Never a secret key.
   */
  readonly entryClientKey?: string;
  /** Service Execution's approved scope, on the decision pool. Absent: commands fail closed. */
  readonly approvedScope?: ApprovedScopePort;
  /** Fulfillment and Supply's payer and payee, on the decision pool. Absent: creation fails closed. */
  readonly parties?: PaymentPartiesPort;
  /** Customer & Identity's memberships, on the decision pool. Absent: confirmation fails closed. */
  readonly memberships?: OrganizationMembershipPort;
  /** FIX-COM-005 box 4: whether a colleague may still settle alerts. Absent: nobody confirms a statement. */
  readonly staffStanding?: StaffStandingPort;
  /** Trust & Risk's policy evaluation. Absent: capture and refund are not configured. */
  readonly policy?: CommercePolicyPort;
  /**
   * FIX-COM-002 Part 3 (P3-D3): Trust & Risk's eligibility-block read of the payee, on the decision
   * pool. Absent: every payout's risk hold is unknown, so nothing is eligible.
   */
  readonly riskHolds?: PayoutRiskPort;
  /**
   * G-COM-004-3: Trust & Risk's open-claim read of the work order, on the decision pool. Absent: every
   * payout's claim status is unknown, so nothing is eligible, and no kept hold is charged.
   */
  readonly workOrderClaims?: WorkOrderClaimsPort;
  /**
   * FIX-COM-005 box 4: the records of a job, on the decision pool. Absent: no kept hold is charged.
   */
  readonly workRecords?: WorkRecordsPort;
  /**
   * FIX-COM-002 Part 11 (P11-D2): Marketplace Supply's `contractorExists`, on the decision pool.
   * Absent: starting a payee's onboarding is unavailable (fail closed).
   */
  readonly payeeCompanies?: PayeeCompanyPort;
  /**
   * FIX-TECH-013 (plan D-5 to D-7): the caller's completed work in one company, Supply and Service
   * Execution on the decision pool. Absent: the earnings read is unavailable (fail closed).
   */
  readonly technicianWork?: TechnicianWorkPort;
  /**
   * G-COM-002-31: where staff see a scheduled check that keeps failing (`fixora-worker`: the list of
   * failed jobs). Absent: `noteCheck` counts and tells nothing.
   */
  readonly checkAlerts?: CheckAlertPort;
  /**
   * The transactional outbox every change appends its canonical events through (FIX-COM-004 D-13):
   * the `Outbox` of `@fixora/platform-outbox`. Required unless a test passes its own `transitions`.
   */
  readonly outbox?: CommerceOutbox;
  /** Test-only: a sink replacing the outbox writer (a recording sink, or the pending sink). */
  readonly transitions?: TransitionSink;
  readonly clock?: () => Date;
  readonly newId?: () => string;
}

type Command<I> = (tx: Transaction, input: I) => Promise<CommandResult<PaymentCommandData>>;

export interface CommerceApplication {
  /**
   * G-COM-002-7: asks the provider whether a company's account is active and stores the answer. Each runs
   * outside any transaction, before the command that reads the answer; none of them decides anything.
   */
  readonly payeeStatus: {
    /** Before `authorizePayment`; a person has an item when the answer will stop the hold. */
    readonly askBeforeFirstHold: (input: FirstHoldQuestion) => Promise<void>;
    /** Before a staff decision about a payout; an unknown payout asks nothing. */
    readonly askBeforePayout: (input: PayoutQuestion) => Promise<void>;
    /** After the provider reported a change of an account: the report itself is never believed. */
    readonly askAfterReport: (input: ReportedPayee) => Promise<void>;
  };
  /** G-COM-005-10: after a staff request was refused, outside its transaction; only a two-person rule is recorded. */
  readonly staffRefusals: { readonly record: (input: RefusedStaffRequest) => Promise<void> };
  readonly commands: {
    readonly createPayment: Command<CreatePaymentInput>;
    readonly authorizePayment: Command<AuthorizePaymentInput>;
    readonly adjustAuthorization: Command<AdjustAuthorizationInput>;
    readonly capturePayment: Command<CapturePaymentInput>;
    /** FIX-COM-005 (owner's answer of 2026-12-24): a staff member tries a declined charge again. */
    readonly retryDeclinedCapture: Command<CapturePaymentInput>;
    readonly refundPayment: Command<RefundPaymentInput>;
    /**
     * FIX-COM-005 box 4: what staff decide about the hold of a job that ended after work was started and
     * before it was completed: free it, or, by two people, charge a part or all of it.
     */
    readonly freeKeptHold: Command<FreeKeptHoldInput>;
    readonly proposeKeptHoldCharge: Command<ProposeKeptHoldChargeInput>;
    readonly confirmKeptHoldCharge: Command<ConfirmKeptHoldChargeInput>;
    readonly withdrawKeptHoldCharge: Command<KeptHoldDecisionInput>;
    /** FIX-COM-005 (OD-COM-003-03): a staff member sends a declined refund again. */
    readonly retryDeclinedRefund: Command<RetryDeclinedRefundInput>;
    /** G-COM-005-13: a staff member withdraws a refund that was never sent. */
    readonly withdrawUnsentRefund: Command<WithdrawUnsentRefundInput>;
    /** G-COM-005-40: a staff member writes down that money of a refund was given back another way. */
    readonly proposeRefundOutside: Command<ProposeRefundOutsideInput>;
    /** Another staff member confirms that record; only then it counts. */
    readonly confirmRefundOutside: Command<ConfirmRefundOutsideInput>;
    /** A wrong record no longer waits: by whoever wrote it, or another person who may refund. */
    readonly withdrawRefundOutside: Command<WithdrawRefundOutsideInput>;
    readonly reconcilePayment: Command<ReconcilePaymentInput>;
    /** FIX-COM-002 Part 2 (P2-D3; G-COM-004-8): a person closes an item nothing else settles. */
    readonly resolveReconciliationItem: (
      tx: Transaction,
      input: ResolveReconciliationItemInput,
    ) => Promise<CommandResult<ResolveReconciliationItemData>>;
    /** G-COM-005-9: a staff member asks for one more read of a capture whose amount differs. */
    readonly checkCaptureAgain: (
      tx: Transaction,
      input: CheckCaptureAgainInput,
    ) => Promise<CheckCaptureAgainResult>;
    /**
     * G-COM-005-5, G-COM-005-8: a staff member asks what the provider shows now for every dispute of
     * a disputed payment. Its read is `disputeChecks.run`, after the commit.
     */
    readonly checkPaymentDisputes: (
      tx: Transaction,
      input: CheckPaymentDisputesInput,
    ) => Promise<CheckPaymentDisputesResult>;
    /** G-COM-004-9 (plan D-8): a person closes the item of a report that matches no payment. */
    readonly resolveUnmatchedReconciliationItem: (
      tx: Transaction,
      input: ResolveUnmatchedItemInput,
    ) => Promise<CommandResult<ResolveUnmatchedItemData>>;
    /** FIX-COM-005 box 4: two people end an alert about money that nothing in Fixora settles. */
    readonly settleReconciliationItemOutside: (
      tx: Transaction,
      input: SettleItemOutsideInput,
    ) => Promise<CommandResult<SettleItemOutsideData>>;
    /** FIX-COM-002 Part 3 (P3-D5): a staff member evaluates one payout (OD-W6-07 A). */
    readonly evaluatePayoutEligibility: (
      tx: Transaction,
      input: PayoutCommandInput,
    ) => Promise<PayoutCommandResult>;
    /** FIX-COM-002 Part 3 (P3-D6): a person releases one eligible payout; never automatic. */
    readonly releasePayout: (
      tx: Transaction,
      input: ReleasePayoutInput,
    ) => Promise<PayoutCommandResult>;
    /**
     * FIX-COM-002 Part 10 (owner decision 2026-12-02): a staff member asks again for a payout
     * whose release failed; never automatic.
     */
    readonly retryFailedPayout: (
      tx: Transaction,
      input: ReleasePayoutInput,
    ) => Promise<PayoutCommandResult>;
    /** G-COM-005-9 (C, D): a staff member starts a refused or withheld payout again. */
    readonly startPayoutAgain: (
      tx: Transaction,
      input: ReleasePayoutInput,
    ) => Promise<PayoutCommandResult>;
    /**
     * G-COM-005-9 (owner decision 2026-12-24, test money only): a second staff member asks again,
     * under the same operation id and inside its window, for a payout the provider was too busy to
     * take or could not be reached for; never automatic.
     */
    readonly repeatPayoutRelease: (
      tx: Transaction,
      input: ReleasePayoutInput,
    ) => Promise<PayoutCommandResult>;
    /**
     * FIX-COM-002 Part 8 (G-COM-002-8): a person's `READ` or `CONFIRM` for one release's provider
     * call; nothing is sent and no state is set by hand.
     */
    readonly reconcilePayout: (
      tx: Transaction,
      input: ReconcilePayoutInput,
    ) => Promise<PayoutCommandResult>;
  };
  /**
   * G-COM-002-1 (plan D-1, D-2): `PreparePaymentEntry`, the payer's card entry. It takes no
   * transaction: it opens its own and calls the provider outside any (ADR-0019 PC-4), so a route
   * runs it with no request transaction.
   */
  readonly paymentEntry: {
    readonly prepare: (input: PreparePaymentEntryInput) => Promise<PaymentEntryDto>;
  };
  /**
   * G-COM-002-9 (ADR-0019, amendment 2026-12-24, part B): `RecoverCustomerRecord`, a staff member
   * looks for, confirms or asks again for a homeowner's customer record whose answer was lost. It
   * takes no transaction, as `paymentEntry` (ADR-0019 PC-4), and moves no money.
   */
  readonly customerRecords: {
    readonly recover: (input: RecoverCustomerRecordInput) => Promise<CustomerRecordDto>;
  };
  /**
   * G-COM-002-11 (b): `RecoverPayeeAccount`, the same for a contractor company's account, from an item
   * that names no payment.
   */
  readonly payeeAccounts: {
    readonly recover: (input: RecoverPayeeAccountInput) => Promise<PayeeAccountDto>;
  };
  /**
   * FIX-COM-002 Part 11 (G-COM-002-7; owner decision 2026-12-02): `StartPayeeOnboarding`, a staff
   * member starts one contractor company's hosted onboarding at the provider. It takes no
   * transaction, as `paymentEntry` (ADR-0019 PC-4).
   */
  readonly payeeOnboarding: {
    readonly start: (input: StartPayeeOnboardingInput) => Promise<PayeeOnboardingDto>;
    /** How far the setup of a company is, for staff (FIX-OPSW-008). It asks no provider. */
    readonly read: (input: GetPayeeSetupInput) => Promise<PayeeSetupDto>;
    /** FIX-CON-013: the same for the company's own administrator, whom the route authorised. */
    readonly readOwn: (contractorId: string) => Promise<OwnPayeeSetupDto>;
    /** FIX-CON-013 Part 2: the company's administrator starts the setup, or gets another address for it. */
    readonly startOwn: (input: OwnPayeeSetupInput) => Promise<OwnPayeeSetupStartedDto>;
    readonly renewOwnAddress: (input: OwnPayeeSetupInput) => Promise<OwnPayeeSetupAddressDto>;
    /** G-COM-002-11 (a): `RenewPayeeOnboardingAddress`, for a company that has its account. */
    readonly renewAddress: (
      input: RenewPayeeOnboardingAddressInput,
    ) => Promise<PayeeOnboardingAddressDto>;
  };
  /**
   * FIX-COM-002 Part 3 (P3-D7): the follow-up of a release, run once its transaction committed,
   * outside any transaction. Idempotent and re-runnable; a replayed key passes `noResend`. Part 8:
   * a READ's follow-up (`followUp.read`) sends nothing and writes under the person who asked.
   */
  readonly payoutCalls: {
    readonly advance: (
      followUp: PayoutFollowUp,
      options?: { readonly noResend?: boolean; readonly resolverUserId?: string },
    ) => Promise<AdvanceOutcome>;
  };
  /**
   * G-COM-005-5: reads the provider's list of a payment's disputes and keeps what it found. Run it once
   * the command's transaction committed, outside any transaction. It sends nothing about a dispute.
   */
  readonly disputeChecks: {
    readonly run: (followUp: DisputeCheckFollowUp) => Promise<DisputeCheckFinding | undefined>;
  };
  /**
   * The follow-up of a command that asked the provider (plan D-2, D-4): run it once the command's
   * transaction committed, outside any transaction. Idempotent and re-runnable.
   */
  readonly providerCalls: {
    readonly advance: (
      followUp: FollowUp,
      options?: { readonly resolverUserId?: string; readonly noResend?: boolean },
    ) => Promise<AdvanceOutcome>;
  };
  /** G-COM-005-9: the read a `CheckCaptureAgain` asked for, after its commit, under that person. */
  readonly captureChecks: {
    readonly run: (check: CaptureCheck, userId: string) => Promise<CaptureCheckOutcome>;
  };
  /** Each query runs in its own transaction on the request pool. */
  readonly queries: {
    readonly getPayment: (
      viewer: { readonly kind: 'payer'; readonly userId: string },
      paymentId: string,
    ) => Promise<PaymentDto>;
    readonly getPaymentAsStaff: (paymentId: string) => Promise<StaffPaymentDto>;
    /** FIX-COM-005 box 4 (`GetKeptHoldOptions`): what staff may decide about a kept hold now. */
    readonly getKeptHoldOptions: (
      input: Parameters<typeof getKeptHoldOptions>[1],
    ) => Promise<KeptHoldOptionsDto>;
    /** FIX-OPSW-008 (`GetReconciliationStatus`): the open reconciliation items (staff). */
    readonly listReconciliationItems: (
      status: unknown,
      after?: unknown,
    ) => Promise<ReconciliationItemsDto>;
    /** G-COM-006-3 (`ListUnreadableProviderEvents`): every event of an item about unreadable events (staff). */
    readonly listUnreadableProviderEvents: (input: {
      readonly reconciliationItemId: unknown;
      readonly after: unknown;
    }) => Promise<UnreadableProviderEventsDto>;
    /** FIX-COM-002 Part 3 (P3-D11): one payout with its release requests (staff). */
    readonly getPayoutAsStaff: (payoutId: string) => Promise<StaffPayoutDto>;
    /**
     * FIX-TECH-013 (`GetTechnicianEarnings`): the caller's own completed jobs in one company with
     * their payouts' statuses; never an amount (OD-W6-20 A under FD-11).
     */
    readonly getTechnicianEarnings: (
      viewer: { readonly userId: string },
      contractorId: string,
    ) => Promise<TechnicianEarningsDto>;
    /**
     * FIX-CON-010 (`GetContractorPayouts`): the payouts paid to one company, newest first, with
     * their statuses and the amount paid out (OD-W6-20 A). The route authorises the company.
     */
    readonly getContractorPayouts: (contractorId: string) => Promise<ContractorPayoutsDto>;
    readonly getPaymentStatus: (
      viewer: { readonly kind: 'payer'; readonly userId: string },
      workOrderId: string,
    ) => Promise<PaymentStatusDto>;
    readonly getRefund: (
      viewer: PaymentViewer,
      paymentId: string,
      refundId: string,
    ) => Promise<RefundDto>;
  };
  /** The sink in use, so a composition test can pin it. */
  readonly transitionSink: TransitionSink;
  /**
   * The seven consumers of specification section 10 (FIX-COM-004 D-8), in the `EventConsumer`
   * shape; `fixora-worker` wraps each with `defineEventConsumer` and runs it under `consumeOnce`.
   */
  readonly consumers: readonly CommerceEventConsumer[];
  /**
   * G-COM-DEL-1 (reporting half): the held report of the ADR-0017 account-deletion run, on the
   * composition root's retention registry and intent claim (`consumeOnce`), with this domain's
   * audit writer. `fixora-worker` wraps it with `defineEventConsumer`. It erases nothing.
   */
  readonly erasureHeldReportConsumer: (ports: {
    readonly retention: readonly CommerceRetentionEntry[];
    readonly claimOnce: CommerceClaimOnce;
  }) => CommerceHeldReportConsumer;
  readonly jobs: {
    /** `ReconcilePayments`, part 1 (D-7): record-only; never calls a provider. */
    readonly reconcilePayments: (run?: SweepRun) => Promise<SweepSummary>;
    /**
     * FIX-COM-004 Part 3 (P3-D1 to P3-D12): `ReconcilePayments`, the provider-calling half, which
     * `fixora-worker` runs on the `payments` queue (ADR-0019 PC-11). Restores and settles kept
     * webhook facts, re-joins held ones, hands the rest to a person, and reads unknown calls when a
     * provider is composed (none is, OD-W6-17). Never sends a call.
     */
    readonly reconcileProviderFacts: (run?: ProviderSweepRun) => Promise<ProviderSweepSummary>;
    /**
     * G-COM-002-6 (FIX-COM-002 Part 4): records the provider's card fee of each confirmed capture
     * and creates its payout `NOT_ELIGIBLE`. `fixora-worker` runs it on the `payments` queue after
     * the provider sweep. Reads the provider, never sends a call, and releases nothing.
     */
    readonly createCapturePayouts: (run?: PayoutCreationRun) => Promise<PayoutCreationSummary>;
    /**
     * FIX-COM-002 Part 9 (`EvaluatePayouts`): evaluates each payout still `NOT_ELIGIBLE` and holds
     * the eligible ones for a person's release. It never releases and never calls a provider.
     * Without the policy and risk ports composed, nothing is eligible.
     */
    readonly evaluatePayouts: (run?: PayoutEvaluationRun) => Promise<PayoutEvaluationSummary>;
    /**
     * FIX-COM-005 box 4: opens one item for each payment whose company's pay waits only because an owner's
     * rule is missing. It asks no provider, pays nothing and decides nothing. `fixora-worker` runs it after
     * `evaluatePayouts`.
     */
    readonly tellOfUndecidedPay: (run?: UndecidedPayRun) => Promise<UndecidedPaySummary>;
    /**
     * G-COM-002-7: asks the provider about the companies whose waiting payouts lack only that answer.
     * `fixora-worker` runs it on the `payments` queue; it holds a payout for which the answer was the last
     * thing missing, and releases none.
     */
    readonly readPayeeStatuses: (run?: PayoutEvaluationRun) => Promise<PayeeStatusesSummary>;
    /** FIX-COM-005 box 4, row 17: the provider's lists of payouts against what Fixora knows; it moves nothing. */
    readonly comparePayouts: (run?: PayoutComparisonRun) => Promise<PayoutComparisonSummary>;
    /** G-COM-006-1: looks at each card hold that is not charged yet, and tells staff of its end; it moves nothing. */
    readonly watchCardHolds: (run?: CardHoldsRun) => Promise<CardHoldsSummary>;
    /**
     * G-COM-004-1 step 3 (ADR-0023): the regular check that frees the card hold of each job that ended
     * before a charge. `fixora-worker` runs it on the `payments` queue. It needs the provider and the
     * `approvedScope` and `parties` ports; it is the one job that sends a call, and only that call.
     */
    readonly releaseHolds: (run?: ReleaseHoldsRun) => Promise<ReleaseHoldsSummary>;
    /**
     * G-COM-002-31: notes how one run of a check ended. The fifth counted failure in a row opens one
     * record for staff through `checkAlerts`; the first run that works closes it. It moves no money.
     */
    readonly noteCheck: (check: AlertedCheck, run: CheckRun) => Promise<NotedCheck>;
  };
  /**
   * FIX-COM-004 Part 2 (P2-D4, P2-D8): `ProcessProviderWebhook`, the `PaymentWebhookRecorder` the
   * API's payments webhook route takes. It runs in the receipt's transaction and never opens one.
   * No deployable composes it until a provider is chosen (OD-W6-17) and the Part 3 sweep exists.
   */
  readonly providerWebhooks: {
    /** The record with what it did (tests, a later sweep's report). */
    readonly record: (
      transaction: Transaction,
      delivery: PaymentWebhookFact,
    ) => Promise<ProviderWebhookOutcome>;
    /** The same record in the route's `PaymentWebhookRecorder` shape. */
    readonly recorder: {
      readonly record: (
        transaction: Transaction,
        delivery: PaymentWebhookFact,
      ) => Promise<ProviderWebhookOutcome['kind']>;
      /** G-COM-006-3: an authentic event the adapter cannot read; it tells a person and moves nothing. */
      readonly recordUnreadable: (
        transaction: Transaction,
        event: UnreadableEvent,
      ) => Promise<UnreadableEventOutcome>;
    };
  };
}

function createRuntime(deps: CommerceApplicationDeps, sink: TransitionSink): CommerceRuntime {
  const telemetry = deps.telemetry ?? NOOP_TELEMETRY;
  return Object.freeze({
    payments: paymentRepository,
    operations: operationRepository,
    intents: intentRepository,
    reconciliation: reconciliationRepository,
    providerEvents: providerEventRepository,
    profiles: customerPaymentProfileRepository,
    payeeReferences: payeeReferenceRepository,
    payeeStatuses: payeeStatusRepository,
    unreadableEvents: unreadableEventRepository,
    keptHolds: keptHoldRepository,
    settlements: itemSettlementRepository,
    database: deps.database,
    providers: deps.providers,
    approvedScope: deps.approvedScope,
    parties: deps.parties,
    memberships: deps.memberships,
    staffStanding: deps.staffStanding,
    policy: deps.policy,
    workOrderClaims: deps.workOrderClaims,
    workRecords: deps.workRecords,
    transitions: sink,
    logger: deps.logger.child({ domain: 'commerce' }),
    counter: telemetry.counter(COMMERCE_COMMANDS_COUNTER),
    audit: (tx: Transaction, input: AuditEventInput) => recordAuditEvent(tx, input),
    auditedReason: async (tx: Transaction, auditId: string) =>
      (await revealAuditEventText(tx, auditId))?.reason ?? null,
    clock: deps.clock ?? (() => new Date()),
    newId: deps.newId ?? randomUUID,
  });
}

export function composeCommerceApplication(deps: CommerceApplicationDeps): CommerceApplication {
  if (!isRecord(deps) || !isRecord(deps.database) || !isRecord(deps.logger)) {
    throw new TypeError('composeCommerceApplication: database and logger are required');
  }
  const sink = sinkOf(deps);
  // review MINOR-3 (G-COM-002-3): a provider may be composed only with a real transition writer;
  // with the pending sink every applied answer's move would go unpublished (FIX-COM-004)
  // review MINOR-1: an allow-list, the writer or a test's recording sink, never anything else
  if (
    deps.providers !== undefined &&
    (sink === PENDING_TRANSITION_SINK || (sink.kind !== 'OUTBOX' && sink.kind !== 'TEST'))
  ) {
    throw new TypeError(
      'composeCommerceApplication: a payment provider needs a transition writer (FIX-COM-004); the pending sink publishes nothing',
    );
  }
  const runtime = createRuntime(deps, sink);
  const payoutRuntime: PayoutRuntime = Object.freeze({
    ...runtime,
    payoutRecords: payoutRepository,
    consumedFacts: consumedFactRepository,
    payeeReferences: payeeReferenceRepository,
    releaseIntents: payoutReleaseIntentRepository,
    payoutReviews: payoutOutcomeReviewRepository,
    riskHolds: deps.riskHolds,
  });
  const checkAlertRuntime: CheckAlertRuntime = Object.freeze({
    ...runtime,
    checkFailures: checkFailureRepository,
    checkAlerts: deps.checkAlerts,
  });
  const entryRuntime: PaymentEntryRuntime = Object.freeze({
    ...runtime,
    customerReferences: customerReferenceIntentRepository,
    payeeReferences: payeeReferenceRepository,
    entryClientKey: deps.entryClientKey,
  });
  const onboardingRuntime: PayeeOnboardingRuntime = Object.freeze({
    ...runtime,
    onboardingIntents: payeeOnboardingIntentRepository,
    payeeCompanies: deps.payeeCompanies,
  });
  const resolveRuntime: PayoutRuntime & CustomerReferenceRuntime = Object.freeze({
    ...payoutRuntime,
    customerReferences: customerReferenceIntentRepository,
  });
  const savedAnswersRuntime: SavedAnswersRuntime = Object.freeze({
    ...resolveRuntime,
    onboardingIntents: payeeOnboardingIntentRepository,
  });
  return Object.freeze({
    paymentEntry: Object.freeze({
      prepare: (input: PreparePaymentEntryInput) => preparePaymentEntryCommand(entryRuntime, input),
    }),
    customerRecords: Object.freeze({
      recover: (input: RecoverCustomerRecordInput) =>
        recoverCustomerRecordCommand(entryRuntime, input),
    }),
    payeeAccounts: Object.freeze({
      recover: (input: RecoverPayeeAccountInput) =>
        recoverPayeeAccountCommand(onboardingRuntime, input),
    }),
    payeeOnboarding: Object.freeze({
      start: (input: StartPayeeOnboardingInput) =>
        startPayeeOnboardingCommand(onboardingRuntime, input),
      read: (input: GetPayeeSetupInput) => getPayeeSetup(onboardingRuntime, input),
      readOwn: (contractorId: string) => getOwnPayeeSetup(onboardingRuntime, contractorId),
      startOwn: (input: OwnPayeeSetupInput) => startOwnPayeeSetupCommand(onboardingRuntime, input),
      renewOwnAddress: (input: OwnPayeeSetupInput) =>
        renewOwnPayeeSetupAddressCommand(onboardingRuntime, input),
      renewAddress: (input: RenewPayeeOnboardingAddressInput) =>
        renewPayeeOnboardingAddressCommand(onboardingRuntime, input),
    }),
    payeeStatus: Object.freeze({
      askBeforeFirstHold: (input: FirstHoldQuestion) => askBeforeFirstHold(runtime, input),
      askBeforePayout: (input: PayoutQuestion) => askBeforePayout(payoutRuntime, input),
      askAfterReport: async (input: ReportedPayee) => {
        await askAfterReport(runtime, input);
      },
    }),
    staffRefusals: Object.freeze({
      record: (input: RefusedStaffRequest) => recordRefusedSecondPerson(runtime, input),
    }),
    commands: Object.freeze({
      createPayment: (tx, input) => createPaymentCommand(runtime, tx, input),
      authorizePayment: (tx, input) => authorizePaymentCommand(runtime, tx, input),
      adjustAuthorization: (tx, input) => adjustAuthorizationCommand(runtime, tx, input),
      capturePayment: (tx, input) => capturePaymentCommand(runtime, tx, input),
      retryDeclinedCapture: (tx, input) => retryDeclinedCaptureCommand(runtime, tx, input),
      refundPayment: (tx, input) => refundPaymentCommand(runtime, tx, input),
      freeKeptHold: (tx, input) => freeKeptHoldCommand(runtime, tx, input),
      proposeKeptHoldCharge: (tx, input) => proposeKeptHoldChargeCommand(runtime, tx, input),
      confirmKeptHoldCharge: (tx, input) => confirmKeptHoldChargeCommand(runtime, tx, input),
      withdrawKeptHoldCharge: (tx, input) => withdrawKeptHoldChargeCommand(runtime, tx, input),
      retryDeclinedRefund: (tx, input) => retryDeclinedRefundCommand(runtime, tx, input),
      withdrawUnsentRefund: (tx, input) => withdrawUnsentRefundCommand(runtime, tx, input),
      proposeRefundOutside: (tx, input) => proposeRefundOutsideCommand(runtime, tx, input),
      confirmRefundOutside: (tx, input) => confirmRefundOutsideCommand(runtime, tx, input),
      withdrawRefundOutside: (tx, input) => withdrawRefundOutsideCommand(runtime, tx, input),
      reconcilePayment: (tx, input) => reconcilePaymentCommand(runtime, tx, input),
      resolveReconciliationItem: (tx, input) =>
        resolveReconciliationItemCommand(resolveRuntime, tx, input),
      checkCaptureAgain: (tx, input) => checkCaptureAgainCommand(payoutRuntime, tx, input),
      checkPaymentDisputes: (tx, input) => checkPaymentDisputesCommand(runtime, tx, input),
      resolveUnmatchedReconciliationItem: (tx, input) =>
        resolveUnmatchedItemCommand(onboardingRuntime, tx, input),
      settleReconciliationItemOutside: (tx, input) =>
        settleItemOutsideCommand(savedAnswersRuntime, tx, input),
      evaluatePayoutEligibility: (tx, input) =>
        evaluatePayoutEligibilityCommand(payoutRuntime, tx, input),
      releasePayout: (tx, input) => releasePayoutCommand(payoutRuntime, tx, input),
      retryFailedPayout: (tx, input) => retryFailedPayoutCommand(payoutRuntime, tx, input),
      repeatPayoutRelease: (tx, input) => repeatPayoutReleaseCommand(payoutRuntime, tx, input),
      startPayoutAgain: (tx, input) => startPayoutAgainCommand(payoutRuntime, tx, input),
      reconcilePayout: (tx, input) => reconcilePayoutCommand(payoutRuntime, tx, input),
    } satisfies CommerceApplication['commands']),
    disputeChecks: Object.freeze({
      run: (followUp: DisputeCheckFollowUp) => runDisputeCheck(payoutRuntime, followUp),
    }),
    payoutCalls: Object.freeze({
      advance: (
        followUp: PayoutFollowUp,
        options: { readonly noResend?: boolean; readonly resolverUserId?: string } = {},
      ) =>
        followUp.read === true
          ? advancePayoutRelease(payoutRuntime, followUp.operationId, {
              read: true,
              // a staff READ's advance writes under that person (as the payment READ does)
              actor:
                options.resolverUserId === undefined
                  ? PROVIDER_ANSWER_ACTOR
                  : { type: 'user', id: options.resolverUserId },
            })
          : advancePayoutRelease(payoutRuntime, followUp.operationId, {
              ...(options.noResend === true ? { noResend: true } : {}),
              // P3-D13: what the after-commit step writes is the system actor's
              actor: PROVIDER_ANSWER_ACTOR,
            }),
    }),
    captureChecks: Object.freeze({
      run: (check: CaptureCheck, userId: string) => runCaptureCheck(payoutRuntime, check, userId),
    }),
    providerCalls: Object.freeze({
      advance: (
        followUp: FollowUp,
        options: { readonly resolverUserId?: string; readonly noResend?: boolean } = {},
      ) =>
        advancePaymentIntent(runtime, followUp.operationId, {
          read: followUp.read,
          ...(followUp.sendAgain === true ? { sendAgain: true } : {}),
          ...(followUp.paymentMethodReference === undefined
            ? {}
            : { paymentMethodReference: followUp.paymentMethodReference }),
          ...(options.resolverUserId === undefined
            ? {}
            : { resolverUserId: options.resolverUserId }),
          ...(options.noResend === true ? { noResend: true } : {}),
          // FIX-COM-004 D-5: what the after-commit step writes is the system actor's; review MINOR-5:
          // a staff READ's advance (a re-send, a bound read) writes under that person
          actor:
            options.resolverUserId === undefined
              ? PROVIDER_ANSWER_ACTOR
              : { type: 'user', id: options.resolverUserId },
        }),
    }),
    queries: Object.freeze({
      getPayment: (viewer: { readonly kind: 'payer'; readonly userId: string }, id: string) =>
        getPayment(runtime, viewer, id),
      getPaymentAsStaff: (id: string) => getPaymentAsStaff(payoutRuntime, id),
      getKeptHoldOptions: (input: Parameters<typeof getKeptHoldOptions>[1]) =>
        getKeptHoldOptions(runtime, input),
      listReconciliationItems: (status: unknown, after?: unknown) =>
        listReconciliationItems(runtime, status, after),
      listUnreadableProviderEvents: (input: Parameters<typeof listUnreadableProviderEvents>[1]) =>
        listUnreadableProviderEvents(runtime, input),
      getPayoutAsStaff: (id: string) => getPayoutAsStaff(payoutRuntime, id),
      getTechnicianEarnings: (viewer: { readonly userId: string }, contractorId: string) =>
        getTechnicianEarnings(
          { ...runtime, payoutRecords: payoutRepository, technicianWork: deps.technicianWork },
          viewer,
          contractorId,
        ),
      getContractorPayouts: (contractorId: string) =>
        getContractorPayouts({ ...runtime, payoutRecords: payoutRepository }, contractorId),
      getPaymentStatus: (viewer: { readonly kind: 'payer'; readonly userId: string }, id: string) =>
        getPaymentStatus(runtime, viewer, id),
      getRefund: (viewer: PaymentViewer, paymentId: string, refundId: string) =>
        getRefund(runtime, viewer, paymentId, refundId),
    }),
    transitionSink: sink,
    consumers: createCommerceConsumers(runtime, consumedFactRepository),
    erasureHeldReportConsumer: (
      ports: Parameters<CommerceApplication['erasureHeldReportConsumer']>[0],
    ) =>
      createCommerceHeldReportConsumer({
        audit: runtime.audit,
        retention: ports.retention,
        claimOnce: ports.claimOnce,
      }),
    jobs: Object.freeze({
      // FIX-COM-002 Part 6 (G-COM-002-8): the payment half, then the payout release half, in one run
      reconcilePayments: async (run?: SweepRun) => {
        // G-COM-002-13: first the saved answers nobody compared, so a contradiction gets its own item
        // before a later step finds the same request undecided
        const answers = await compareSavedAnswersSweep(savedAnswersRuntime, run);
        if (answers.interrupted) return answers;
        const payments = await reconcilePaymentsSweep(runtime, run);
        const both = Object.freeze({
          examined: answers.examined + payments.examined,
          outcomes: Object.freeze({ ...answers.outcomes, ...payments.outcomes }),
          interrupted: payments.interrupted,
        });
        if (both.interrupted) return both;
        const releases = await reconcilePayoutReleasesSweep(payoutRuntime, run);
        return Object.freeze({
          examined: both.examined + releases.examined,
          outcomes: Object.freeze({ ...both.outcomes, ...releases.outcomes }),
          interrupted: releases.interrupted,
        });
      },
      reconcileProviderFacts: (run?: ProviderSweepRun) =>
        reconcileProviderFactsSweep(runtime, run, payoutRuntime),
      tellOfUndecidedPay: createTellOfUndecidedPay(payoutRuntime),
      evaluatePayouts: createEvaluatePayoutsSweep(
        Object.freeze({ ...payoutRuntime, checkFailures: checkFailureRepository }),
      ),
      readPayeeStatuses: createReadPayeeStatusesJob(
        Object.freeze({ ...payoutRuntime, checkFailures: checkFailureRepository }),
      ),
      noteCheck: (check: AlertedCheck, run: CheckRun) => noteCheck(checkAlertRuntime, check, run),
      createCapturePayouts: createCapturePayoutsJob(payoutRuntime),
      comparePayouts: createComparePayoutsJob(
        Object.freeze({ ...payoutRuntime, payoutComparisons: payoutComparisonRepository }),
      ),
      watchCardHolds: createWatchCardHoldsJob(
        Object.freeze({ ...payoutRuntime, holdLooks: holdLookRepository }),
      ),
      releaseHolds: createReleaseHoldsSweep(payoutRuntime),
    }),
    providerWebhooks: Object.freeze({
      record: (transaction: Transaction, delivery: PaymentWebhookFact) =>
        recordProviderWebhook(
          runtime,
          runtime.providerEvents,
          transaction,
          delivery,
          payoutRuntime,
        ),
      recorder: Object.freeze({
        record: async (transaction: Transaction, delivery: PaymentWebhookFact) => {
          const recorded = await recordProviderWebhook(
            runtime,
            runtime.providerEvents,
            transaction,
            delivery,
            payoutRuntime,
          );
          return recorded.kind;
        },
        recordUnreadable: (transaction: Transaction, event: UnreadableEvent) =>
          recordUnreadableEvent(runtime, transaction, event),
      }),
    }),
  });
}

/** The outbox writer over this domain's own repositories, or a test's sink (D-13). */
function sinkOf(deps: CommerceApplicationDeps): TransitionSink {
  if (deps.transitions !== undefined) return deps.transitions;
  if (!isRecord(deps.outbox) || typeof deps.outbox.append !== 'function') {
    throw new TypeError(
      'composeCommerceApplication: outbox is required (FIX-COM-004 D-13): events are written in the transaction of their change',
    );
  }
  return createOutboxTransitionSink({
    outbox: deps.outbox,
    readers: {
      payments: paymentRepository,
      reconciliation: reconciliationRepository,
      payoutRecords: payoutRepository,
    },
  });
}
