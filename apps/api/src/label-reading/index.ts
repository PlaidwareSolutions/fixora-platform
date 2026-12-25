import type { LabelReadingComposition } from '@fixora/domain-diagnosis-ai/application';
import { type AppEnvironment, type ConfigSource, loadServerConfig } from '@fixora/platform-config';
import type { Logger } from '@fixora/platform-observability';
import { type RedisConfig, createRedisStore, redisSection } from '@fixora/platform-queues/redis';
import { type RateLimiter, createRateLimiter } from '@fixora/platform-security';

import { LABEL_PROVIDER_KEY, createAnthropicLabelReader } from './anthropic.js';
import {
  type LabelReadingConfig,
  type LabelReadingSettings,
  labelReadingSettingsFrom,
} from './config.js';
import { labelCostMicroUsd, labelPriceOf } from './prices.js';
import { LABEL_PROMPT_CHECKSUM } from './prompt.js';

export { labelReadingSection } from './config.js';

/** The model ADR-0016 names. Another one is a new price row, a new rollout and a reviewed change here. */
const LABEL_MODEL = 'claude-sonnet-5-5';

/** Engineering bounds of one call. Three short fields need little; the rest is room for thinking. */
const MAX_OUTPUT_TOKENS = 4000;
/**
 * More input than one call can have: the provider scales a photo to at most 4,784 tokens; the prompt,
 * the schema and the provider's own additions are well under the rest.
 */
const MAX_INPUT_TOKENS = 12_000;
/** A 50-megapixel phone photo; a file that declares more is refused before anything decodes it. */
const MAX_PHOTO_PIXELS = 50_000_000;
/** The longest side the provider takes; past it the call would be refused and still counted. */
const MAX_PHOTO_SIDE_PIXELS = 8000;
/** The provider call's own time limit; it has to end inside the request's deadline (10 s today). */
const PROVIDER_TIMEOUT_MS = 6000;
/** How long the rate-limit counter may take; past it the read is refused before the photo is read. */
const RATE_LIMIT_TIMEOUT_MS = 1000;

/** What the domain needs to read labels with the real provider. The versions come from the rollout. */
export function composeLabelReader(
  settings: LabelReadingSettings,
  seams: { readonly fetch?: typeof fetch } = {},
): LabelReadingComposition {
  const price = labelPriceOf(LABEL_MODEL);
  return Object.freeze({
    reader: createAnthropicLabelReader({
      apiKey: settings.apiKey,
      price,
      maxOutputTokens: MAX_OUTPUT_TOKENS,
      ...seams,
    }),
    maxPhotoBytes: settings.maxPhotoBytes,
    maxPhotoPixels: MAX_PHOTO_PIXELS,
    maxPhotoSidePixels: MAX_PHOTO_SIDE_PIXELS,
    timeoutMs: PROVIDER_TIMEOUT_MS,
    maxReadsAtOnce: settings.maxReadsAtOnce,
    callCostCeilingMicroUsd: labelCostMicroUsd(price, {
      inputUnits: MAX_INPUT_TOKENS,
      outputUnits: MAX_OUTPUT_TOKENS,
    }),
    monthlySpendLimitMicroUsd: settings.monthlySpendLimitMicroUsd,
    runsAs: Object.freeze({
      providerKey: LABEL_PROVIDER_KEY,
      modelKey: LABEL_MODEL,
      promptChecksum: LABEL_PROMPT_CHECKSUM,
    }),
  });
}

export interface LabelReadingParts {
  readonly composition: LabelReadingComposition;
  /** The counter every label read passes first; it connects on the first read. Close it at the end. */
  openRateLimiter(
    bucket: string,
    logger: Logger,
  ): { readonly limiter: RateLimiter; close(): Promise<void> };
}

/**
 * Label reading as this process runs it, or `undefined` while it is off. Redis is needed only for its
 * rate limit, so `REDIS_URL` is read, and required, only with a provider named; this is the one place
 * `fixora-api` reads it. Throws a `ConfigError` for half a configuration, before anything is opened.
 */
export function labelReadingFrom(input: {
  readonly source: ConfigSource;
  readonly config: LabelReadingConfig;
  readonly environment: AppEnvironment;
  readonly fetch?: typeof fetch;
}): LabelReadingParts | undefined {
  const { environment } = input;
  const settings = labelReadingSettingsFrom(input.config, environment);
  if (settings === undefined) return undefined;
  const redis: RedisConfig = loadServerConfig({ source: input.source, sections: [redisSection] })
    .config.redis;
  return Object.freeze({
    composition: composeLabelReader(
      settings,
      input.fetch === undefined ? {} : { fetch: input.fetch },
    ),
    openRateLimiter(bucket: string, logger: Logger) {
      const store = createRedisStore({
        config: redis,
        logger,
        commandTimeoutMs: RATE_LIMIT_TIMEOUT_MS,
      });
      return Object.freeze({
        limiter: createRateLimiter({ store, environment, rules: { [bucket]: settings.rate } }),
        close: () => store.close(),
      });
    },
  });
}
