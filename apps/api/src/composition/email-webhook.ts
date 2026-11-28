import {
  EMAIL_SWITCH_ON,
  type EngagementApplication,
  type EmailSwitchOn,
  switchedOnInstant,
} from '@fixora/domain-engagement/application';
import { SYSTEM_ACTORS, systemActorId } from '@fixora/platform-events';
import {
  type EmailProviderConfig,
  RESEND_PROVIDER_NAME,
  createResendWebhookVerifier,
  emailProviderSection,
  emailWebhookSelectionFrom,
} from '@fixora/platform-notifications/resend';

import type { EmailWebhookComposition } from '../routes/email-webhook.js';

export { emailProviderSection };

/** The registered actor of every write the delivery webhook makes (FIX-ENG-006 plan D-15). */
export const EMAIL_DELIVERY_WEBHOOK_ACTOR = 'engagement.email-delivery-webhook';

/**
 * The email delivery webhook of `fixora-api` (FIX-ENG-006 plan D-4, D-8, D-14). `EMAIL_PROVIDER`
 * `none` (the default everywhere on main) composes nothing, so no route exists. `resend` needs the
 * switch-on record (`EMAIL_SWITCH_ON`, `null` on main), the webhook secret and the owner's
 * tolerance, or the API refuses to start, naming the keys and never a value.
 */
export function composeEmailWebhook(
  config: EmailProviderConfig,
  engagement: Pick<EngagementApplication, 'processEmailDeliveryWebhook'>,
  options: { readonly switchOn?: EmailSwitchOn | null; readonly clock?: () => Date } = {},
): EmailWebhookComposition | undefined {
  const switchOn = options.switchOn === undefined ? EMAIL_SWITCH_ON : options.switchOn;
  const selection = emailWebhookSelectionFrom(config, switchedOnInstant(switchOn) !== null);
  if (selection.provider === 'none') return undefined;
  const actor = Object.freeze({
    type: 'system' as const,
    id: systemActorId(EMAIL_DELIVERY_WEBHOOK_ACTOR, SYSTEM_ACTORS),
  });
  return Object.freeze({
    provider: RESEND_PROVIDER_NAME,
    verifier: createResendWebhookVerifier({
      secret: selection.secret,
      toleranceSeconds: selection.toleranceSeconds,
      ...(options.clock === undefined ? {} : { clock: options.clock }),
    }),
    record: (
      transaction: Parameters<EmailWebhookComposition['record']>[0],
      fact: Parameters<EmailWebhookComposition['record']>[1],
    ) =>
      engagement.processEmailDeliveryWebhook(transaction, {
        actor,
        providerMessageId: fact.providerMessageId,
        kind: fact.kind,
      }),
  });
}
