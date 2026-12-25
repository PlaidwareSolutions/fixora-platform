import {
  type AppEnvironment,
  ConfigError,
  type ConfigFinding,
  type SecretValue,
  type SectionValues,
  defineSection,
  field,
} from '@fixora/platform-config';

const OWNER = 'FIX-DIAG-013';
const SECTION = 'labelReading'; // the Railway rules read the literal below

/**
 * The largest photo the provider takes: 10 MB as base64, which is 7,500,000 bytes. A larger one would be
 * refused there and still counted at the ceiling. The memory measurement (plan section 8) covers it.
 */
export const SAFE_MAX_PHOTO_BYTES = 7_500_000;
/** The most reads at once the measurement covers; the API has 1 GiB. More needs a new measurement. */
export const SAFE_MAX_READS_AT_ONCE = 4;

/**
 * Label reading in `fixora-api` (ADR-0016, amendment of 2026-12-25). **Off unless a provider is named**,
 * and no environment names one. With a provider named, the key and the three values nobody has decided
 * yet (the month's spend limit, OD-W12-08, and the rate limit) are required: the API does not start with
 * half of them. The photo limit and the reads at once are technical values adopted by the lead.
 */
export const labelReadingSection = defineSection('labelReading', {
  LABEL_READING_PROVIDER: field
    .enum(['none', 'anthropic'], {
      description:
        'The off switch of label reading: none (label reading is not available) or anthropic',
      owner: OWNER,
    })
    .withDefault('none'),
  LABEL_READING_PROVIDER_API_KEY: field
    .string({
      description:
        'The provider key used for label reading only; never the diagnosis key. A sealed variable the owner creates, with a spend limit of its own at the provider',
      owner: OWNER,
    })
    .secret()
    .optional(),
  LABEL_READING_MONTHLY_SPEND_LIMIT_MICRO_USD: field
    .integer({
      min: 1,
      description:
        'The month’s spend limit for label reading, in millionths of a US dollar (OD-W12-08). The owner sets it; no default',
      owner: OWNER,
    })
    .optional(),
  LABEL_READING_RATE_LIMIT: field
    .integer({
      min: 1,
      description:
        'Label reads one person may ask for in one window. Nobody has decided it; no default',
      owner: OWNER,
    })
    .optional(),
  LABEL_READING_RATE_WINDOW_MS: field
    .integer({
      min: 1000,
      description: 'The window of LABEL_READING_RATE_LIMIT, in milliseconds. No default',
      owner: OWNER,
    })
    .optional(),
  LABEL_READING_MAX_PHOTO_BYTES: field
    .integer({
      min: 1,
      max: SAFE_MAX_PHOTO_BYTES,
      description: 'The largest photo, in bytes',
      owner: OWNER,
    })
    .withDefault(5_000_000),
  LABEL_READING_MAX_READS_AT_ONCE: field
    .integer({
      min: 1,
      max: SAFE_MAX_READS_AT_ONCE,
      description: 'Label reads one API process runs at once; each holds its photo in memory',
      owner: OWNER,
    })
    .withDefault(4),
});

export type LabelReadingConfig = SectionValues<typeof labelReadingSection.fields>;

export interface LabelReadingSettings {
  readonly apiKey: SecretValue;
  readonly monthlySpendLimitMicroUsd: number;
  readonly rate: { readonly limit: number; readonly windowMs: number };
  readonly maxPhotoBytes: number;
  readonly maxReadsAtOnce: number;
}

/** OD-W2-09: no customer photo reaches the provider before its signed terms are recorded. */
const PRODUCTION_PROVIDER_TERMS_SIGNED = false;

const REQUIRED = Object.freeze([
  'LABEL_READING_PROVIDER_API_KEY',
  'LABEL_READING_MONTHLY_SPEND_LIMIT_MICRO_USD',
  'LABEL_READING_RATE_LIMIT',
  'LABEL_READING_RATE_WINDOW_MS',
] as const);

/** `undefined` while label reading is off. Half a configuration is refused, naming keys and no value. */
export function labelReadingSettingsFrom(
  config: LabelReadingConfig,
  appEnv: AppEnvironment,
  termsSigned: boolean = PRODUCTION_PROVIDER_TERMS_SIGNED,
): LabelReadingSettings | undefined {
  if (config.LABEL_READING_PROVIDER === 'none') return undefined;
  const findings: ConfigFinding[] = REQUIRED.filter((key) => config[key] === undefined).map(
    (key) => ({
      code: 'CONFIG_MISSING',
      section: SECTION,
      key,
      message: 'is required when LABEL_READING_PROVIDER names a provider',
      owner: OWNER,
    }),
  );
  if (appEnv === 'production' && !termsSigned) {
    findings.push({
      code: 'CONFIG_INVALID',
      section: SECTION,
      key: 'LABEL_READING_PROVIDER',
      message: 'is refused in production until the signed provider terms are recorded (OD-W2-09)',
      owner: OWNER,
    });
  }
  const {
    LABEL_READING_PROVIDER_API_KEY: apiKey,
    LABEL_READING_MONTHLY_SPEND_LIMIT_MICRO_USD: monthlySpendLimitMicroUsd,
    LABEL_READING_RATE_LIMIT: limit,
    LABEL_READING_RATE_WINDOW_MS: windowMs,
  } = config;
  if (
    findings.length > 0 ||
    apiKey === undefined ||
    monthlySpendLimitMicroUsd === undefined ||
    limit === undefined ||
    windowMs === undefined
  ) {
    throw new ConfigError(findings);
  }
  return Object.freeze({
    apiKey,
    monthlySpendLimitMicroUsd,
    rate: Object.freeze({ limit, windowMs }),
    maxPhotoBytes: config.LABEL_READING_MAX_PHOTO_BYTES,
    maxReadsAtOnce: config.LABEL_READING_MAX_READS_AT_ONCE,
  });
}
