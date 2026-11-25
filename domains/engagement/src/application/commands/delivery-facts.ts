import { AppError } from '@fixora/platform-errors';

import type { Notification } from '../../domain/aggregates/model.js';
import { ENGAGEMENT_PORT_UNAVAILABLE } from '../../domain/errors/engagement-application-errors.js';
import type { ConsentFact, PreferenceFact } from '../../domain/state-machines/delivery-rules.js';
import type { ContactFactsPort } from '../ports/contact-facts.js';

/**
 * The fact builder (FIX-ENG-002 plan D-5; the FIX-ENG-003 m3 hand-off; invariants 1 and 2). It reads
 * the recipient's current consent and preference for the notice's channel and topic through the
 * Customer & Identity port ONLY, at decision time, and never the Engagement projection: `sources.test`
 * holds that this module imports nothing but the port, the domain's own types and errors. Every
 * failure is the port being unavailable (ADR-0011 S6), never a pass; an answer this module does not
 * know is unknown (`null`), which the recheck refuses.
 */

export interface ContactFacts {
  readonly consent: ConsentFact;
  readonly preference: PreferenceFact;
}

const CONSENT: Readonly<Record<string, boolean>> = Object.freeze({
  GRANTED: true,
  NOT_GRANTED: false,
});
const PREFERENCE: Readonly<Record<string, boolean>> = Object.freeze({
  ENABLED: true,
  DISABLED: false,
});

/** `true` / `false` for a known answer; anything else (`UNDECIDED`, `NOT_SET`, garbage) is unknown. */
function known(table: Readonly<Record<string, boolean>>, value: unknown): boolean | null {
  return typeof value === 'string' && Object.hasOwn(table, value) ? (table[value] ?? null) : null;
}

export async function readContactFacts(
  port: ContactFactsPort | undefined,
  notification: Notification,
  topic: string,
): Promise<ContactFacts> {
  if (port === undefined) throw new AppError(ENGAGEMENT_PORT_UNAVAILABLE);
  let answer: unknown;
  try {
    answer = await port.contactFacts({
      userId: notification.recipientUserId,
      channel: notification.channel,
      topic,
    });
  } catch {
    // a failed read and the decision pool's bounded acquire wait both land here: nothing is sent
    throw new AppError(ENGAGEMENT_PORT_UNAVAILABLE);
  }
  const record =
    typeof answer === 'object' && answer !== null ? (answer as Record<string, unknown>) : {};
  return Object.freeze({
    consent: Object.freeze({
      source: 'CUSTOMER_IDENTITY' as const,
      userId: notification.recipientUserId,
      channel: notification.channel,
      granted: known(CONSENT, record.consent),
    }),
    preference: Object.freeze({
      source: 'CUSTOMER_IDENTITY' as const,
      userId: notification.recipientUserId,
      channel: notification.channel,
      topic,
      enabled: known(PREFERENCE, record.preference),
    }),
  });
}
