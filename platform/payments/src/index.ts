/**
 * @fixora/platform-payments (FIX-COM-006 Part 1).
 *
 * The payments capability: the `PaymentGateway` and `MarketplacePayoutProvider` ports (Initial
 * Deployment Specification section 41), strict validation of every provider answer, the provider-call
 * record of ADR-0019 (Accepted 2026-11-25; OD-W6-24), written only in transactions of this package's own, provider facts only this
 * package creates, and the normalisation of verified payment webhooks. Server-only and vendor-neutral:
 * no provider is selected (OD-W6-17), no SDK is imported, no configuration is read and no network call
 * is made here. The scripted fake and the test fact builder live on
 * `@fixora/platform-payments/testing`.
 */
export {
  MONEY_OPERATION_SUBJECT,
  MUTATING_OPERATIONS,
  PAYEE_STATUSES,
  PAYMENT_DISPUTE_STAGES,
  PAYMENT_FACT_SUBJECTS,
  PAYMENT_GATEWAY_METHODS,
  PAYOUT_PROVIDER_METHODS,
  isMoneyOperation,
  isMutatingOperation,
  isRecordOperation,
} from './ports.js';
export type {
  AdjustAuthorizationInput,
  ReleaseAuthorizationAnswer,
  ReleaseAuthorizationInput,
  ReplaceAuthorizationInput,
  AuthorizeInput,
  CaptureInput,
  CreateCustomerReferenceInput,
  CreatePaymentEntryInput,
  CreatePayoutInput,
  CreatedRecord,
  CreatedRecordQuery,
  CustomerReferenceAnswer,
  DisputeListAnswer,
  DisputeListItem,
  MarketplacePayoutProvider,
  MoneyCallAnswer,
  MoneyCallStatus,
  MoneyOperation,
  MutatingAnswers,
  MutatingInputs,
  MutatingOperation,
  OnboardPayeeInput,
  OnboardingAddress,
  PayeeOnboardingAnswer,
  PayeeStatus,
  PayeeStatusAnswer,
  PaymentEntry,
  PaymentDisputeDetail,
  PaymentDisputeStage,
  PaymentDisputeStanding,
  PaymentFactSubject,
  PaymentGateway,
  PaymentGatewayMethod,
  PaymentProviders,
  PaymentStatusQuery,
  PayoutProviderMethod,
  ProviderReference,
  RecordOperation,
  RefundInput,
  HoldListAnswer,
  HoldListItem,
  PlatformFeeStanding,
  PayoutListAnswer,
  PayoutListItem,
  RefundListAnswer,
  RefundListItem,
  StatusAnswer,
  StatusQuery,
  StatusReadScope,
} from './ports.js';
export {
  PAYMENT_WEBHOOK_ACKNOWLEDGED_ONLY,
  UNREADABLE_EVENT_ACCOUNT_PATTERN,
  UNREADABLE_EVENT_ID_PATTERN,
  UNREADABLE_EVENT_TYPE_PATTERN,
  type UnreadablePaymentEvent,
  acknowledgedOnlyPayload,
  acknowledgedOnlyReason,
  payeeChangedPayload,
  payeeChangedReference,
  unreadableEventOf,
  unreadableEventPayload,
  unreadableReceiptId,
} from './acknowledged.js';
export { PROVIDER_REFERENCE_PATTERN, isProviderReference } from './answers.js';
export { FIXORA_INITIATED_SUBJECT_OPERATION, isFixoraInitiatedSubject } from './ports.js';
export type { FixoraInitiatedSubject } from './ports.js';
export { FACT_OUTCOMES, isPaymentProviderFact } from './facts.js';
export type {
  PaymentFactAsk,
  PaymentFactOrigin,
  PaymentFactOriginKind,
  PaymentFactOutcome,
  PaymentProviderFact,
} from './facts.js';
/*
 * Review C2: composed ports are registered once, by a deployable's composition root; every function
 * that calls a provider takes only registered ports.
 */
export { isRegisteredPaymentProviders, registerPaymentProviders } from './providers.js';
export type { RegisteredPaymentProviders } from './providers.js';
/*
 * Review C5: the one way to call the provider is the orchestrator, whose claim, dispatch and completion
 * commit in transactions of their own (ADR-0019 PC-3, PC-4); the step functions are not exported.
 */
