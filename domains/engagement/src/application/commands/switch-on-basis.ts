import type { Transaction } from '@fixora/platform-database';

import type { Notification } from '../../domain/aggregates/model.js';
import type { PreferenceFact } from '../../domain/state-machines/delivery-rules.js';
import { switchedOnInstant } from '../../domain/value-objects/email-switch.js';
import type { EngagementRuntime } from './runtime.js';

/**
 * G-HO-017-2 option B (FIX-ENG-006 plan D-12): a preference stored for `EMAIL` before email was
 * switched on does not take effect by itself. Customer & Identity accepts any channel token
 * (FIX-ID-002 D11), so a row may exist for `email` from before the switch-on; for an `EMAIL` send its
 * `ENABLED` answer is honoured only if the person changed that preference at or after the switch-on
 * instant, as Engagement's projection last saw it. With no switch-on record every `EMAIL` preference
 * is ignored. Every topic, `marketing` included.
 *
 * NARROWING ONLY (invariant 1 unchanged): this runs after Customer & Identity's live answer and can
 * only turn an enabled preference into one that is not set; it never enables anything, and the
 * projection is read for nothing else (`sources.test.ts` holds both). A lagging projection refuses,
 * never permits.
 */
export async function honouredPreference(
  runtime: EngagementRuntime,
  tx: Transaction,
  notification: Notification,
  preference: PreferenceFact,
): Promise<PreferenceFact> {
  if (notification.channel !== 'EMAIL' || preference.enabled !== true) return preference;
  const switchedOnAt = switchedOnInstant(runtime.emailSwitchOn);
  const changedAt =
    switchedOnAt === null
      ? null
      : await runtime.preferenceChangedAt(tx, {
          userId: notification.recipientUserId,
          channel: 'EMAIL',
          topic: preference.topic,
        });
  if (
    switchedOnAt !== null &&
    changedAt !== null &&
    changedAt.getTime() >= switchedOnAt.getTime()
  ) {
    return preference;
  }
  return Object.freeze({ ...preference, enabled: null });
}
