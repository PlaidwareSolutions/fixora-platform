/**
 * @fixora/platform-payments (FIX-COM-006 Part 1).
 *
 * The payments capability: the `PaymentGateway` and `MarketplacePayoutProvider` ports (Initial
 * Deployment Specification section 41), strict validation of every provider answer, the provider-call
 * record of ADR-0019 (Proposed; OD-W6-24) run in the caller's transaction, provider facts only this
 * package creates, and the normalisation of verified payment webhooks. Server-only and vendor-neutral:
 * no provider is selected (OD-W6-17), no SDK is imported, no configuration is read and no network call
 * is made here. The scripted fake and the test fact builder live on
 * `@fixora/platform-payments/testing`.
 */
export {
  MONEY_OPERATION_SUBJECT,
  MUTATING_OPERATIONS,
  PAYEE_STATUSES,
  PAYMENT_FACT_SUBJECTS,
  PAYMENT_GATEWAY_METHODS,
  PAYOUT_PROVIDER_METHODS,
  isMoneyOperation,
  isMutatingOperation,
} from './ports.js';
export type {
  AdjustAuthorizationInput,
  AuthorizeInput,
  CaptureInput,
  CreateCustomerReferenceInput,
  CreatePaymentEntryInput,
  CreatePayoutInput,
  CustomerReferenceAnswer,
  MarketplacePayoutProvider,
  MoneyCallAnswer,
  MoneyCallStatus,
  MoneyOperation,
  MutatingAnswers,
  MutatingInputs,
  MutatingOperation,
  OnboardPayeeInput,
  PayeeOnboardingAnswer,
  PayeeStatus,
  PayeeStatusAnswer,
  PaymentEntry,
  PaymentFactSubject,
  PaymentGateway,
  PaymentGatewayMethod,
  PaymentProviders,
  PaymentStatusQuery,
  PayoutProviderMethod,
  ProviderReference,
  RefundInput,
  StatusAnswer,
  StatusQuery,
} from './ports.js';
export { PROVIDER_REFERENCE_PATTERN, isProviderReference } from './answers.js';
export { FACT_OUTCOMES, isPaymentProviderFact } from './facts.js';
export type {
  PaymentFactOrigin,
  PaymentFactOriginKind,
  PaymentFactOutcome,
  PaymentProviderFact,
} from './facts.js';
export {
  PAYMENT_CALL_LEASE_SECONDS,
  claimPaymentCall,
  completePaymentCall,
  dispatchPaymentCall,
  paymentCallFingerprint,
  readPaymentCall,
  resolvePaymentCall,
} from './calls.js';
export type {
  ClaimOutcome,
  ClaimPaymentCallInput,
  DispatchedPaymentCall,
  PaymentCallClaim,
  PaymentCallRequest,
  PaymentCallResult,
  PaymentCallState,
  ResolveOutcome,
} from './calls.js';
export {
  isPaymentStatusRead,
  paymentFactFromRead,
  readPayeeStatus,
  readPaymentStatus,
  readPayoutStatus,
} from './reads.js';
export type { PaymentStatusRead } from './reads.js';
export { PAYMENT_WEBHOOK_OUTCOMES, readPaymentWebhook } from './webhook-facts.js';
export type { PaymentWebhookFact } from './webhook-facts.js';
export { PAYMENT_CALLS_TABLE, PAYMENT_CALL_AMOUNTS_TABLE } from './sql.js';
