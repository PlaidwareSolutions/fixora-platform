import type { MultimodalReasoningProvider } from '../ports.js';
import type { AiProviderSelection } from './config.js';
import { createAnthropicProvider, type RequestLimits } from './anthropic.js';
import { priceOf } from './prices.js';

export {
  AI_PROVIDERS,
  PRODUCTION_PROVIDER_TERMS_SIGNED,
  aiProviderSelectionFrom,
  diagnosisAiSection,
} from './config.js';
export type { AiProviderSelection, DiagnosisAiConfig } from './config.js';

/**
 * The model the real provider runs, named once (ADR-0016). A different model is a new price row, a
 * new registered `ModelVersion` and a reviewed change here, never a variable.
 */
export const REAL_PROVIDER_MODEL = 'claude-sonnet-5-5';

/**
 * Engineering bounds of one request (the bake-off ran with 4000 output tokens). Not business values;
 * a change is a reviewed change here.
 */
export const REAL_PROVIDER_LIMITS: RequestLimits = Object.freeze({
  maxOutputTokens: 4000,
  maxImages: 20,
  maxTextChars: 60_000,
});

/**
 * The real provider a non-`none` selection names. This is the one composition point of the vendor
 * adapter; `none` has no provider (the caller composes no analysis). `fetch` is a test seam.
 */
export function createRealProvider(
  selection: Exclude<AiProviderSelection, { provider: 'none' }>,
  seams: { readonly fetch?: typeof fetch } = {},
): MultimodalReasoningProvider {
  return createAnthropicProvider({
    apiKey: selection.apiKey,
    price: priceOf(REAL_PROVIDER_MODEL),
    versions: selection.versions,
    limits: REAL_PROVIDER_LIMITS,
    ...(seams.fetch === undefined ? {} : { fetch: seams.fetch }),
  });
}
