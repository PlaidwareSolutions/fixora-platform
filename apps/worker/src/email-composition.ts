import {
  EMAIL_SWITCH_ON,
  type EmailChannel,
  type EmailSwitchOn,
  switchedOnInstant,
} from '@fixora/domain-engagement/application';
import {
  type EmailProviderConfig,
  createResendEmailProvider,
  emailProviderSection,
  emailSenderSelectionFrom,
} from '@fixora/platform-notifications/resend';

export { emailProviderSection };

/**
 * The email channel of `fixora-worker` (FIX-ENG-006 plan D-4, D-14; ADR-0020). With
 * `EMAIL_PROVIDER=none`, the default in every environment and on both Railway manifests, there is
 * NO channel: an `EMAIL` hand-off records `EMAIL_CHANNEL_OFF` and nothing is sent. `resend` is
 * accepted only once Engagement's switch-on record exists (`EMAIL_SWITCH_ON`, `null` on main), so
 * no configuration alone can send an email; without it the worker refuses to start
 * (`CONFIG_INVALID`). The test double of `@fixora/platform-notifications/testing` is never composed.
 * `fetch` is a test seam.
 */
export function composeEmailChannel(
  config: EmailProviderConfig,
  appEnv: string,
  options: { readonly switchOn?: EmailSwitchOn | null; readonly fetch?: typeof fetch } = {},
): EmailChannel | undefined {
  const switchOn = options.switchOn === undefined ? EMAIL_SWITCH_ON : options.switchOn;
  const selection = emailSenderSelectionFrom(config, switchedOnInstant(switchOn) !== null);
  if (selection.provider === 'none') return undefined;
  return Object.freeze({
    sender: createResendEmailProvider({
      apiKey: selection.apiKey,
      from: selection.from,
      marketingFrom: selection.marketingFrom,
      appEnv,
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    }),
    // FIX-ENG-007 D-12 (OD-W9-23): no marketing sender, no promotional email
    marketingStream: selection.marketingFrom !== null,
    limits: selection.limits,
  });
}
