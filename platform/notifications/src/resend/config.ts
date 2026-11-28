import {
  ConfigError,
  type ConfigFinding,
  type SecretValue,
  type SectionValues,
  defineSection,
  field,
} from '@fixora/platform-config';

const OWNER = 'FIX-ENG-006';
const SECTION = 'emailProvider';

/** The email providers a deployable may compose (ADR-0020): a closed set; `none` composes nothing. */
export const EMAIL_PROVIDERS = Object.freeze(['none', 'resend'] as const);
export type EmailProviderKey = (typeof EMAIL_PROVIDERS)[number];

/**
 * The largest monthly count a limit may name: the included volume of the vendor's first paid tier,
 * $20 a month for 50,000 emails, as the evidence table quotes it (section 4.5, criterion 8; read
 * 2026-11-28). Under the owner's $20 ceiling an overage would exceed it, so no limit above it is
 * accepted. Not a Fixora business value: the owner's limits are the configured ones, at or below it.
 */
export const MAX_MONTHLY_SEND_LIMIT = 50_000;

/**
 * The widest webhook timestamp tolerance accepted: an engineering bound, not a default. The section
 * repeats both bounds as literals because `scripts/railway/rules.mjs` reads them from the source.
 */
export const MAX_WEBHOOK_TOLERANCE_SECONDS = 3_600;

/**
 * The `emailProvider` configuration category (FIX-ENG-006 plan D-14; ADR-0020). `EMAIL_PROVIDER`
 * defaults to `none` in every environment, so a process without it composes no email channel and
 * no webhook route. Every other key is optional here and required as the composing deployable needs
 * it once the provider is `resend`; the two secrets are sealed variables the owner creates, never
 * manifest values. The limits and the tolerance have NO default: the owner names them. None is a
 * founder, legal or commercial value chosen here.
 */
export const emailProviderSection = defineSection('emailProvider', {
  EMAIL_PROVIDER: field
    .enum(EMAIL_PROVIDERS, {
      description:
        'The email provider this deployable composes: none (no email channel, no delivery webhook) or resend',
      owner: OWNER,
    })
    .withDefault('none'),
  EMAIL_PROVIDER_SECRET: field
    .string({ description: 'The API key of the email provider account', owner: OWNER })
    .secret()
    .optional(),
  EMAIL_PROVIDER_WEBHOOK_SECRET: field
    .string({
      description: 'The signing secret of the delivery webhook endpoint',
      owner: OWNER,
    })
    .secret()
    .optional(),
  EMAIL_PROVIDER_FROM_ADDRESS: field
    .string({
      description: 'The sender address, on the separate Fixora sending domain (ADR-0020)',
      owner: OWNER,
    })
    .optional(),
  EMAIL_PROVIDER_WEBHOOK_TOLERANCE_SECONDS: field
    .integer({
      description: 'How far a delivery webhook timestamp may be from now, in seconds',
      owner: OWNER,
      min: 1,
      max: 3_600,
    })
    .optional(),
  EMAIL_PROVIDER_DAILY_SEND_LIMIT: field
    .integer({
      description: 'The most emails sent in one UTC day; absent: no email is sent',
      owner: OWNER,
      min: 1,
      max: 50_000,
    })
    .optional(),
  EMAIL_PROVIDER_MONTHLY_SEND_LIMIT: field
    .integer({
      description: 'The most emails sent in one UTC month; absent: no email is sent',
      owner: OWNER,
      min: 1,
      max: 50_000,
    })
    .optional(),
});

export type EmailProviderConfig = SectionValues<typeof emailProviderSection.fields>;

/** The owner's send limits (plan D-9); `null` when either is not configured, which sends nothing. */
export interface EmailSendLimits {
  readonly daily: number;
  readonly monthly: number;
}

export type EmailSenderSelection =
  | { readonly provider: 'none' }
  | {
      readonly provider: 'resend';
      readonly apiKey: SecretValue;
      readonly from: string;
      readonly limits: EmailSendLimits | null;
    };

export type EmailWebhookSelection =
  | { readonly provider: 'none' }
  | {
      readonly provider: 'resend';
      readonly secret: SecretValue;
      readonly toleranceSeconds: number;
    };

