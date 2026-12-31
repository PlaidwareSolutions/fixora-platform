import type {
  LabelDayAllowance,
  LabelReadingComposition,
} from '@fixora/domain-diagnosis-ai/application';
import {
  type AppEnvironment,
  ConfigError,
  type ConfigSource,
  loadServerConfig,
} from '@fixora/platform-config';
import type { Logger } from '@fixora/platform-observability';
import { type RedisConfig, createRedisStore, redisSection } from '@fixora/platform-queues/redis';
import {
  type PeekingRateLimiter,
  type RateLimiter,
  createRateLimiter,
} from '@fixora/platform-security';

import { LABEL_PROVIDER_KEY, createAnthropicLabelReader } from './anthropic.js';
import {
  type LabelReadingConfig,
  type LabelReadingSettings,
  labelReadingSettingsFrom,
  spendLimitsBelow,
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
 * the schema and the provider's own additions are well under the rest. Our assumption: the provider is
 * not told it and does not hold it, unlike the output's bound.
 */
export const MAX_INPUT_TOKENS = 12_000;
/** A 50-megapixel phone photo; a file that declares more is refused before anything decodes it. */
const MAX_PHOTO_PIXELS = 50_000_000;
/** The longest side the provider takes; past it the call would be refused and still counted. */
const MAX_PHOTO_SIDE_PIXELS = 8000;
/** The provider call's own time limit; it has to end inside the request's deadline (10 s today). */
const PROVIDER_TIMEOUT_MS = 6000;
/** How long the rate-limit counter may take; past it the read is refused before the photo is read. */
const RATE_LIMIT_TIMEOUT_MS = 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** The shared limiter's buckets of a person's and a home's day (plan D-42). */
const PERSON_DAY_BUCKET = 'equipment-label-read-person-day';
const HOME_DAY_BUCKET = 'equipment-label-read-home-day';

/**
 * Counts one read for the person and for the home; a count that cannot be had rejects. Both are looked at
 * before either is counted, so a home whose day is over takes no place of the person's day. Only the counts
 * let a read through: when the home's last place goes to somebody else between the look and the count, the
 * read is refused and the person's place is used (plan D-44).
 */
export function labelDayAllowance(limiter: PeekingRateLimiter): LabelDayAllowance {
  return Object.freeze({
    async take({ userId, propertyId }: Parameters<LabelDayAllowance['take']>[0]) {
      const person = { provider: 'fixora-user', subject: userId };
      const home = { provider: 'fixora-property', subject: propertyId };
      if ((await limiter.remaining(PERSON_DAY_BUCKET, person)) === 0) return 'LIMIT_PERSON';
      if ((await limiter.remaining(HOME_DAY_BUCKET, home)) === 0) return 'LIMIT_HOME';
      if ((await limiter.hit(PERSON_DAY_BUCKET, person)).outcome !== 'allowed') {
        return 'LIMIT_PERSON';
      }
      return (await limiter.hit(HOME_DAY_BUCKET, home)).outcome === 'allowed'
        ? 'ALLOWED'
        : 'LIMIT_HOME';
    },
  });
}

/** Everything the domain needs but the counts of a day, which need the open limiter. */
export type LabelReaderComposition = Omit<LabelReadingComposition, 'dayAllowance'>;

/** What the domain needs to read labels with the real provider. The versions come from the rollout. */
export function composeLabelReader(
  settings: LabelReadingSettings,
  seams: { readonly fetch?: typeof fetch } = {},
): LabelReaderComposition {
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
    dailySpendLimitMicroUsd: settings.day.spendMicroUsd,
    dailyReadLimit: settings.day.reads,
    runsAs: Object.freeze({
      providerKey: LABEL_PROVIDER_KEY,
      modelKey: LABEL_MODEL,
      promptChecksum: LABEL_PROMPT_CHECKSUM,
    }),
  });
}

export interface LabelReadingParts {
  readonly composition: LabelReaderComposition;
  /** Whether a limit in force is a placeholder nobody decided; the start line of the log says it. */
  readonly placeholderLimits: boolean;
  /**
   * The counter every label read passes first, and the counts of a day on the same connection; it
   * connects on the first read. Close it at the end.
   */
  openRateLimiter(
    bucket: string,
    logger: Logger,
  ): {
    readonly limiter: RateLimiter;
    readonly dayAllowance: LabelDayAllowance;
    close(): Promise<void>;
  };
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
  const composition = composeLabelReader(
    settings,
    input.fetch === undefined ? {} : { fetch: input.fetch },
  );
  const tooLow = spendLimitsBelow(settings, composition.callCostCeilingMicroUsd);
  if (tooLow.length > 0) throw new ConfigError(tooLow);
  const redis: RedisConfig = loadServerConfig({ source: input.source, sections: [redisSection] })
    .config.redis;
  return Object.freeze({
    composition,
    placeholderLimits: settings.day.placeholder,
    openRateLimiter(bucket: string, logger: Logger) {
      const store = createRedisStore({
        config: redis,
        logger,
        commandTimeoutMs: RATE_LIMIT_TIMEOUT_MS,
      });
      const limiter = createRateLimiter({
        store,
        environment,
        rules: {
          [bucket]: settings.rate,
          [PERSON_DAY_BUCKET]: { limit: settings.day.readsPerPerson, windowMs: DAY_MS },
          [HOME_DAY_BUCKET]: { limit: settings.day.readsPerHome, windowMs: DAY_MS },
        },
      });
      return Object.freeze({
        limiter,
        dayAllowance: labelDayAllowance(limiter),
        close: () => store.close(),
      });
    },
  });
}
