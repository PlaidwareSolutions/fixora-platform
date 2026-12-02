import {
  ConfigError,
  type ConfigFinding,
  type SecretValue,
  type SectionValues,
  defineSection,
  field,
} from '@fixora/platform-config';

import { isListUnsubscribeUrl } from './email.js';

const OWNER = 'FIX-ENG-007';
const SECTION = 'engagement_unsubscribe';

/**
 * The `engagement_unsubscribe` configuration category (FIX-ENG-007 plan D-10): the marketing
 * unsubscribe link. `fixora-worker` signs links, `fixora-api` verifies them, so both compose it.
 *
 * Every key is optional and none has a default. `ENGAGEMENT_UNSUBSCRIBE_SIGNING_KEYS` is a sealed
 * runtime secret the owner creates (hand-off H-9), never a manifest value: without it no link
 * verifies (every unsubscribe request is refused alike) and none is issued. The lifetime is
 * counsel's opt-out timing (OD-W9-22): with none configured no link is issued, so no promotional
 * email is handed off. The two addresses are the homeowner page that confirms and posts, and the
 * API's one-click endpoint the `List-Unsubscribe` header names (RFC 8058). The lifetime bounds are
 * engineering bounds on what the setting may say, repeated as literals because
 * `scripts/railway/rules.mjs` reads them from the source.
 */
export const engagementUnsubscribeSection = defineSection('engagement_unsubscribe', {
  ENGAGEMENT_UNSUBSCRIBE_SIGNING_KEYS: field
    .string({
      description:
        'The unsubscribe link signing keys: "<key id>:<base64 key>" for the current key, optionally "," and the previous one',
      owner: OWNER,
    })
    .secret()
    .optional(),
  ENGAGEMENT_UNSUBSCRIBE_LINK_LIFETIME: field
    .integer({
      description:
        'How long an unsubscribe link stays valid, in seconds (counsel, OD-W9-22); absent: no link is issued and no promotional email is sent',
      owner: OWNER,
      min: 1,
      max: 63_072_000,
    })
    .optional(),
  ENGAGEMENT_UNSUBSCRIBE_BASE_URL: field
    .string({
      description:
        'The https address of the homeowner page that reads the link token, confirms and posts',
      owner: OWNER,
    })
    .optional(),
  ENGAGEMENT_UNSUBSCRIBE_POST_URL: field
    .string({
      description:
        'The public https address of the API one-click unsubscribe endpoint named in List-Unsubscribe',
      owner: OWNER,
    })
    .optional(),
});

export type EngagementUnsubscribeConfig = SectionValues<typeof engagementUnsubscribeSection.fields>;

/** What a composition hands to Engagement; the keys stay sealed until Engagement reads them. */
export interface UnsubscribeLinkSettings {
  readonly signingKeys: SecretValue;
  readonly lifetimeSeconds: number | null;
  readonly baseUrl: string | null;
  readonly postUrl: string | null;
}

/**
 * The settings, or `undefined` when no signing key is sealed (nothing verifies, nothing is issued).
 * An address that is not a plain absolute `https` URL without a query or fragment is refused
 * (`CONFIG_INVALID`, by key, never by value) before anything opens.
 */
export function unsubscribeLinkSettingsFrom(
  config: EngagementUnsubscribeConfig,
): UnsubscribeLinkSettings | undefined {
  const findings: ConfigFinding[] = [];
  for (const key of [
    'ENGAGEMENT_UNSUBSCRIBE_BASE_URL',
    'ENGAGEMENT_UNSUBSCRIBE_POST_URL',
  ] as const) {
    const value = config[key];
    if (value !== undefined && (!isListUnsubscribeUrl(value) || /[?#]/.test(value))) {
      findings.push({
        code: 'CONFIG_INVALID',
        section: SECTION,
        key,
        message: 'must be an absolute https address with no query and no fragment',
        owner: OWNER,
      });
    }
  }
  if (findings.length > 0) throw new ConfigError(findings);
  const signingKeys = config.ENGAGEMENT_UNSUBSCRIBE_SIGNING_KEYS;
  if (signingKeys === undefined) return undefined;
  return Object.freeze({
    signingKeys,
    lifetimeSeconds: config.ENGAGEMENT_UNSUBSCRIBE_LINK_LIFETIME ?? null,
    baseUrl: config.ENGAGEMENT_UNSUBSCRIBE_BASE_URL ?? null,
    postUrl: config.ENGAGEMENT_UNSUBSCRIBE_POST_URL ?? null,
  });
}