export {
  COMPLETION_ATTEMPTS,
  PAYMENT_CALL_LEASE_SECONDS,
  callPaymentProvider,
  PAYMENT_CALL_REPEAT_WINDOW_SECONDS,
  isPaymentCallInLease,
  isPaymentCallInRepeatWindow,
  paymentCallFingerprint,
  readPaymentCall,
  readPaymentCallStanding,
  resolvePaymentCall,
} from './calls.js';
export type {
  CallOutcome,
  PaymentCallOptions,
  PaymentCallRequest,
  PaymentCallResult,
  PaymentCallStanding,
  PaymentCallState,
  ResolveOutcome,
} from './calls.js';
export {
  observeProviderFact,
  readCaptureProcessingFee,
  readHold,
  readChargeDisputes,
  readAccountPayouts,
  readChargeRefunds,
  readPayeeStatus,
  rejoinPaymentFact,
} from './reads.js';
export type { CaptureFeeReading, HoldReading } from './reads.js';
export { askOnboardingAddress } from './onboarding-address.js';
export {
  NAMED_REQUEST_UNCLEAR,
  PAYMENT_WEBHOOK_OUTCOMES,
  heldOperationIdOf,
  readPaymentWebhook,
  restoreRecordedWebhookFact,
  settleCallFromWebhook,
  settleFromRecordedEvent,
} from './webhook-facts.js';
export type {
  NamedPayoutRequest,
  PaymentWebhookFact,
  RecordedWebhookFact,
  WebhookSettlementOutcome,
} from './webhook-facts.js';
export {
  type ClosedCallDoubt,
  closedCallDoubts,
  closedCallLastShown,
  closedCallShowedCharge,
  type ClosedCallReadOfObject,
  listHoldReads,
  isClosedCallReadReplaced,
  latestClosedCallRead,
  readClosedCall,
} from './closed-calls.js';
export type {
  ClosedCallFinding,
  HoldShown,
  ClosedCallRead,
  ClosedCallReadOutcome,
  KeptClosedCallRead,
} from './closed-calls.js';
export {
  paymentCallRepeatableUntil,
  readHoldsSinceRequest,
  readNothingTaken,
} from './not-taken.js';
export type { HoldsRead, NotTakenRead, NotTakenScope } from './not-taken.js';
export {
  NEXT_EVENT_ORDER_SQL,
  checkPlaceSql,
  countedOrNull,
  eventOrderSql,
  isCounted,
  isStartUnknownSql,
} from './event-order.js';
export type { EventOrder } from './event-order.js';
export { confirmCreatedRecord, findCreatedRecord } from './created-records.js';
export type {
  ConfirmRecordOutcome,
  CreatedRecordOptions,
  CreatedRecordSearch,
  RecordCallRequest,
} from './created-records.js';
export {
  findCallOfAnswer,
  listCallsOfAnswer,
  listCallsSharingAnswer,
  listOwnAnswers,
  listUncomparedAnswers,
  markAnswerCompared,
  readUncomparedAnswer,
} from './call-answers.js';
export type { OwnAnswer, UncomparedAnswer, UncomparedAnswersPage } from './call-answers.js';
export {
  hasUncomparedRecord,
  listUncomparedRecords,
  markRecordsCompared,
} from './record-answers.js';
export {
  latestPayoutFailureRead,
  latestSilentPayoutRead,
  standingPayoutFindings,
  newestPayoutReadOf,
  payoutReadOfId,
  readSilentPayout,
  readPayoutByList,
  readStuckPayout,
} from './silent-payouts.js';
export type {
  PayoutFailureRead,
  PayoutReadBasis,
  SilentPayoutFinding,
  KeptPayoutRead,
  SilentPayoutRead,
  SilentPayoutReadOutcome,
} from './silent-payouts.js';
export {
  PAYMENT_CALLS_TABLE,
  PAYMENT_CALL_AMOUNTS_TABLE,
  PAYMENT_CALL_ANSWERS_TABLE,
  PAYMENT_CLOSED_CALL_READS_TABLE,
  PAYMENT_PAYOUT_READS_TABLE,
} from './sql.js';
// G-PROD-006-5: monitoring of incoming payment reports
export {
  REFUSED_REPORT_ALERT,
  REPORT_ARRIVAL_ALERT,
  isPaymentReportOverdue,
} from './report-arrival.js';
export type { ReportArrivalQuestion } from './report-arrival.js';
