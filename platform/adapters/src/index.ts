/**
 * @fixora/platform-adapters (FIX-PLAT-008).
 *
 * Provider adapter conventions: the call context every provider port receives, the four
 * normalised provider failure codes in the `PROVIDER` category of `@fixora/platform-errors`, and
 * the helpers that build and recognise them. Browser-safe and vendor-neutral. Nothing here selects
 * a provider, imports an SDK, performs I/O, reads configuration, logs, retries or times out: a
 * concrete adapter does those things in its owning capability, behind a capability-named port
 * that business code depends on instead of the SDK (Architecture Constitution section 14). The
 * deterministic test fake lives on `@fixora/platform-adapters/testing`.
 */
export { NEVER_CANCELLED } from './context.js';
export type { ProviderCallContext, ProviderCancellation } from './context.js';
export {
  MAX_PROVIDER_LABEL_LENGTH,
  PROVIDER_ERRORS,
  PROVIDER_FAILURE_OUTCOME,
  PROVIDER_INVALID_RESPONSE,
  PROVIDER_OUTCOME_UNKNOWN,
  PROVIDER_REJECTED,
  PROVIDER_UNAVAILABLE,
  accessRefusedFailure,
  isAccessRefused,
  isProviderFailure,
  isProviderLabel,
  providerFailure,
  providerOutcome,
} from './failure.js';
export type { ProviderFailureCode, ProviderFailureInput, ProviderOutcome } from './failure.js';
