import {
  type UnsubscribeLinks,
  readUnsubscribeKeyring,
} from '@fixora/domain-engagement/application';
import { ConfigError } from '@fixora/platform-config';
import {
  type EngagementUnsubscribeConfig,
  engagementUnsubscribeSection,
  unsubscribeLinkSettingsFrom,
} from '@fixora/platform-notifications';

export { engagementUnsubscribeSection };

/**
 * The marketing unsubscribe link of this deployable (FIX-ENG-007 plan D-10): the API verifies links, so it needs the keyring only (the lifetime and the two addresses are the worker's);
 * `undefined` when no signing key is sealed. A key setting of the wrong shape is refused here,
 * before anything opens, by its name and never by its value (`CONFIG_INVALID`); the sealed value
 * is revealed once, into the keyring, and kept nowhere else.
 */
export function composeUnsubscribeLinks(
  config: EngagementUnsubscribeConfig,
): UnsubscribeLinks | undefined {
  const settings = unsubscribeLinkSettingsFrom(config);
  if (settings === undefined) return undefined;
  try {
    return Object.freeze({
      keyring: readUnsubscribeKeyring(settings.signingKeys.reveal()),
      lifetimeSeconds: settings.lifetimeSeconds,
      baseUrl: settings.baseUrl,
      postUrl: settings.postUrl,
    });
  } catch {
    throw new ConfigError([
      {
        code: 'CONFIG_INVALID',
        section: 'engagement_unsubscribe',
        key: 'ENGAGEMENT_UNSUBSCRIBE_SIGNING_KEYS',
        message:
          'must be "<key id>:<base64 key>" for the current key, optionally "," and the previous one, each key at least 32 bytes',
        owner: 'FIX-ENG-007',
      },
    ]);
  }
}