/** A plain mailbox address with a lower-case domain; no display name. */
const ADDRESS = /^[^\s@<>"]+@((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,})$/;
/** The apex whose mail setup ADR-0020 decision 3 leaves untouched. */
const UNTOUCHED_APEX = 'plaidware.com';

function finding(code: ConfigFinding['code'], key: string, message: string): ConfigFinding {
  return { code, section: SECTION, key, message, owner: OWNER };
}

/**
 * Whether the email channel may be composed at all: `resend` is refused (`CONFIG_INVALID`, the
 * process refuses to start) until the switch-on record of counsel's OD-W7-12 and OD-W7-13 answers
 * exists (FIX-ENG-006 plan D-4, D-12). The record is code, changed only by a reviewed change.
 */
function switchFindings(config: EmailProviderConfig, switchedOn: boolean): ConfigFinding[] {
  return config.EMAIL_PROVIDER === 'resend' && !switchedOn
    ? [
        finding(
          'CONFIG_INVALID',
          'EMAIL_PROVIDER',
          'is refused until the email switch-on record exists (counsel OD-W7-12, OD-W7-13; ADR-0020)',
        ),
      ]
    : [];
}

/**
 * The sending side (`fixora-worker`). `none` composes nothing. With `resend`: the API key and the
 * sender are required (`CONFIG_MISSING` by key, never by value); the sender must be a plain address
 * on a domain other than `plaidware.com` and its subdomains; the daily limit may not exceed the
 * monthly one. Missing limits are allowed here and send nothing (plan D-9).
 */
export function emailSenderSelectionFrom(
  config: EmailProviderConfig,
  switchedOn: boolean,
): EmailSenderSelection {
  if (config.EMAIL_PROVIDER !== 'resend') return Object.freeze({ provider: 'none' });
  const findings = switchFindings(config, switchedOn);
  const apiKey = config.EMAIL_PROVIDER_SECRET;
  const from = config.EMAIL_PROVIDER_FROM_ADDRESS;
  if (apiKey === undefined) {
    findings.push(
      finding(
        'CONFIG_MISSING',
        'EMAIL_PROVIDER_SECRET',
        'is required when EMAIL_PROVIDER is resend',
      ),
    );
  }
  if (from === undefined) {
    findings.push(
      finding(
        'CONFIG_MISSING',
        'EMAIL_PROVIDER_FROM_ADDRESS',
        'is required when EMAIL_PROVIDER is resend',
      ),
    );
  } else {
    const domain = ADDRESS.exec(from)?.[1];
    if (domain === undefined) {
      findings.push(
        finding('CONFIG_INVALID', 'EMAIL_PROVIDER_FROM_ADDRESS', 'must be a plain address'),
      );
    } else if (domain === UNTOUCHED_APEX || domain.endsWith(`.${UNTOUCHED_APEX}`)) {
      findings.push(
        finding(
          'CONFIG_INVALID',
          'EMAIL_PROVIDER_FROM_ADDRESS',
          'must be on the separate Fixora sending domain, never plaidware.com (ADR-0020)',
        ),
      );
    }
  }
  const daily = config.EMAIL_PROVIDER_DAILY_SEND_LIMIT;
  const monthly = config.EMAIL_PROVIDER_MONTHLY_SEND_LIMIT;
  if (daily !== undefined && monthly !== undefined && daily > monthly) {
    findings.push(
      finding(
        'CONFIG_INVALID',
        'EMAIL_PROVIDER_DAILY_SEND_LIMIT',
        'must not exceed the monthly limit',
      ),
    );
  }
  if (findings.length > 0 || apiKey === undefined || from === undefined) {
    throw new ConfigError(findings);
  }
  return Object.freeze({
    provider: 'resend',
    apiKey,
    from,
    limits: daily === undefined || monthly === undefined ? null : Object.freeze({ daily, monthly }),
  });
}

/** The receiving side (`fixora-api`): with `resend`, the webhook secret and the tolerance are required. */
export function emailWebhookSelectionFrom(
  config: EmailProviderConfig,
  switchedOn: boolean,
): EmailWebhookSelection {
  if (config.EMAIL_PROVIDER !== 'resend') return Object.freeze({ provider: 'none' });
  const findings = switchFindings(config, switchedOn);
  const secret = config.EMAIL_PROVIDER_WEBHOOK_SECRET;
  const toleranceSeconds = config.EMAIL_PROVIDER_WEBHOOK_TOLERANCE_SECONDS;
  if (secret === undefined) {
    findings.push(
      finding(
        'CONFIG_MISSING',
        'EMAIL_PROVIDER_WEBHOOK_SECRET',
        'is required when EMAIL_PROVIDER is resend',
      ),
    );
  }
  if (toleranceSeconds === undefined) {
    findings.push(
      finding(
        'CONFIG_MISSING',
        'EMAIL_PROVIDER_WEBHOOK_TOLERANCE_SECONDS',
        'is required when EMAIL_PROVIDER is resend',
      ),
    );
  }
  if (findings.length > 0 || secret === undefined || toleranceSeconds === undefined) {
    throw new ConfigError(findings);
  }
  return Object.freeze({ provider: 'resend', secret, toleranceSeconds });
}
