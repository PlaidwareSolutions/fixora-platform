/**
 * @fixora/platform-payments/facts (FIX-COM-006 review minor): the provider-fact type and its
 * recogniser, for pure rules (Commerce's state machines). Imports nothing at run time but the port
 * constants: no SQL, no `node:crypto`. The mint is never exported.
 */
export { FACT_OUTCOMES, isPaymentProviderFact } from './facts.js';
export type {
  PaymentFactAsk,
  PaymentFactOrigin,
  PaymentFactOriginKind,
  PaymentFactOutcome,
  PaymentProviderFact,
} from './facts.js';
export {
  FIXORA_INITIATED_SUBJECT_OPERATION,
  PAYMENT_FACT_SUBJECTS,
  isFixoraInitiatedSubject,
} from './ports.js';
export type { FixoraInitiatedSubject, PaymentFactSubject } from './ports.js';
